//! `marktext-rs` shell: tao window + wry WebView, assets served over `mtx://`.

mod commands;
mod dialog;
mod dnd;
mod encoding;
mod files;
mod geometry;
mod host;
mod images;
mod ipc_link;
mod menu;
mod navigation;
mod protocol;
mod recent;
mod session;
mod single;
mod state;
mod webkit;

use std::cell::RefCell;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::Arc;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use mtx_ipc::Event;
use tao::dpi::{LogicalSize, PhysicalPosition};
use tao::event::{Event as TaoEvent, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};

/// Событие цикла, приходящее не от окна: клик по пункту нативного меню.
pub(crate) enum UserEvent {
    Menu(String),
    /// Пути, переданные вторым запуском работающему экземпляру.
    Open(Vec<PathBuf>),
    /// Событие из фоновой нити (поиск по папке): доставляется в WebView.
    Push(Event),
    Quit,
}
use tao::platform::unix::WindowExtUnix;
use tao::window::WindowBuilder;
use wry::{PageLoadEvent, WebViewBuilder, WebViewBuilderExtUnix, WebViewExtUnix};

use host::Host;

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
         Файлы открываются вкладками. Окно и позиция восстанавливаются\n\
         из ~/.config/marktext-rs/window.json.\n\n\
         Параметры:\n  \
         -h, --help      эта справка\n  \
         -V, --version   версия\n",
        env!("CARGO_PKG_VERSION")
    );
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
    for arg in std::env::args_os().skip(1) {
        match arg.to_str() {
            Some("--bench") => bench = true,
            Some("--pastecheck") => pastecheck = true,
            Some("--imecheck") => imecheck = true,
            Some("--modescheck") => modescheck = true,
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

    // §7.10: файл из второго запуска открывается вкладкой в уже работающем окне.
    if !startup.is_empty() && single::forward(&startup) {
        return Ok(());
    }

    let mut loop_builder = EventLoopBuilder::<UserEvent>::with_user_event();
    let event_loop = loop_builder.build();
    let proxy = event_loop.create_proxy();
    single::listen(proxy.clone());
    let saved = geometry::load();
    let mut builder = WindowBuilder::new()
        .with_title("marktext-rs")
        .with_inner_size(LogicalSize::new(1200.0, 800.0))
        .with_min_inner_size(LogicalSize::new(480.0, 320.0));
    if let Some(saved) = saved {
        builder = builder.with_inner_size(LogicalSize::new(
            f64::from(saved.width),
            f64::from(saved.height),
        ));
        if let (Some(x), Some(y)) = (saved.x, saved.y) {
            builder = builder.with_position(PhysicalPosition::new(x, y));
        }
    }
    let window = builder.build(&event_loop).expect("window");
    if std::env::var_os("MTX_TRACE").is_some() {
        let size = window.inner_size();
        eprintln!("[window] {}x{}", size.width, size.height);
    }
    mark("window-built");

    // A6: снимок прошлой сессии читается до загрузки страницы и ставится в очередь
    // раньше файлов из аргументов, чтобы они стали активной вкладкой.
    let recovered = session::load();

    // Каталоги открытых документов: по ним `mtxfile://` решает, что можно отдать.
    // Доступен и ядру (при открытии через диалог), и handler'у кастомной схемы.
    let roots = std::sync::Arc::new(std::sync::Mutex::new(images::Roots::new()));
    {
        let mut guard = roots.lock().expect("roots");
        for path in &startup {
            if let Some(dir) = path.parent() {
                guard.add(dir);
            }
        }
        // Вкладки восстановления сессии тоже могут ссылаться на локальные картинки.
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
    let roots_handler = std::sync::Arc::clone(&roots);

    let slot: Rc<RefCell<Option<wry::WebView>>> = Rc::new(RefCell::new(None));
    let (app_menu, checks) = menu::build();
    let host = Rc::new(Host::new(
        Rc::clone(&slot),
        window.gtk_window().clone(),
        proxy,
        checks,
        Arc::clone(&roots),
    ));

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
        .with_url(if bench {
            "mtx://localhost/index.html?bench=1"
        } else if pastecheck {
            "mtx://localhost/index.html?pastecheck=1"
        } else if imecheck {
            "mtx://localhost/index.html?imecheck=1"
        } else if modescheck {
            "mtx://localhost/index.html?modescheck=1"
        } else {
            "mtx://localhost/index.html"
        });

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
    let proxy = event_loop.create_proxy();
    muda::MenuEvent::set_event_handler(Some(std::sync::Arc::new(move |event: muda::MenuEvent| {
        let _ = proxy.send_event(UserEvent::Menu(event.id().0.clone()));
    })));
    app_menu
        .init_for_gtk_window(&window.gtk_window().clone(), Some(container))
        .expect("строка меню GTK");
    mark("menu-built");

    let built = built.build_gtk(container)?;

    // §7.1: drop перехватывается до WebKit, иначе он загрузит файл вместо
    // интерфейса редактора.
    {
        let drop_host = Rc::clone(&host);
        dnd::connect(&built.webview(), move |paths, at| {
            drop_host.open_paths_at(&paths, "drop", Some(at));
        });
    }

    *slot.borrow_mut() = Some(built);
    mark("webview-built");

    let mut last_geometry_save = Instant::now();
    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            TaoEvent::UserEvent(UserEvent::Menu(id)) => host.dispatch(&id),
            TaoEvent::UserEvent(UserEvent::Open(paths)) => {
                host.open_paths(&paths, "second-instance");
            }
            TaoEvent::UserEvent(UserEvent::Push(event)) => {
                host.push(&event);
            }
            TaoEvent::UserEvent(UserEvent::Quit) => {
                geometry::save(&window);
                *control_flow = ControlFlow::Exit;
            }
            TaoEvent::WindowEvent {
                event: WindowEvent::Resized(_) | WindowEvent::Moved(_),
                ..
            } => {
                if last_geometry_save.elapsed() >= Duration::from_millis(250) {
                    geometry::save(&window);
                    last_geometry_save = Instant::now();
                }
            }
            TaoEvent::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                geometry::save(&window);
                // Интерфейс проверяет несохранённые вкладки и при согласии
                // вызывает `app.quit`; здесь только решаем, закрывать ли сразу.
                if !host.request_close() {
                    *control_flow = ControlFlow::Exit;
                }
            }
            _ => {}
        }
        // `app_menu` живёт столько же, сколько цикл: его Drop снимает меню с окна.
        let _ = &app_menu;
    });
}
