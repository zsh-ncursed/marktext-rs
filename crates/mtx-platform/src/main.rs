//! `marktext-rs` shell: tao window + wry WebView, assets served over `mtx://`.
//!
//! §4.5: окон может быть несколько. Каждое окно — своя пара tao-окно + WebView
//! со своим `Host`, меню и слотом в сессии. `UserEvent` адресуется окну по
//! `WindowId`; команды меню (muda не сообщает окно) уходят окну в фокусе.

mod commands;
mod dialog;
mod dnd;
mod encoding;
mod files;
mod geometry;
mod host;
mod images;
mod import;
mod ipc_link;
mod keybindings;
mod locales;
mod menu;
mod navigation;
mod pandoc;
mod pdf;
mod protocol;
mod recent;
mod session;
mod settings;
mod single;
mod snapshot;
mod spell;
mod themes;
mod webkit;

use std::cell::RefCell;
use std::collections::HashMap;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use mtx_ipc::Event;
use tao::dpi::{LogicalSize, PhysicalPosition};
use tao::event::{Event as TaoEvent, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
use tao::platform::unix::WindowExtUnix;
use tao::window::{Window, WindowBuilder, WindowId};
use wry::{PageLoadEvent, WebViewBuilder, WebViewBuilderExtUnix, WebViewExtUnix};

use host::Host;

/// Событие цикла, приходящее не от окна: клик по пункту меню, файлы, поиск.
pub(crate) enum UserEvent {
    /// Пункт меню: muda не сообщает окно, поэтому уходит окну в фокусе.
    Menu(String),
    /// Пути, переданные вторым запуском работающему экземпляру.
    Open(Vec<PathBuf>),
    /// Событие из фоновой нити (поиск по папке): доставляется в своё окно.
    Push(WindowId, Event),
    /// Открыть новое окно (§4.5), при необходимости с файлами.
    NewWindow(Vec<PathBuf>),
    /// Закрыть окно по идентификатору (§4.5).
    CloseWindow(WindowId),
    /// Завершить процесс.
    Quit,
}

/// Process-wide boot clock, shared by every trace line.
pub(crate) fn boot_clock() -> &'static Instant {
    static CLOCK: OnceLock<Instant> = OnceLock::new();
    CLOCK.get_or_init(Instant::now)
}

/// Prints a boot mark as `<label> <ms since process start>` when `MTX_TRACE=1`.
pub(crate) fn mark(label: &str) {
    if std::env::var_os("MTX_TRACE").is_some() {
        eprintln!("[boot] {label} {}", boot_clock().elapsed().as_millis());
    }
}

fn print_usage() {
    println!(
        "marktext-rs {} — редактор Markdown\n\n\
         Использование: marktext-rs [ФАЙЛ…]\n\n\
         Файлы открываются вкладками. Окна и их позиции восстанавливаются\n\
         из ~/.config/marktext-rs/window.json.\n\n\
         Параметры:\n  \
         -h, --help      эта справка\n  \
         -V, --version   версия\n  \
         --new           новое окно вместо открытия в работающем\n",
        env!("CARGO_PKG_VERSION")
    );
}

/// Одно окно приложения: tao-окно, его Host, меню и слот в сессии.
struct WindowEntry {
    host: Rc<Host>,
    window: Window,
    slot: usize,
    last_geometry_save: Instant,
}

