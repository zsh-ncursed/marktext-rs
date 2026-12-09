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

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let mut path = std::env::temp_dir();
        path.push(format!("mtx-files-{}-{name}", std::process::id()));
        path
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
}
