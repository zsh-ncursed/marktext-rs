//! Аварийное восстановление вкладок: снимок, который интерфейс пишет при правках.

use std::fs;
use std::path::PathBuf;

use mtx_ipc::Reply;
use serde_json::Value;

/// Ограничения защищают от случайно огромного файла сессии.
const MAX_TABS: usize = 100;
const MAX_BYTES: u64 = 32 * 1024 * 1024;

fn path() -> Option<PathBuf> {
    super::geometry::path().map(|path| path.with_file_name("session.json"))
}

/// Читает снимок, если он есть и не превышает лимит.
pub fn load() -> Option<Value> {
    let path = path()?;
    let metadata = fs::metadata(&path).ok()?;
    if metadata.len() > MAX_BYTES {
        return None;
    }
    let text = fs::read_to_string(path).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    let tabs = value.get("tabs")?.as_array()?;
    if tabs.is_empty() || tabs.len() > MAX_TABS {
        return None;
    }
    Some(value)
}

/// Проверяет форму снимка и пишет его атомарно.
pub fn save(value: &Value) -> Result<(), Reply> {
    let Some(tabs) = value.get("tabs").and_then(Value::as_array) else {
        return Err(Reply::err(0, "BAD_SESSION", "tabs должен быть массивом"));
    };
    if tabs.len() > MAX_TABS {
        return Err(Reply::err(0, "BAD_SESSION", "слишком много вкладок"));
    }
    let text = value.to_string();
    if text.len() as u64 > MAX_BYTES {
        return Err(Reply::err(0, "BAD_SESSION", "снимок слишком велик"));
    }
    let path = path().ok_or_else(|| Reply::err(0, "NO_CONFIG", "нет каталога настроек"))?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| Reply::err(0, "FS_SESSION", error.to_string()))?;
    }
    super::files::write_atomic(&path, &text)
        .map_err(|error| Reply::err(0, error.code, error.message))
}

/// Убирает снимок после штатного выхода.
pub fn clear() {
    if let Some(path) = path() {
        let _ = fs::remove_file(path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_missing_or_unbounded_tabs() {
        assert!(save(&serde_json::json!({})).is_err());
        let many: Vec<Value> = (0..=MAX_TABS).map(|_| serde_json::json!({})).collect();
        assert!(save(&serde_json::json!({ "tabs": many })).is_err());
    }
}