/// Создаёт окно со своим WebView, меню и Host.
///
/// `recovered` — снимок вкладок именно этого окна (из сессии), `startup` —
/// файлы из командной строки, которые открываются вкладками.
#[allow(clippy::too_many_arguments)]
fn create_window(
    target: &EventLoopWindowTarget<UserEvent>,
    proxy: EventLoopProxy<UserEvent>,
    roots: Arc<Mutex<images::Roots>>,
    slot: usize,
    geometry: Option<geometry::Geometry>,
    startup: Vec<PathBuf>,
    recovered: Option<serde_json::Value>,
    query: &str,
) -> WindowEntry {
    let mut builder = WindowBuilder::new()
        .with_title("marktext-rs")
        .with_inner_size(LogicalSize::new(1200.0, 800.0))
        .with_min_inner_size(LogicalSize::new(480.0, 320.0));
    if let Some(saved) = geometry {
        builder = builder.with_inner_size(LogicalSize::new(
            f64::from(saved.width),
            f64::from(saved.height),
        ));
        if let (Some(x), Some(y)) = (saved.x, saved.y) {
            builder = builder.with_position(PhysicalPosition::new(x, y));
        }
    }
    let window = builder.build(target).expect("window");
    if std::env::var_os("MTX_TRACE").is_some() {
        let size = window.inner_size();
        eprintln!("[window] {}x{} slot={slot}", size.width, size.height);
    }
    mark("window-built");

    // Каталоги документов этого окна добавляются в общий набор: `mtxfile://`
    // решает по нему, что можно отдать.
    {
        let mut guard = roots.lock().expect("roots");
        for path in &startup {
            if let Some(dir) = path.parent() {
                guard.add(dir);
            }
        }
        if let Some(snapshot) = &recovered {
            if let Some(tabs) = snapshot.get("tabs").and_then(serde_json::Value::as_array) {
                for tab in tabs {
                    if let Some(path) = tab.get("path").and_then(serde_json::Value::as_str) {
                        if let Some(dir) = std::path::Path::new(path).parent() {
                            guard.add(dir);
                        }
                    }
                }
            }
        }
    }
    let roots_handler = Arc::clone(&roots);

    let slot_cell: Rc<RefCell<Option<wry::WebView>>> = Rc::new(RefCell::new(None));
    // Меню строится один раз с языком из настроек (§4.11); UI при смене языка
    // переводит страницу сразу, пункты нативного меню — при следующем запуске.
    let locale = crate::locales::normalize(Some(&crate::settings::load().get_str("language")));
    let (app_menu, checks) = menu::build(locale, &keybindings::load());
    let window_id = window.id();
    let host = Rc::new(Host::new(
        Rc::clone(&slot_cell),
        window.gtk_window().clone(),
        proxy,
        checks,
        Arc::clone(&roots),
        window_id,
        slot,
    ));

    // Alt показывает/скрывает строку нативного меню (§7.1); Inhibit(true)
    // не даёт GTK увести фокус в скрытый меню-бар.
    {
        use gtk::prelude::*;
        let menu_host = Rc::clone(&host);
        window.gtk_window().connect_key_press_event(move |_, key| {
            let keyval = key.keyval();
            if keyval == gtk::gdk::keys::constants::Alt_L
                || keyval == gtk::gdk::keys::constants::Alt_R
            {
                menu_host.toggle_menu_bar();
                return gtk::glib::Propagation::Stop;
            }
            gtk::glib::Propagation::Proceed
        });
    }

    let ipc_host = Rc::clone(&host);
    let load_host = Rc::clone(&host);
    let nav_host = Rc::clone(&host);

    let built = WebViewBuilder::new()
        .with_custom_protocol("mtx".to_owned(), protocol::handler)
        .with_custom_protocol("mtxfile".to_owned(), move |_id, request| {
            let uri = request.uri().to_string();
            let guard = roots_handler.lock().expect("roots");
            images::serve(&uri, &guard)
        })
        // Страницу приложения нельзя подменять: при переходе на `file://`
        // интерфейс исчезал вместе с вкладками, а окно переставало закрываться.
        .with_navigation_handler(move |url| match navigation::classify(&url) {
            navigation::Navigation::Allow => true,
            navigation::Navigation::OpenFile(path) => {
                nav_host.open_paths(&[path], "nav");
                false
            }
            navigation::Navigation::External(url) => {
                if let Err(error) = files::open_url(&url) {
                    eprintln!("[nav] {}: {}", error.code, error.message);
                }
                false
            }
            navigation::Navigation::Block => {
                eprintln!("[nav] переход заблокирован: {url}");
                false
            }
        })
        .with_ipc_handler(move |request| ipc_link::on_message(request.body(), &ipc_host))
        .with_on_page_load_handler(move |event, url| {
            let (label, finished) = match event {
                PageLoadEvent::Started => ("page-load-started", false),
                PageLoadEvent::Finished => ("page-load-finished", true),
            };
            mark(label);
            eprintln!("[page] {label} {url}");
            if !finished {
                // Новая страница ещё не прислала `app.ready`: приёмник прошлой
                // исчез вместе с документом.
                load_host.reset_document_ready();
                return;
            }
            if let Some(snapshot) = &recovered {
                eprintln!("[session] восстановление вкладок");
                load_host.push(&Event::session_restore(snapshot.clone()));
            }
            // Событие открытия ставится в очередь до готовности интерфейса:
            // `app.ready` из UI доставит его, когда приёмник уже определён.
            load_host.open_paths(&startup, "startup");
            load_host.mark_document_ready();
        })
        .with_url(format!("mtx://localhost/index.html{query}"));

    // `build(&window)` wraps tao's X11 handle in a second GTK toplevel that never gets
    // mapped properly: the WebView reports its size but WebKit pauses compositing, so the
    // page never paints and `requestAnimationFrame` stops after two frames. Building into
    // tao's own GTK container keeps one window hierarchy, and the page renders.
    let container = window
        .default_vbox()
        .expect("tao window exposes a GTK container");
    mark("container-ready");

    // §7.1: нативное меню (muda) прицеплено к контейнеру tao: строка меню
    // занимает верх, WebView — остальное. Клик уходит в цикл событий.
    // Меню живёт в Host: на смену языка оно пересобирается (§4.11).
    host.attach_menu(app_menu, container);
    mark("menu-built");

    let built = built.build_gtk(container).expect("webview");

    // §7.1: drop перехватывается до WebKit, иначе он загрузит файл вместо
    // интерфейса редактора.
    {
        let drop_host = Rc::clone(&host);
        dnd::connect(&built.webview(), move |paths, at| {
            drop_host.open_paths_at(&paths, "drop", Some(at));
        });
    }

    *slot_cell.borrow_mut() = Some(built);
    mark("webview-built");

    WindowEntry {
        host,
        window,
        slot,
        last_geometry_save: Instant::now(),
    }
}

