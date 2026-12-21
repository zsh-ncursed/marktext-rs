//! Импорт настроек, клавиш и восстановленных вкладок из Mark Text (§6.3, A7).
//!
//! Перенос — перенос данных, а не кода: `preference.json` содержит те же имена
//! ключей, что и наша схема, поэтому данные копируются по одному совпадению
//! имени и проверяются валидатором настроек. `keybindings.json` переносится в
//! наш формат, `recovery/*.json` — в снимок сессии, если своего ещё нет.
//!
//! Импорт идемпотентен и безопасен при частично испорченных файлах: каждый
//! файл читается отдельно, ошибка одного не отменяет остальные.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::keybindings::Keymap;
use crate::settings::{find, Settings};

/// Итог импорта: что и сколько перенесено.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Report {
    pub source: String,
    pub preferences: usize,
    pub preferences_skipped: usize,
    pub keybindings: usize,
    pub keybinding_issues: usize,
    pub recovered: usize,
}

impl Report {
    pub fn to_json(&self) -> Value {
        json!({
            "source": self.source,
            "preferences": self.preferences,
            "preferencesSkipped": self.preferences_skipped,
            "keybindings": self.keybindings,
            "keybindingIssues": self.keybinding_issues,
            "recovered": self.recovered,
        })
    }
}

/// Каталог данных Mark Text: переменная окружения важнее платформенного пути.
pub fn mark_text_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("MTX_MARKTEXT_DIR") {
        let dir = PathBuf::from(dir);
        return dir.is_dir().then_some(dir);
    }
    let base = if cfg!(target_os = "macos") {
        std::env::var_os("HOME").map(|home| PathBuf::from(home).join("Library/Application Support"))
    } else if cfg!(windows) {
        std::env::var_os("APPDATA").map(PathBuf::from)
    } else {
        std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")))
    }?;
    let dir = base.join("Mark Text");
    dir.is_dir().then_some(dir)
}

/// Совпадения `preference.json` с нашей схемой: ключ → допустимое значение.
pub fn preferences_patch(dir: &Path) -> (Map<String, Value>, usize) {
    let mut accepted = Map::new();
    let mut skipped = 0usize;
    let Ok(text) = fs::read_to_string(dir.join("preference.json")) else {
        return (accepted, 0);
    };
    let Ok(Value::Object(object)) = serde_json::from_str::<Value>(&text) else {
        return (accepted, 0);
    };
    for (key, value) in object {
        let Some(def) = find(&key) else {
            continue;
        };
        // Служебные ключи окна Mark Text не переносим: это состояние, а не настройка.
        if def.group == "app" {
            continue;
        }
        if def.accepts(&value) {
            accepted.insert(key, value);
        } else {
            skipped += 1;
        }
    }
    (accepted, skipped)
}

/// `keybindings.json` Mark Text: допустимые сочетания в нашем формате.
pub fn read_keybindings(dir: &Path) -> Keymap {
    fs::read_to_string(dir.join("keybindings.json"))
        .map(|text| Keymap::parse(&text))
        .unwrap_or_default()
}

/// Восстановленные документы Mark Text: `recovery/**/*.json` с текстом.
/// Формат upstream не документирован, поэтому текст и путь ищутся по
/// известным ключам, а непонятный файл просто пропускается.
pub fn recovered_tabs(dir: &Path) -> Vec<Value> {
    let recovery = dir.join("recovery");
    let mut files = Vec::new();
    collect_json(&recovery, 0, &mut files);
    files.sort();
    let mut tabs = Vec::new();
    for file in files {
        let Ok(text) = fs::read_to_string(&file) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        let Some(content) = extract_text(&value) else {
            continue;
        };
        if content.is_empty() {
            continue;
        }
        let path = extract_path(&value).filter(|path| Path::new(path).is_file());
        let name = path
            .as_deref()
            .and_then(|path| Path::new(path).file_name())
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| {
                file.file_stem()
                    .map(|stem| stem.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "Без имени".to_owned())
            });
        tabs.push(json!({
            "text": content,
            "path": path,
            "name": name,
            "dirty": true,
        }));
    }
    tabs
}

fn collect_json(dir: &Path, depth: u8, out: &mut Vec<PathBuf>) {
    if depth > 2 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_json(&path, depth + 1, out);
        } else if path.extension().is_some_and(|ext| ext == "json") {
            out.push(path);
        }
    }
}

fn extract_text(value: &Value) -> Option<String> {
    let object = value.as_object()?;
    for key in ["text", "content", "markdown"] {
        if let Some(text) = object.get(key).and_then(Value::as_str) {
            return Some(text.to_owned());
        }
    }
    for key in ["doc", "buffer", "editor", "data", "content"] {
        if let Some(nested) = object.get(key) {
            if let Some(text) = extract_text(nested) {
                return Some(text);
            }
        }
    }
    None
}

fn extract_path(value: &Value) -> Option<String> {
    let object = value.as_object()?;
    for key in ["path", "filePath", "file_path", "filename", "url"] {
        if let Some(path) = object.get(key).and_then(Value::as_str) {
            return Some(path.to_owned());
        }
    }
    for nested in ["doc", "buffer", "editor", "data"] {
        if let Some(nested) = object.get(nested) {
            if let Some(path) = extract_path(nested) {
                return Some(path);
            }
        }
    }
    None
}

