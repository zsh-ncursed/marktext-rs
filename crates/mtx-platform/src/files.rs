//! Чтение и запись документов: кодировки, переводы строк, атомарная запись (FR-FILE-3..5).

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use crate::encoding::{self, Decoded, LineEnding, TextEncoding};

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

/// Читает файл, определяя кодировку и переводы строк.
/// В лог попадает размер: адрес виртуального файла ничего не говорит о содержимом.
pub fn read_document(path: &Path) -> Result<Decoded, FileError> {
    let bytes = fs::read(path)
        .map_err(|error| FileError::new("FS_READ", format!("{}: {error}", path.display())))?;
    if std::env::var_os("MTX_TRACE").is_some() {
        eprintln!(
            "[files] {} байт, {}: {}",
            bytes.len(),
            encoding::decode(&bytes).encoding.name(),
            path.display()
        );
    }
    Ok(encoding::decode(&bytes))
}

/// Читает файл как UTF-8 (совместимая обёртка для мест, где кодировка не важна).
#[cfg(test)]
pub fn read_text(path: &Path) -> Result<String, FileError> {
    Ok(read_document(path)?.text)
}

/// Пишет через временный файл рядом и `rename`, чтобы не оставить половину документа.
/// Права существующего файла сохраняются: временный получает их до `rename`.
pub fn write_atomic(path: &Path, text: &str) -> Result<(), FileError> {
    write_bytes_atomic(path, text.as_bytes())
}

/// Пишет байты атомарно, сохраняя права существующего файла (FR-FILE-3).
pub fn write_bytes_atomic(path: &Path, bytes: &[u8]) -> Result<(), FileError> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let temporary: PathBuf = parent.join(format!(".{name}.mtx-{}", std::process::id()));

    let mut file = fs::File::create(&temporary)
        .map_err(|error| FileError::new("FS_WRITE", format!("{}: {error}", temporary.display())))?;
    file.write_all(bytes)
        .and_then(|()| file.sync_all())
        .map_err(|error| FileError::new("FS_WRITE", format!("{}: {error}", temporary.display())))?;
    drop(file);

    // Права существующего файла переносятся на временный до переименования.
    if let Ok(metadata) = fs::metadata(path) {
        let _ = fs::set_permissions(&temporary, metadata.permissions());
    }

    fs::rename(&temporary, path).map_err(|error| {
        let _ = fs::remove_file(&temporary);
        FileError::new("FS_WRITE", format!("{}: {error}", path.display()))
    })
}

/// Записывает текст в заданной кодировке и с заданными переводами строк.
/// Возвращает `true`, если при кодировании были потери (символы не представимы).
pub fn write_document(
    path: &Path,
    text: &str,
    encoding: TextEncoding,
    line_ending: LineEnding,
    bom: bool,
) -> Result<bool, FileError> {
    let (bytes, lost) = encoding::encode(text, encoding, line_ending, bom);
    write_bytes_atomic(path, &bytes)?;
    Ok(lost)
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

/// Создаёт пустой файл, не перезаписывая существующий (§4.6).
pub fn create_file(path: &Path) -> Result<(), FileError> {
    if path.exists() {
        return Err(FileError::new(
            "EXISTS",
            format!("{} уже существует", path.display()),
        ));
    }
    let Some(parent) = path.parent() else {
        return Err(FileError::new("BAD_NAME", "у пути нет каталога"));
    };
    if !parent.is_dir() {
        return Err(FileError::new(
            "NOT_DIR",
            format!("{} не каталог", parent.display()),
        ));
    }
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map(|_| ())
        .map_err(|error| FileError::new("FS_CREATE", format!("{}: {error}", path.display())))
}

/// Создаёт каталог, не затирая существующий (§4.6).
pub fn create_dir(path: &Path) -> Result<(), FileError> {
    if path.exists() {
        return Err(FileError::new(
            "EXISTS",
            format!("{} уже существует", path.display()),
        ));
    }
    fs::create_dir(path)
        .map_err(|error| FileError::new("FS_CREATE", format!("{}: {error}", path.display())))
}

/// Удаляет файл в корзину (FR-FILE-6). На Linux — через `gio trash`, чтобы
/// файл можно было восстановить; если `gio` недоступен, возвращает ошибку,
/// а не удаляет безвозвратно.
pub fn trash(path: &Path) -> Result<(), FileError> {
    if !path.exists() {
        return Err(FileError::new(
            "NOT_FOUND",
            format!("{} не существует", path.display()),
        ));
    }
    let output = std::process::Command::new("gio")
        .arg("trash")
        .arg(path)
        .output()
        .map_err(|error| FileError::new("FS_TRASH", format!("gio: {error}")))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(FileError::new(
            "FS_TRASH",
            format!("{}: {}", path.display(), stderr.trim()),
        ));
    }
    Ok(())
}

