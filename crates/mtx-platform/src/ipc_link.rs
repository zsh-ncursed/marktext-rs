//! Bridge between the WebView message handler and the typed IPC envelope.

use std::cell::RefCell;
use std::rc::Rc;

use wry::WebView;

pub fn on_message(request: &wry::http::Request<String>, target: &Rc<RefCell<Option<WebView>>>) {
    if std::env::var_os("MTX_TRACE").is_some() {
        let body = request.body();
        let shown: String = body.chars().take(240).collect();
        eprintln!("[ipc] <- {shown}");
    }
    let (reply, event) = mtx_ipc::dispatch(request.body());

    if let Some(event) = event {
        match event {
            mtx_ipc::Event::AppReady { renderer_ms } => {
                super::mark("app-ready");
                eprintln!("[boot] renderer-ready {renderer_ms}");
            }
            mtx_ipc::Event::Ping => {}
        }
    }

    let webview = target.borrow();
    let Some(webview) = webview.as_ref() else {
        return;
    };
    let payload = serde_json::to_string(&reply).expect("reply is serializable");
    let script = format!("window.__mtx_receive && window.__mtx_receive({payload});");
    if let Err(error) = webview.evaluate_script(&script) {
        eprintln!("[ipc] failed to deliver reply: {error}");
    }
}