//! `maektext-rs` shell: tao window + wry WebView, assets served over `mtx://`.

mod ipc_link;
mod protocol;

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::OnceLock;
use std::time::Instant;

use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoop};
use tao::platform::unix::WindowExtUnix;
use tao::window::WindowBuilder;
use wry::{WebViewBuilder, WebViewBuilderExtUnix};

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

    let event_loop = EventLoop::new();
    let window = WindowBuilder::new()
        .with_title("maektext-rs")
        .with_inner_size(LogicalSize::new(1200.0, 800.0))
        .with_min_inner_size(LogicalSize::new(480.0, 320.0))
        .build(&event_loop)
        .expect("window");
    mark("window-built");

    let webview: Rc<RefCell<Option<wry::WebView>>> = Rc::new(RefCell::new(None));
    let reply_target = Rc::clone(&webview);

    let built = WebViewBuilder::new()
        .with_custom_protocol("mtx".to_owned(), protocol::handler)
        .with_ipc_handler(move |request| ipc_link::on_message(&request, &reply_target))
        .with_on_page_load_handler(|event, url| {
            let label = match event {
                wry::PageLoadEvent::Started => "page-load-started",
                wry::PageLoadEvent::Finished => "page-load-finished",
            };
            mark(label);
            eprintln!("[page] {label} {url}");
        })
        .with_url("mtx://localhost/index.html");

    // `build(&window)` wraps tao's X11 handle in a second GTK toplevel that never gets
    // mapped properly: the WebView reports its size but WebKit pauses compositing, so the
    // page never paints and `requestAnimationFrame` stops after two frames. Building into
    // tao's own GTK container keeps one window hierarchy, and the page renders.
    let container = window
        .default_vbox()
        .expect("tao window exposes a GTK container");
    let built = built.build_gtk(container)?;

    *webview.borrow_mut() = Some(built);
    mark("webview-built");

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        if let Event::WindowEvent { event: WindowEvent::CloseRequested, .. } = event {
            *control_flow = ControlFlow::Exit;
        }
    });
}