/// Перемещает файл или папку в другой каталог (FR-FILE-6), не перезаписывая
/// существующий файл с тем же именем.
pub fn move_to(path: &Path, target_dir: &Path) -> Result<PathBuf, FileError> {
    let Some(name) = path.file_name() else {
        return Err(FileError::new("BAD_NAME", "у пути нет имени файла"));
    };
    if !target_dir.is_dir() {
        return Err(FileError::new(
            "NOT_DIR",
            format!("{} не каталог", target_dir.display()),
        ));
    }
    let target = target_dir.join(name);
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
        .map_err(|error| FileError::new("FS_MOVE", format!("{}: {error}", path.display())))?;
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
    fn non_utf8_is_decoded_with_detected_encoding() {
        let path = scratch("latin1.md");
        // 0xFF 0xFE — BOM UTF-16LE, дальше «A» в UTF-16LE.
        fs::write(&path, [0xFF, 0xFE, 0x41, 0x00]).expect("seed");
        let decoded = read_document(&path).expect("read");
        assert_eq!(decoded.text, "A");
        assert_eq!(decoded.encoding.name(), "utf-16le");
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn write_document_keeps_encoding_and_line_endings() {
        let path = scratch("cp1251.md");
        let lost = write_document(
            &path,
            "Привет\r\nмир",
            TextEncoding::Other(encoding_rs::WINDOWS_1251),
            LineEnding::Crlf,
            false,
        )
        .expect("write");
        assert!(!lost);
        let decoded = read_document(&path).expect("read");
        assert_eq!(decoded.text, "Привет\r\nмир");
        assert_eq!(decoded.encoding.name(), "windows-1251");
        assert_eq!(decoded.line_ending, LineEnding::Crlf);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn write_bytes_atomic_preserves_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let path = scratch("perms.md");
        fs::write(&path, "old").expect("seed");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).expect("chmod");
        write_atomic(&path, "new").expect("write");
        let mode = fs::metadata(&path).expect("meta").permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn create_file_and_dir_refuse_existing() {
        let dir = scratch("create");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("каталог теста");
        let file = dir.join("new.md");
        create_file(&file).expect("файл создан");
        assert!(file.is_file());
        assert_eq!(create_file(&file).expect_err("повтор").code, "EXISTS");

        let sub = dir.join("sub");
        create_dir(&sub).expect("каталог создан");
        assert!(sub.is_dir());
        assert_eq!(create_dir(&sub).expect_err("повтор").code, "EXISTS");

        let missing = dir.join("nope").join("a.md");
        assert_eq!(
            create_file(&missing).expect_err("нет каталога").code,
            "NOT_DIR"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn move_to_moves_and_refuses_collision() {
        let dir = rename_dir("move-dir");
        let target_dir = dir.join("sub");
        fs::create_dir_all(&target_dir).expect("sub");
        let from = dir.join("a.md");
        write_atomic(&from, "a").expect("write");
        let moved = move_to(&from, &target_dir).expect("move");
        assert_eq!(moved, target_dir.join("a.md"));
        assert!(!from.exists());
        assert_eq!(read_text(&moved).expect("read"), "a");

        // Коллизия: файл с тем же именем уже есть.
        write_atomic(&from, "b").expect("write");
        assert_eq!(
            move_to(&from, &target_dir).expect_err("exists").code,
            "EXISTS"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn trash_reports_missing_file() {
        let path = scratch("nope-trash.md");
        let _ = fs::remove_file(&path);
        assert_eq!(trash(&path).expect_err("missing").code, "NOT_FOUND");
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
