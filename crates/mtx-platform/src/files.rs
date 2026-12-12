//! Чтение и запись документов: UTF-8, атомарная запись (FR-FILE-3).

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

/// Ошибка файловой операции в терминах протокола.
#[derive(Debug)]
pub struct FileError {
    pub code: &'static str,
    pub message: String,
}

impl FileError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

/// Читает файл как UTF-8. BOM снимается, переводы строк сохраняются как есть.
/// В лог попадает размер: адрес виртуального файла ничего не говорит о содержимом.
pub fn read_text(path: &Path) -> Result<String, FileError> {
    let bytes = fs::read(path)
        .map_err(|error| FileError::new("FS_READ", format!("{}: {error}", path.display())))?;
    let bytes = match bytes.strip_prefix(&[0xEF, 0xBB, 0xBF][..]) {
        Some(rest) => rest.to_vec(),
        None => bytes,
    };
    if std::env::var_os("MTX_TRACE").is_some() {
        eprintln!("[files] {} байт: {}", bytes.len(), path.display());
    }
    String::from_utf8(bytes).map_err(|error| {
        FileError::new(
            "ENCODING",
            format!(
                "{}: не UTF-8 (байт {})",
                path.display(),
                error.utf8_error().valid_up_to()
            ),
        )
    })
}

/// Пишет через временный файл рядом и `rename`, чтобы не оставить половину документа.
pub fn write_atomic(path: &Path, text: &str) -> Result<(), FileError> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let temporary: PathBuf = parent.join(format!(".{name}.mtx-{}", std::process::id()));

    let mut file = fs::File::create(&temporary)
        .map_err(|error| FileError::new("FS_WRITE", format!("{}: {error}", temporary.display())))?;
    file.write_all(text.as_bytes())
        .and_then(|()| file.sync_all())
        .map_err(|error| FileError::new("FS_WRITE", format!("{}: {error}", temporary.display())))?;
    drop(file);

    fs::rename(&temporary, path).map_err(|error| {
        let _ = fs::remove_file(&temporary);
        FileError::new("FS_WRITE", format!("{}: {error}", path.display()))
    })
}

/// Переименовывает документ в пределах его каталога, не перезаписывая чужой файл.
pub fn rename(path: &Path, name: &str) -> Result<PathBuf, FileError> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return Err(FileError::new("BAD_NAME", "пустое имя файла"));
    }
    if trimmed.contains('/') || trimmed.contains('\\') {
        return Err(FileError::new(
            "BAD_NAME",
            "имя не должно содержать разделителей пути",
        ));
    }
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let target = parent.join(trimmed);
    if target == path {
        return Ok(target);
    }
    if target.exists() {
        return Err(FileError::new(
            "EXISTS",
            format!("{} уже существует", target.display()),
        ));
    }
    fs::rename(path, &target)
        .map_err(|error| FileError::new("FS_RENAME", format!("{}: {error}", path.display())))?;
    if std::env::var_os("MTX_TRACE").is_some() {
        eprintln!(
            "[files] переименован: {} → {}",
            path.display(),
            target.display()
        );
    }
    Ok(target)
}

/// Приводит аргумент командной строки к пути: рабочие столы передают файлы
/// в виде `file://`-URL (`%u` у Thunar и Exo), а также путями (`%f`).
///
/// Проценты раскрываются как в URL, но только для локальных путей: имя файла
/// с буквальным `%20` сохраняется.
pub fn arg_path(raw: &std::ffi::OsStr) -> PathBuf {
    let Some(text) = raw.to_str() else {
        return PathBuf::from(raw);
    };
    let Some(rest) = text.strip_prefix("file://") else {
        return PathBuf::from(text);
    };
    let rest = rest
        .split(['?', '#'])
        .next()
        .unwrap_or_default()
        .trim_start_matches("localhost");
    PathBuf::from(percent_decode(rest))
}

pub(crate) fn percent_decode(text: &str) -> String {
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

/// Открывает каталог файла в системном менеджере (Linux: `xdg-open`).
pub fn reveal(path: &Path) -> Result<(), FileError> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    std::process::Command::new("xdg-open")
        .arg(parent)
        .spawn()
        .map(|_| ())
        .map_err(|error| FileError::new("FS_REVEAL", format!("xdg-open: {error}")))
}

