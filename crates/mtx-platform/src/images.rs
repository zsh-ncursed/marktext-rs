//! Отдача локальных файлов документа по схеме `mtxfile://`.
//!
//! Картинка в Markdown ссылается на файл рядом с документом (`./pic.png`) или
//! абсолютным путём. WebView по схеме `mtx://` таких файлов не видит: там только
//! встроенные ассеты. Поэтому для изображений заведена отдельная схема.
//!
//! Безопасность: запрос несёт путь в query (`mtxfile://localhost/?p=/abs/path.png`),
//! а не в host-части, потому что WebKit нормализует host и ломает имена с
//! пробелами и юникодом. Резолвер отдаёт только файлы изображений и только
//! внутри каталога открытого документа либо по абсолютному пути, который
//! начинается с одного из разрешённых корней (каталоги открытых документов).

use std::borrow::Cow;
use std::path::{Path, PathBuf};

use wry::http::{header::CONTENT_TYPE, Response};

/// Типы, которые резолвер согласен отдавать. Всё остальное — 403: документ
/// не должен уметь читать произвольные файлы через картинку.
const IMAGE_TYPES: [(&str, &str); 8] = [
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("gif", "image/gif"),
    ("webp", "image/webp"),
    ("svg", "image/svg+xml"),
    ("bmp", "image/bmp"),
    ("avif", "image/avif"),
];

/// Каталоги, внутри которых разрешено читать файлы: по одному на открытый документ.
#[derive(Debug, Default)]
pub struct Roots {
    dirs: Vec<PathBuf>,
}

impl Roots {
    pub fn new() -> Self {
        Self::default()
    }

    /// Регистрирует каталог документа. Возвращает `true`, если он новый.
    pub fn add(&mut self, dir: &Path) -> bool {
        let canonical = dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf());
        if self.dirs.iter().any(|known| known == &canonical) {
            return false;
        }
        self.dirs.push(canonical);
        true
    }

    /// Проверяет, что путь лежит внутри одного из зарегистрированных каталогов.
    /// Для ещё не существующего файла (404) каноникализуем родителя: иначе
    /// проверка ошибочно превращала «нет файла» в «нет доступа».
    pub fn allows(&self, path: &Path) -> bool {
        let canonical = match path.canonicalize() {
            Ok(value) => value,
            Err(_) => {
                let Some(parent) = path.parent().and_then(|dir| dir.canonicalize().ok()) else {
                    return false;
                };
                let Some(name) = path.file_name() else {
                    return false;
                };
                parent.join(name)
            }
        };
        self.dirs.iter().any(|root| canonical.starts_with(root))
    }
}

fn mime_for(path: &Path) -> Option<&'static str> {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())?
        .to_ascii_lowercase();
    IMAGE_TYPES
        .iter()
        .find(|(candidate, _)| *candidate == extension)
        .map(|(_, mime)| *mime)
}

/// Достаёт путь из query запроса: `?p=<процентно-закодированный путь>`.
pub fn path_from_query(uri: &str) -> Option<PathBuf> {
    let query = uri.split_once('?')?.1;
    for pair in query.split('&') {
        let Some((key, value)) = pair.split_once('=') else {
            continue;
        };
        if key != "p" {
            continue;
        }
        let decoded = percent_decode(value);
        if decoded.is_empty() {
            return None;
        }
        return Some(PathBuf::from(decoded));
    }
    None
}

fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let digits = std::str::from_utf8(&bytes[index + 1..index + 3]).unwrap_or_default();
            if let Ok(byte) = u8::from_str_radix(digits, 16) {
                out.push(byte);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn plain(status: u16, body: &'static str) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(Cow::Borrowed(body.as_bytes()))
        .expect("valid response")
}

fn trace(uri: &str, status: u16) {
    if std::env::var_os("MTX_TRACE").is_some() {
        eprintln!("[mtxfile] {status} {uri}");
    }
}

/// Отдаёт файл изображения, если он разрешён. Иначе — понятный отказ.
pub fn serve(uri: &str, roots: &Roots) -> Response<Cow<'static, [u8]>> {
    let Some(path) = path_from_query(uri) else {
        trace(uri, 400);
        return plain(400, "bad request");
    };

    let Some(mime) = mime_for(&path) else {
        trace(uri, 403);
        return plain(403, "not an image");
    };
    if !roots.allows(&path) {
        trace(uri, 403);
        return plain(403, "outside document folder");
    }

    match std::fs::read(&path) {
        Ok(bytes) => {
            trace(uri, 200);
            Response::builder()
                .header(CONTENT_TYPE, mime)
                .header("Cache-Control", "no-cache")
                .body(Cow::Owned(bytes))
                .expect("valid response")
        }
        Err(_) => {
            trace(uri, 404);
            plain(404, "not found")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch_dir(name: &str) -> PathBuf {
        let mut path = std::env::temp_dir();
        path.push(format!("mtx-img-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("dir");
        path
    }

    #[test]
    fn query_path_is_decoded() {
        assert_eq!(
            path_from_query("mtxfile://localhost/?p=%2Ftmp%2Fa%20b.png"),
            Some(PathBuf::from("/tmp/a b.png"))
        );
        assert_eq!(
            path_from_query("mtxfile://localhost/?p=/tmp/%D1%84.png"),
            Some(PathBuf::from("/tmp/ф.png"))
        );
        assert_eq!(path_from_query("mtxfile://localhost/"), None);
        assert_eq!(path_from_query("mtxfile://localhost/?p="), None);
    }

    #[test]
    fn only_image_extensions_are_served() {
        let dir = scratch_dir("ext");
        let image = dir.join("a.png");
        std::fs::write(&image, b"x").expect("write");
        let text = dir.join("a.md");
        std::fs::write(&text, b"x").expect("write");

        let mut roots = Roots::new();
        roots.add(&dir);

        let uri = format!("mtxfile://localhost/?p={}", image.display());
        assert_eq!(serve(&uri, &roots).status(), 200);

        let uri = format!("mtxfile://localhost/?p={}", text.display());
        assert_eq!(serve(&uri, &roots).status(), 403);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn path_outside_roots_is_refused() {
        let dir = scratch_dir("inside");
        let other = scratch_dir("outside");
        let image = other.join("secret.png");
        std::fs::write(&image, b"x").expect("write");

        let mut roots = Roots::new();
        roots.add(&dir);

        let uri = format!("mtxfile://localhost/?p={}", image.display());
        assert_eq!(serve(&uri, &roots).status(), 403);

        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&other);
    }

    #[test]
    fn missing_file_is_404() {
        let dir = scratch_dir("missing");
        let mut roots = Roots::new();
        roots.add(&dir);
        let uri = format!("mtxfile://localhost/?p={}", dir.join("nope.png").display());
        assert_eq!(serve(&uri, &roots).status(), 404);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn roots_deduplicate() {
        let dir = scratch_dir("dedupe");
        let mut roots = Roots::new();
        assert!(roots.add(&dir));
        assert!(!roots.add(&dir));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
