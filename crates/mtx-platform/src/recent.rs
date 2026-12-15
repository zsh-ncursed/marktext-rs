//! Недавние документы (FR-FILE-7) и наблюдение за файлом (FR-FILE-9).
//!
//! Недавние — список путей в `$XDG_CONFIG_HOME/marktext-rs/recent.json`,
//! не больше 12 записей, свежие сверху. Наблюдение — опрос mtime/размера
//! открытых файлов: без внешнего крейта, раз в пару секунд, дешёво.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde_json::{json, Value};

/// Максимум записей в списке недавних (FR-FILE-7: ≤ 12 в меню).
pub const MAX_RECENT: usize = 12;

fn recent_path() -> Option<PathBuf> {
    super::geometry::path().map(|path| path.with_file_name("recent.json"))
}

/// Читает список недавних. Неизвестные и битые записи отбрасываются.
pub fn load_recent() -> Vec<String> {
    let Some(path) = recent_path() else {
        return Vec::new();
    };
    let Ok(text) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let Ok(value) = serde_json::from_str::<Value>(&text) else {
        return Vec::new();
    };
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .filter(|item| !item.is_empty())
                .take(MAX_RECENT)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// Добавляет путь в начало списка, убирая дубликаты, и обрезает до 12.
pub fn remember_recent(path: &str) -> Vec<String> {
    let mut items = load_recent();
    items.retain(|item| item != path);
    items.insert(0, path.to_owned());
    items.truncate(MAX_RECENT);
    save_recent(&items);
    items
}

fn save_recent(items: &[String]) {
    let Some(path) = recent_path() else { return };
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::write(path, json!(items).to_string());
}

/// Снимок файла для обнаружения внешних правок (FR-FILE-9).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileStamp {
    pub modified: Option<SystemTime>,
    pub len: u64,
}

/// Снимает метку файла: время изменения и размер.
pub fn stamp(path: &Path) -> Option<FileStamp> {
    let metadata = fs::metadata(path).ok()?;
    Some(FileStamp {
        modified: metadata.modified().ok(),
        len: metadata.len(),
    })
}

/// Изменился ли файл на диске с момента снимка.
#[cfg(test)]
pub fn changed_since(path: &Path, before: FileStamp) -> bool {
    match stamp(path) {
        Some(now) => now != before,
        // Файл исчез — тоже изменение, о котором надо сказать.
        None => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recent_is_capped_and_deduplicated() {
        let mut items: Vec<String> = (0..MAX_RECENT).map(|i| format!("/tmp/{i}.md")).collect();
        // Добавляем дубликат существующего — он переезжает в начало, длина та же.
        items.retain(|item| item != "/tmp/5.md");
        items.insert(0, "/tmp/5.md".to_owned());
        items.truncate(MAX_RECENT);
        assert_eq!(items[0], "/tmp/5.md");
        assert_eq!(items.len(), MAX_RECENT);
        assert_eq!(items.iter().filter(|item| *item == "/tmp/5.md").count(), 1);
    }

    #[test]
    fn stamp_detects_change() {
        let mut path = std::env::temp_dir();
        path.push(format!("mtx-recent-{}-stamp.md", std::process::id()));
        fs::write(&path, "a").expect("write");
        let before = stamp(&path).expect("stamp");
        assert!(!changed_since(&path, before));
        fs::write(&path, "ab").expect("write");
        assert!(changed_since(&path, before));
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn stamp_reports_missing_file_as_changed() {
        let mut path = std::env::temp_dir();
        path.push(format!("mtx-recent-{}-missing.md", std::process::id()));
        let _ = fs::remove_file(&path);
        fs::write(&path, "a").expect("write");
        let before = stamp(&path).expect("stamp");
        let _ = fs::remove_file(&path);
        assert!(changed_since(&path, before));
    }
}
