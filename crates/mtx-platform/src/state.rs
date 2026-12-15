//! Пользовательские предпочтения интерфейса между запусками.

use std::fs;
use std::path::PathBuf;

use serde_json::{json, Value};

/// Настройки, которые интерфейс меняет через меню. `None` — значение по умолчанию.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Prefs {
    pub theme: Option<String>,
    pub tabs: Option<bool>,
    pub outline: Option<bool>,
    /// Корень открытого проекта: дерево восстанавливается при следующем запуске.
    pub project: Option<String>,
    /// Видимость боковой панели.
    pub sidebar: Option<bool>,
    /// Режим открытия документа: `edit` (по умолчанию) или `read`.
    pub default_open_mode: Option<String>,
    /// Автосохранение (FR-FILE-2): по умолчанию выключено.
    pub auto_save: Option<bool>,
    /// Задержка автосохранения в миллисекундах (по умолчанию 5000).
    pub auto_save_delay: Option<u32>,
}

impl Prefs {
    /// Разбирает сохранённый файл, отбрасывая неизвестные темы и мусор.
    pub fn parse(text: &str) -> Self {
        let Ok(value) = serde_json::from_str::<Value>(text) else {
            return Self::default();
        };
        let theme = value
            .get("theme")
            .and_then(Value::as_str)
            .filter(|theme| matches!(*theme, "light" | "dark" | "system"))
            .map(str::to_owned);
        let tabs = value.get("tabs").and_then(Value::as_bool);
        let outline = value.get("outline").and_then(Value::as_bool);
        let project = value
            .get("project")
            .and_then(Value::as_str)
            .filter(|path| !path.is_empty())
            .map(str::to_owned);
        let sidebar = value.get("sidebar").and_then(Value::as_bool);
        let default_open_mode = value
            .get("defaultOpenMode")
            .and_then(Value::as_str)
            .filter(|mode| matches!(*mode, "edit" | "read"))
            .map(str::to_owned);
        let auto_save = value.get("autoSave").and_then(Value::as_bool);
        let auto_save_delay = value
            .get("autoSaveDelay")
            .and_then(Value::as_u64)
            .filter(|delay| (500..=600_000).contains(delay))
            .map(|delay| delay as u32);
        Self {
            theme,
            tabs,
            outline,
            project,
            sidebar,
            default_open_mode,
            auto_save,
            auto_save_delay,
        }
    }

    pub fn to_json(&self) -> String {
        json!({
            "theme": self.theme,
            "tabs": self.tabs,
            "outline": self.outline,
            "project": self.project,
            "sidebar": self.sidebar,
            "defaultOpenMode": self.default_open_mode,
            "autoSave": self.auto_save,
            "autoSaveDelay": self.auto_save_delay,
        })
        .to_string()
    }
}

/// `$XDG_CONFIG_HOME/marktext-rs/ui.json` рядом с геометрией окна.
fn path() -> Option<PathBuf> {
    super::geometry::path().map(|path| path.with_file_name("ui.json"))
}

pub fn load() -> Prefs {
    path()
        .and_then(|path| fs::read_to_string(path).ok())
        .map(|text| Prefs::parse(&text))
        .unwrap_or_default()
}

pub fn save(prefs: &Prefs) {
    let Some(path) = path() else { return };
    if let Some(parent) = path.parent() {
        if fs::create_dir_all(parent).is_err() {
            return;
        }
    }
    let _ = fs::write(path, prefs.to_json());
}

#[cfg(test)]
mod tests {
    use super::Prefs;

    #[test]
    fn round_trips_known_values() {
        let prefs = Prefs {
            theme: Some("dark".into()),
            tabs: Some(false),
            outline: Some(true),
            project: Some("/tmp/project".into()),
            sidebar: Some(true),
            default_open_mode: Some("read".into()),
            auto_save: Some(true),
            auto_save_delay: Some(5000),
        };
        assert_eq!(Prefs::parse(&prefs.to_json()), prefs);
    }

    #[test]
    fn default_open_mode_accepts_only_edit_and_read() {
        assert_eq!(
            Prefs::parse(r#"{"defaultOpenMode":"read"}"#).default_open_mode,
            Some("read".into())
        );
        assert_eq!(
            Prefs::parse(r#"{"defaultOpenMode":"edit"}"#).default_open_mode,
            Some("edit".into())
        );
        assert_eq!(
            Prefs::parse(r#"{"defaultOpenMode":"preview"}"#).default_open_mode,
            None
        );
        assert_eq!(
            Prefs::parse(r#"{"defaultOpenMode":true}"#).default_open_mode,
            None
        );
    }

    #[test]
    fn ignores_unknown_theme_and_broken_json() {
        assert_eq!(Prefs::parse(r#"{"theme":"neon"}"#), Prefs::default());
        assert_eq!(Prefs::parse("{"), Prefs::default());
        assert_eq!(Prefs::parse(r#"{"tabs":true}"#).tabs, Some(true));
        assert_eq!(Prefs::parse(r#"{"outline":false}"#).outline, Some(false));
        // Пустой корень проекта — это «проект не открыт», а не пустая строка.
        assert_eq!(Prefs::parse(r#"{"project":""}"#).project, None);
        assert_eq!(
            Prefs::parse(r#"{"project":"/tmp/p","sidebar":false}"#).project,
            Some("/tmp/p".into())
        );
    }
}