/// Разрешённые схемы для внешнего открытия.
pub(crate) fn url_scheme_allowed(url: &str) -> bool {
    url.starts_with("http://") || url.starts_with("https://") || url.starts_with("mailto:")
}

/// Открыть внешний URL браузером по умолчанию (Ctrl+Click по ссылке).
pub fn open_url(url: &str) -> Result<(), FileError> {
    if !url_scheme_allowed(url) {
        return Err(FileError::new("URL_REJECTED", "недопустимая схема ссылки"));
    }
    std::process::Command::new("xdg-open")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|error| FileError::new("URL_OPEN", format!("xdg-open: {error}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let mut path = std::env::temp_dir();
        path.push(format!("mtx-files-{}-{name}", std::process::id()));
        path
    }

    #[test]
    fn file_urls_become_paths() {
        use std::ffi::OsStr;
        assert_eq!(
            arg_path(OsStr::new("file:///tmp/a%20b.md")),
            PathBuf::from("/tmp/a b.md")
        );
        assert_eq!(
            arg_path(OsStr::new("file://localhost/tmp/%D1%84.md")),
            PathBuf::from("/tmp/ф.md")
        );
        assert_eq!(
            arg_path(OsStr::new("file:///tmp/100%25.md")),
            PathBuf::from("/tmp/100%.md")
        );
        assert_eq!(
            arg_path(OsStr::new("/tmp/a%20b.md")),
            PathBuf::from("/tmp/a%20b.md")
        );
        assert_eq!(
            arg_path(OsStr::new("file:///tmp/x.md?a#b")),
            PathBuf::from("/tmp/x.md")
        );
    }

    #[test]
    fn roundtrip_keeps_text_verbatim() {
        let path = scratch("roundtrip.md");
        let text = "# заголовок\r\n\nстрока **жирная**\n";
        write_atomic(&path, text).expect("write");
        assert_eq!(read_text(&path).expect("read"), text);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn bom_is_stripped() {
        let path = scratch("bom.md");
        fs::write(&path, [&[0xEF, 0xBB, 0xBF][..], b"text"].concat()).expect("seed");
        assert_eq!(read_text(&path).expect("read"), "text");
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn invalid_utf8_is_reported_as_encoding_error() {
        let path = scratch("latin1.md");
        fs::write(&path, [0xFF, 0xFE, 0x41]).expect("seed");
        assert_eq!(read_text(&path).expect_err("must fail").code, "ENCODING");
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn open_url_allows_web_schemes_only() {
        assert!(url_scheme_allowed("https://example.com"));
        assert!(url_scheme_allowed("http://example.com"));
        assert!(url_scheme_allowed("mailto:test@example.com"));
        assert!(!url_scheme_allowed("javascript:alert(1)"));
        assert!(!url_scheme_allowed("file:///etc/passwd"));
        assert!(!url_scheme_allowed("not a url"));
    }

    fn rename_dir(name: &str) -> PathBuf {
        let dir = scratch(name);
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("dir");
        dir
    }

    #[test]
    fn rename_moves_file_in_place() {
        let dir = rename_dir("rename-move-dir");
        let from = dir.join("a.md");
        write_atomic(&from, "# a\n").expect("write");
        let moved = rename(&from, "b.md").expect("rename");
        assert_eq!(moved, dir.join("b.md"));
        assert_eq!(read_text(&moved).expect("read"), "# a\n");
        assert!(!from.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rename_refuses_paths_and_collisions() {
        let dir = rename_dir("rename-guard-dir");
        let from = dir.join("a.md");
        let occupied = dir.join("b.md");
        write_atomic(&from, "a").expect("write");
        write_atomic(&occupied, "b").expect("write");
        assert_eq!(
            rename(&from, "../x.md").expect_err("slash").code,
            "BAD_NAME"
        );
        assert_eq!(rename(&from, "b.md").expect_err("exists").code, "EXISTS");
        assert_eq!(read_text(&occupied).expect("read"), "b");
        let _ = fs::remove_dir_all(&dir);
    }
}
