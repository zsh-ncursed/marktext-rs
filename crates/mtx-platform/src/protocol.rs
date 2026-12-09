//! `mtx://` handler: serves embedded frontend assets without touching the disk.

use std::borrow::Cow;

use wry::http::{header::CONTENT_TYPE, Response};

pub fn handler(
    _webview: wry::WebViewId,
    request: wry::http::Request<Vec<u8>>,
) -> Response<Cow<'static, [u8]>> {
    let path = request.uri().path();
    match mtx_assets::resolve(path) {
        Some(asset) => Response::builder()
            .header(CONTENT_TYPE, asset.mime)
            .header("Cache-Control", "no-cache")
            .body(Cow::Borrowed(asset.body))
            .expect("valid response"),
        None => Response::builder()
            .status(404)
            .header(CONTENT_TYPE, "text/plain; charset=utf-8")
            .body(Cow::Borrowed(&b"not found"[..]))
            .expect("valid response"),
    }
}