/// Переносит всё, что найдено в `dir`, в наши настройки, клавиши и сессию.
/// Возвращает итог; уже существующие настройки дополняются, а не заменяются.
pub fn import_from(
    dir: &Path,
    settings: &mut Settings,
    keymap_path: &Path,
    session_path: &Path,
) -> Report {
    let mut report = Report {
        source: dir.display().to_string(),
        ..Report::default()
    };
    let (patch, skipped) = preferences_patch(dir);
    report.preferences = patch.len();
    report.preferences_skipped = skipped;
    for (key, value) in patch {
        let _ = settings.set(&key, value);
    }

    let keymap = read_keybindings(dir);
    report.keybindings = keymap.len();
    report.keybinding_issues = keymap.issues().len();
    if !keymap.is_empty() {
        if let Some(parent) = keymap_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        // Храним исходные имена команд: при загрузке файл проверится снова.
        let body = keymap.to_value()["bindings"].to_string();
        let _ = crate::files::write_atomic(keymap_path, &body);
    }

    // Свою восстановленную сессию не затираем: в ней может быть свежий текст.
    let has_session = fs::read_to_string(session_path)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|value| {
            value
                .get("windows")
                .and_then(Value::as_array)
                .map(|w| !w.is_empty())
        })
        .unwrap_or(false);
    let tabs = recovered_tabs(dir);
    report.recovered = tabs.len();
    if !tabs.is_empty() && !has_session {
        let snapshot = json!({ "windows": [{ "tabs": tabs, "active": 0 }] });
        if let Some(parent) = session_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = crate::files::write_atomic(session_path, &snapshot.to_string());
    }
    report
}

/// Импорт из каталога Mark Text по умолчанию; `None` — каталога нет.
pub fn import(settings: &mut Settings) -> Option<Report> {
    let dir = mark_text_dir()?;
    let keymap_path = crate::keybindings::path()?;
    let session_path = crate::session::path()?;
    Some(import_from(&dir, settings, &keymap_path, &session_path))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mtx-import-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("временный каталог");
        dir
    }

    #[test]
    fn copies_only_known_and_valid_preferences() {
        let dir = temp_dir("prefs");
        fs::write(
            dir.join("preference.json"),
            r#"{"autoSave":true,"zoom":150,"theme":"dracula","zoomBad":1,"fontSize":"огромный","language":"en","startUpAction":"lastState","project":"/tmp/старое"}"#,
        )
        .expect("файл");
        let (patch, skipped) = preferences_patch(&dir);
        assert_eq!(patch.get("autoSave"), Some(&json!(true)));
        assert_eq!(patch.get("zoom"), Some(&json!(150)));
        assert_eq!(patch.get("theme"), Some(&json!("dracula")));
        assert_eq!(patch.get("language"), Some(&json!("en")));
        assert!(!patch.contains_key("fontSize"), "неверный тип отклонён");
        assert!(
            !patch.contains_key("project"),
            "состояние окна не переносим"
        );
        assert_eq!(skipped, 1);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn broken_preference_file_is_empty_patch() {
        let dir = temp_dir("broken");
        fs::write(dir.join("preference.json"), "{").expect("файл");
        assert!(preferences_patch(&dir).0.is_empty());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn imports_keybindings_and_recovery() {
        let dir = temp_dir("full");
        fs::create_dir_all(dir.join("recovery/win1")).expect("recovery");
        fs::write(
            dir.join("preference.json"),
            r#"{"autoSave":true,"zoom":120}"#,
        )
        .expect("preferences");
        fs::write(
            dir.join("keybindings.json"),
            r#"{"file.save":"CmdOrCtrl+Shift+S","нет.такой":"Ctrl+Q"}"#,
        )
        .expect("keybindings");
        fs::write(
            dir.join("recovery/win1/doc.json"),
            r#"{"doc":{"text":"черновик","path":"/нет/файла.md"}}"#,
        )
        .expect("recovery");

        let out = temp_dir("out");
        let keymap_path = out.join("keybindings.json");
        let session_path = out.join("session.json");
        let mut settings = Settings::default();
        settings.set("autoSave", json!(false)).expect("значение");
        let report = import_from(&dir, &mut settings, &keymap_path, &session_path);

        assert_eq!(report.preferences, 2);
        assert!(settings.get_bool("autoSave"));
        assert_eq!(settings.get("zoom"), json!(120));
        assert_eq!(report.keybindings, 1);
        assert_eq!(report.keybinding_issues, 1);
        let saved = fs::read_to_string(&keymap_path).expect("сохранено");
        assert!(saved.contains("Ctrl+Shift+S"));
        assert_eq!(report.recovered, 1);
        let session = fs::read_to_string(&session_path).expect("сессия");
        assert!(session.contains("черновик"));
        let _ = fs::remove_dir_all(dir);
        let _ = fs::remove_dir_all(out);
    }

    #[test]
    fn existing_session_is_not_overwritten() {
        let dir = temp_dir("keep-src");
        fs::create_dir_all(dir.join("recovery")).expect("recovery");
        fs::write(dir.join("recovery/a.json"), r#"{"text":"чужой"}"#).expect("recovery");
        let out = temp_dir("keep-out");
        let session_path = out.join("session.json");
        fs::write(&session_path, r#"{"windows":[{"tabs":[{"text":"свой"}]}]}"#)
            .expect("своя сессия");
        let mut settings = Settings::default();
        import_from(&dir, &mut settings, &out.join("k.json"), &session_path);
        let text = fs::read_to_string(&session_path).expect("сессия");
        assert!(text.contains("свой"));
        assert!(!text.contains("чужой"));
        let _ = fs::remove_dir_all(dir);
        let _ = fs::remove_dir_all(out);
    }
}
