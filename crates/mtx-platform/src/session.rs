//! Аварийное восстановление вкладок: снимок, который интерфейс пишет при правках.

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};

use mtx_ipc::Reply;
use serde_json::Value;

/// Ограничения защищают от случайно огромного файла сессии.
const MAX_TABS: usize = 100;
/// Окон в сессии: больше — это уже не редактор, а недоразумение.
const MAX_WINDOWS: usize = 16;
const MAX_BYTES: u64 = 32 * 1024 * 1024;

/// Файл снимка сессии рядом с геометрией окна.
pub fn path() -> Option<PathBuf> {
    super::geometry::path().map(|path| path.with_file_name("session.json"))
}

/// Читает снимки всех окон (§4.5). Новый формат — `{ "windows": [ {tabs…} ] }`,
/// старый — один объект с `tabs`; он читается как список из одного окна.
pub fn load_windows() -> Vec<Value> {
    let Some(path) = path() else {
        return Vec::new();
    };
    let Ok(metadata) = fs::metadata(&path) else {
        return Vec::new();
    };
    if metadata.len() > MAX_BYTES {
        return Vec::new();
    }
    let Ok(text) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let Ok(value) = serde_json::from_str::<Value>(&text) else {
        return Vec::new();
    };

    let windows = if let Some(items) = value.get("windows").and_then(Value::as_array) {
        items.clone()
    } else if value.get("tabs").is_some() {
        vec![value]
    } else {
        return Vec::new();
    };

    windows
        .into_iter()
        .filter(|window| {
            window
                .get("tabs")
                .and_then(Value::as_array)
                .map(|tabs| !tabs.is_empty() && tabs.len() <= MAX_TABS)
                .unwrap_or(false)
        })
        .collect()
}

/// Проверяет форму снимка и пишет его атомарно.
pub fn save(value: &Value) -> Result<(), Reply> {
    if let Some(windows) = value.get("windows").and_then(Value::as_array) {
        if windows.len() > MAX_WINDOWS {
            return Err(Reply::err(0, "BAD_SESSION", "слишком много окон"));
        }
        for window in windows {
            let tabs = window
                .get("tabs")
                .and_then(Value::as_array)
                .ok_or_else(|| Reply::err(0, "BAD_SESSION", "tabs должен быть массивом"))?;
            if tabs.len() > MAX_TABS {
                return Err(Reply::err(0, "BAD_SESSION", "слишком много вкладок"));
            }
        }
    } else {
        let Some(tabs) = value.get("tabs").and_then(Value::as_array) else {
            return Err(Reply::err(0, "BAD_SESSION", "tabs должен быть массивом"));
        };
        if tabs.len() > MAX_TABS {
            return Err(Reply::err(0, "BAD_SESSION", "слишком много вкладок"));
        }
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

/// Снимки окон по слотам: каждый интерфейс присылает свой снимок, а на диск
/// уходит общий файл `{ "windows": [...] }` (§4.5).
static SLOTS: LazyLock<Mutex<BTreeMap<usize, Value>>> =
    LazyLock::new(|| Mutex::new(BTreeMap::new()));

/// Сохраняет снимок одного окна и переписывает общий файл сессии.
pub fn save_slot(slot: usize, value: &Value) -> Result<(), Reply> {
    validate(value)?;
    let mut slots = SLOTS.lock().expect("session slots");
    slots.insert(slot, value.clone());
    write_combined(&slots)
}

/// Забывает снимок закрытого окна.
pub fn clear_slot(slot: usize) {
    let mut slots = SLOTS.lock().expect("session slots");
    slots.remove(&slot);
    let _ = write_combined(&slots);
}

/// Забывает все снимки (штатный выход).
pub fn clear_all() {
    SLOTS.lock().expect("session slots").clear();
    clear();
}

fn write_combined(slots: &BTreeMap<usize, Value>) -> Result<(), Reply> {
    if slots.is_empty() {
        clear();
        return Ok(());
    }
    let windows: Vec<Value> = slots.values().cloned().collect();
    save(&serde_json::json!({ "windows": windows }))
}

/// Проверяет форму снимка одного окна.
fn validate(value: &Value) -> Result<(), Reply> {
    let Some(tabs) = value.get("tabs").and_then(Value::as_array) else {
        return Err(Reply::err(0, "BAD_SESSION", "tabs должен быть массивом"));
    };
    if tabs.len() > MAX_TABS {
        return Err(Reply::err(0, "BAD_SESSION", "слишком много вкладок"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// Тесты делят файл сессии и глобальные слоты: идут по одному.
    static TEST_LOCK: Mutex<()> = Mutex::new(());

    fn lock() -> std::sync::MutexGuard<'static, ()> {
        TEST_LOCK.lock().unwrap_or_else(|error| error.into_inner())
    }

    #[test]
    fn rejects_missing_or_unbounded_tabs() {
        let _guard = lock();
        assert!(save(&serde_json::json!({})).is_err());
        let many: Vec<Value> = (0..=MAX_TABS).map(|_| serde_json::json!({})).collect();
        assert!(save(&serde_json::json!({ "tabs": many })).is_err());
    }

    #[test]
    fn accepts_windows_payload() {
        let _guard = lock();
        let payload = serde_json::json!({
            "windows": [
                { "tabs": [{ "text": "a" }], "active": 0 },
                { "tabs": [{ "text": "b" }], "active": 0 }
            ]
        });
        assert!(save(&payload).is_ok());
    }

    #[test]
    fn slots_combine_into_one_file() {
        let _guard = lock();
        let first = serde_json::json!({ "tabs": [{ "text": "a" }], "active": 0 });
        let second = serde_json::json!({ "tabs": [{ "text": "b" }], "active": 0 });
        assert!(save_slot(0, &first).is_ok());
        assert!(save_slot(1, &second).is_ok());
        let loaded = load_windows();
        assert_eq!(loaded.len(), 2);
        clear_slot(1);
        assert_eq!(load_windows().len(), 1);
        clear_all();
        assert!(load_windows().is_empty());
    }

    #[test]
    fn rejects_too_many_windows() {
        let _guard = lock();
        let windows: Vec<Value> = (0..=MAX_WINDOWS)
            .map(|_| serde_json::json!({ "tabs": [{ "text": "a" }], "active": 0 }))
            .collect();
        assert!(save(&serde_json::json!({ "windows": windows })).is_err());
    }
}
