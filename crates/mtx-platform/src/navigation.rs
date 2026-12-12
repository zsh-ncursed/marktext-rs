//! Что делать с переходом внутри окна.
//!
//! Решение принимается до загрузки: страницу приложения нельзя подменять,
//! иначе интерфейс исчезает вместе с вкладками и окно перестаёт закрываться.

use std::path::PathBuf;

use crate::files;

/// Судьба запрошенного перехода.
#[derive(Debug, PartialEq, Eq)]
pub enum Navigation {
    /// Наша страница: грузим как обычно.
    Allow,
    /// Локальный файл (перетащили в окно): открыть вкладкой, страницу не менять.
    OpenFile(PathBuf),
    /// Внешняя ссылка: отдать системному браузеру.
    External(String),
    /// Остальные схемы (`data:`, `javascript:`, чужие) — молча игнорировать.
    Block,
}

/// Классифицирует адрес перехода.
pub fn classify(url: &str) -> Navigation {
    if is_app(url) {
        return Navigation::Allow;
    }
    if let Some(path) = local_file(url) {
        return Navigation::OpenFile(path);
    }
    if files::url_scheme_allowed(url) {
        return Navigation::External(url.to_owned());
    }
    Navigation::Block
}

/// Адрес самой страницы: `mtx://localhost/...`.
fn is_app(url: &str) -> bool {
    url == "mtx://localhost" || url.starts_with("mtx://localhost/")
}

/// Путь из `file://`-адреса. `None` для остальных схем и для относительных
/// адресов: открывать вкладкой имеет смысл только локальный файл.
fn local_file(url: &str) -> Option<PathBuf> {
    let rest = url.strip_prefix("file://")?;
    let rest = rest
        .split(['?', '#'])
        .next()
        .unwrap_or_default()
        .trim_start_matches("localhost");
    if !rest.starts_with('/') {
        return None;
    }
    Some(PathBuf::from(files::percent_decode(rest)))
}

#[cfg(test)]
mod tests {
    use super::{classify, Navigation};

    #[test]
    fn own_page_is_allowed() {
        assert_eq!(classify("mtx://localhost/index.html"), Navigation::Allow);
        assert_eq!(
            classify("mtx://localhost/index.html?bench=1"),
            Navigation::Allow
        );
        assert_eq!(classify("mtx://localhost"), Navigation::Allow);
    }

    #[test]
    fn dropped_file_becomes_path() {
        assert_eq!(
            classify("file:///home/user/note.md"),
            Navigation::OpenFile("/home/user/note.md".into())
        );
    }

    #[test]
    fn dropped_file_decodes_host_and_percent_escapes() {
        assert_eq!(
            classify("file://localhost/tmp/%D0%B7%D0%B0%D0%BC%D0%B5%D1%82%D0%BA%D0%B0.md"),
            Navigation::OpenFile("/tmp/заметка.md".into())
        );
        assert_eq!(
            classify("file:///tmp/a%20b.md"),
            Navigation::OpenFile("/tmp/a b.md".into())
        );
    }

    #[test]
    fn query_and_fragment_are_dropped() {
        assert_eq!(
            classify("file:///tmp/a.md?x=1#top"),
            Navigation::OpenFile("/tmp/a.md".into())
        );
    }

    #[test]
    fn external_links_leave_the_window() {
        assert_eq!(
            classify("https://example.com/a"),
            Navigation::External("https://example.com/a".into())
        );
        assert_eq!(
            classify("mailto:user@example.com"),
            Navigation::External("mailto:user@example.com".into())
        );
    }

    #[test]
    fn foreign_schemes_are_blocked() {
        assert_eq!(classify("about:blank"), Navigation::Block);
        assert_eq!(classify("javascript:alert(1)"), Navigation::Block);
        assert_eq!(classify("data:text/html,<b>x</b>"), Navigation::Block);
        assert_eq!(
            classify("mtxfile://localhost/?p=/etc/passwd"),
            Navigation::Block
        );
        // Относительный file-адрес не даёт пути: открывать нечего.
        assert_eq!(classify("file://note.md"), Navigation::Block);
    }
}
