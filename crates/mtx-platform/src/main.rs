//! `marktext-rs` shell: tao window + wry WebView, assets served over `mtx://`.

mod dialog;
mod files;
mod host;
mod ipc_link;
mod protocol;

use std::cell::RefCell;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::OnceLock;
use std::time::Instant;

use mtx_ipc::Event;
use tao::dpi::LogicalSize;
use tao::event::{Event as TaoEvent, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoop};
use tao::platform::unix::WindowExtUnix;
use tao::window::WindowBuilder;
use wry::{PageLoadEvent, WebViewBuilder, WebViewBuilderExtUnix};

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

fn main() -> wry::Result<()> {
    mark("process-start");

    // `--bench` открывает страницу в режиме замеров §9.2 и закрывает окно,
    // когда WebView пришлёт отчёт. Путь к файлу в этом режиме не читается.
    let mut bench = false;
    let mut pastecheck = false;
    let mut imecheck = false;
    for arg in std::env::args_os().skip(1) {
        match arg.to_str() {
            Some("--bench") => bench = true,
            Some("--pastecheck") => pastecheck = true,
            Some("--imecheck") => imecheck = true,
            _ => {}
        }
    }

    // FR-FILE-1: путь из аргумента открывается сразу, без диалога.
    let startup: Option<PathBuf> = std::env::args_os().skip(1).map(PathBuf::from).find(|path| {
        let name = path.to_string_lossy();
        !name.starts_with("--")
    });

    let event_loop = EventLoop::new();
    let window = WindowBuilder::new()
        .with_title("marktext-rs")
        .with_inner_size(LogicalSize::new(1200.0, 800.0))
        .with_min_inner_size(LogicalSize::new(480.0, 320.0))
        .build(&event_loop)
        .expect("window");
    mark("window-built");

    let slot: Rc<RefCell<Option<wry::WebView>>> = Rc::new(RefCell::new(None));
    let host = Rc::new(Host::new(Rc::clone(&slot), window.gtk_window().clone()));

    let ipc_host = Rc::clone(&host);
    let load_host = Rc::clone(&host);
    let built = WebViewBuilder::new()
        .with_custom_protocol("mtx".to_owned(), protocol::handler)
        .with_ipc_handler(move |request| ipc_link::on_message(request.body(), &ipc_host))
        .with_on_page_load_handler(move |event, url| {
            let (label, finished) = match event {
                PageLoadEvent::Started => ("page-load-started", false),
                PageLoadEvent::Finished => ("page-load-finished", true),
            };
            mark(label);
            eprintln!("[page] {label} {url}");
            if !finished {
                return;
            }
            // С этого момента push-события доставляются сразу, а не копятся в очереди.
            load_host.mark_document_ready();
            let Some(path) = startup.clone() else {
                return;
            };
            match files::read_text(&path) {
                Ok(text) => {
                    load_host.set_title_from(&path);
                    eprintln!(
                        "[doc] открыт: {} ({} символов)",
                        path.display(),
                        text.chars().count()
                    );
                    load_host.push(&Event::document_opened(
                        &path.display().to_string(),
                        text,
                        "startup",
                    ));
                }
                Err(error) => eprintln!("[page] {}: {}", error.code, error.message),
            }
        })
        .with_url(if bench {
            "mtx://localhost/index.html?bench=1"
        } else if pastecheck {
            "mtx://localhost/index.html?pastecheck=1"
        } else if imecheck {
            "mtx://localhost/index.html?imecheck=1"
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
    let built = built.build_gtk(container)?;

    *slot.borrow_mut() = Some(built);
    mark("webview-built");

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        if let TaoEvent::WindowEvent {
            event: WindowEvent::CloseRequested,
            ..
        } = event
        {
            *control_flow = ControlFlow::Exit;
        }
    });
}
