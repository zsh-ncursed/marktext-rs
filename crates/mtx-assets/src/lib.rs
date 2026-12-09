//! Frontend assets embedded into the executable and served over the `mtx://` scheme.

use include_dir::{include_dir, Dir};

static DIST: Dir<'static> = include_dir!("$OUT_DIR/ui");

#[derive(Debug)]
pub struct Asset {
    pub mime: &'static str,
    pub body: &'static [u8],
}

/// Resolves a request path (`/`, `/assets/index-abc.js`, …) to an embedded file.
pub fn resolve(path: &str) -> Option<Asset> {
    let rel = path.trim_start_matches('/');
    let rel = if rel.is_empty() { "index.html" } else { rel };
    let file = DIST.get_file(rel)?;
    Some(Asset {
        mime: mime_for(rel),
        body: file.contents(),
    })
}

fn mime_for(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "woff2" => "font/woff2",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn index_is_served_for_root() {
        let asset = super::resolve("/").expect("index.html must be embedded");
        assert_eq!(asset.mime, "text/html; charset=utf-8");
    }

    #[test]
    fn unknown_path_is_missing() {
        assert!(super::resolve("/nope.js").is_none());
    }
}