fn main() -> wry::Result<()> {
    mark("process-start");

    // Должно случиться до первого обращения к WebKit: он читает переменную
    // один раз при инициализации GTK.
    if webkit::disable_dmabuf_on_x11() {
        mark("dmabuf-disabled");
    }

    // `--bench` открывает страницу в режиме замеров §9.2 и закрывает окно,
    // когда WebView пришлёт отчёт. Путь к файлу в этом режиме не читается.
    let mut bench = false;
    let mut pastecheck = false;
    let mut imecheck = false;
    let mut modescheck = false;
    let mut windowcheck = false;
    let mut pdfcheck = false;
    let mut new_window = false;
    for arg in std::env::args_os().skip(1) {
        match arg.to_str() {
            Some("--bench") => bench = true,
            Some("--new") => new_window = true,
            Some("--pastecheck") => pastecheck = true,
            Some("--imecheck") => imecheck = true,
            Some("--modescheck") => modescheck = true,
            Some("--windowcheck") => windowcheck = true,
            Some("--pdfcheck") => pdfcheck = true,
            Some("--version") | Some("-V") => {
                println!("marktext-rs {}", env!("CARGO_PKG_VERSION"));
                return Ok(());
            }
            Some("--help") | Some("-h") => {
                print_usage();
                return Ok(());
            }
            _ => {}
        }
    }

    // FR-FILE-1: пути из аргументов открываются сразу, каждый в своей вкладке.
    let startup: Vec<PathBuf> = std::env::args_os()
        .skip(1)
        .filter(|arg| !arg.to_string_lossy().starts_with("--"))
        .map(|arg| files::arg_path(&arg))
        .collect();

    // §7.10: файл из второго запуска открывается вкладкой в уже работающем
    // окне; `--new` просит первое окно — новое окно, пути — его вкладками.
    if (!startup.is_empty() || new_window) && single::forward(&startup, new_window) {
        return Ok(());
    }

    // Диагностика §4.8: печатает пробную страницу в /tmp/mtx-probe.pdf и выходит.
    if pdfcheck {
        if gtk::init().is_err() {
            eprintln!("[pdf] gtk init failed");
            std::process::exit(1);
        }
        let html = mtx_export::export(
            "# Заголовок\n\nТекст с **жирным** и таблицей.\n\n```rust\nfn main() {}\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n",
            Some("probe.md"),
            mtx_export::Theme::Light,
            false,
        );
        let out = PathBuf::from("/tmp/mtx-probe.pdf");
        match pdf::html_to_pdf(&html, &out, &pdf::PdfOptions::default()) {
            Ok(()) => {
                let size = std::fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
                eprintln!("[pdf] OK: {} bytes", size);
                if size < 1000 {
                    std::process::exit(2);
                }
                return Ok(());
            }
            Err(message) => {
                eprintln!("[pdf] FAIL: {message}");
                std::process::exit(3);
            }
        }
    }

    let mut loop_builder = EventLoopBuilder::<UserEvent>::with_user_event();
    let event_loop = loop_builder.build();
    let proxy = event_loop.create_proxy();
    single::listen(proxy.clone());

    // Меню одно на процесс (muda не сообщает окно): клик уходит окну в фокусе.
    {
        let menu_proxy = event_loop.create_proxy();
        muda::MenuEvent::set_event_handler(Some(Arc::new(move |event: muda::MenuEvent| {
            let _ = menu_proxy.send_event(UserEvent::Menu(event.id().0.clone()));
        })));
    }

    let roots = Arc::new(Mutex::new(images::Roots::new()));
    let saved = geometry::load_all();
    let recovered = session::load_windows();

    let query = if bench {
        "?bench=1"
    } else if pastecheck {
        "?pastecheck=1"
    } else if imecheck {
        "?imecheck=1"
    } else if modescheck {
        "?modescheck=1"
    } else {
        ""
    };

    let first = create_window(
        &event_loop,
        proxy.clone(),
        Arc::clone(&roots),
        0,
        saved.first().copied(),
        startup,
        recovered.first().cloned(),
        query,
    );

    let mut windows: HashMap<WindowId, WindowEntry> = HashMap::new();
    let mut focused: Option<WindowId> = Some(first.window.id());
    windows.insert(first.window.id(), first);

    // Диагностика §4.5: открывает второе окно и печатает число окон.
    if windowcheck {
        let second = create_window(
            &event_loop,
            proxy.clone(),
            Arc::clone(&roots),
            1,
            None,
            Vec::new(),
            None,
            "",
        );
        eprintln!("[windows] открыто окон: {}", windows.len() + 1);
        windows.insert(second.window.id(), second);
    }

    // Следующий свободный слот для нового окна.
    let mut next_slot: usize = saved.len().max(recovered.len()).max(1);

    event_loop.run(move |event, target, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            TaoEvent::UserEvent(UserEvent::Menu(id)) => {
                let host = focused
                    .and_then(|window_id| windows.get(&window_id))
                    .or_else(|| windows.values().next());
                if let Some(entry) = host {
                    entry.host.dispatch(&id);
                }
            }
            TaoEvent::UserEvent(UserEvent::Open(paths)) => {
                let host = focused
                    .and_then(|window_id| windows.get(&window_id))
                    .or_else(|| windows.values().next());
                if let Some(entry) = host {
                    entry.host.open_paths(&paths, "second-instance");
                }
            }
            TaoEvent::UserEvent(UserEvent::Push(window_id, event)) => {
                if let Some(entry) = windows.get(&window_id) {
                    entry.host.push(&event);
                }
            }
            TaoEvent::UserEvent(UserEvent::NewWindow(paths)) => {
                let slot = next_slot;
                next_slot += 1;
                let entry = create_window(
                    target,
                    proxy.clone(),
                    Arc::clone(&roots),
                    slot,
                    None,
                    paths,
                    None,
                    "",
                );
                focused = Some(entry.window.id());
                windows.insert(entry.window.id(), entry);
            }
            TaoEvent::UserEvent(UserEvent::CloseWindow(window_id)) => {
                // Интерфейс уже спросил про несохранённые вкладки и подтвердил
                // закрытие — закрываем это окно, не спрашивая повторно.
                if let Some(entry) = windows.remove(&window_id) {
                    session::clear_slot(entry.slot);
                    if focused == Some(window_id) {
                        focused = windows.keys().next().copied();
                    }
                    if windows.is_empty() {
                        *control_flow = ControlFlow::Exit;
                    }
                }
            }
            TaoEvent::UserEvent(UserEvent::Quit) => {
                let all: Vec<geometry::Geometry> = windows
                    .values()
                    .map(|entry| geometry::capture(&entry.window))
                    .collect();
                geometry::write_all(&all);
                *control_flow = ControlFlow::Exit;
            }
            TaoEvent::WindowEvent {
                window_id,
                event: WindowEvent::Focused(true),
                ..
            } => {
                focused = Some(window_id);
            }
            TaoEvent::WindowEvent {
                window_id,
                event: WindowEvent::Resized(_) | WindowEvent::Moved(_),
                ..
            } => {
                let due = windows
                    .get(&window_id)
                    .map(|entry| entry.last_geometry_save.elapsed() >= Duration::from_millis(250))
                    .unwrap_or(false);
                if due {
                    let all: Vec<geometry::Geometry> = windows
                        .values()
                        .map(|entry| geometry::capture(&entry.window))
                        .collect();
                    geometry::write_all(&all);
                    if let Some(entry) = windows.get_mut(&window_id) {
                        entry.last_geometry_save = Instant::now();
                    }
                }
            }
            TaoEvent::WindowEvent {
                window_id,
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if let Some(entry) = windows.get(&window_id) {
                    // Интерфейс проверяет несохранённые вкладки и при согласии
                    // вызывает `app.quit`; здесь только решаем, закрывать ли сразу.
                    if !entry.host.request_close() {
                        session::clear_slot(entry.slot);
                        windows.remove(&window_id);
                        if windows.is_empty() {
                            *control_flow = ControlFlow::Exit;
                        }
                    }
                }
            }
            _ => {}
        }
    });
}
