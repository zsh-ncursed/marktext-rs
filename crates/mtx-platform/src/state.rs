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
    /// Порядок сортировки дерева (§4.6): `title` | `modified` | `created`.
    pub file_sort_by: Option<String>,
    /// Направление сортировки дерева: `asc` | `desc`.
    pub file_sort_order: Option<String>,
    /// Glob-шаблоны исключений дерева (`treePathExcludePatterns`).
    pub tree_exclusions: Option<Vec<String>>,
    /// Показывать открытые файлы в дереве (`openedFilesInSidebar`).
    pub opened_files_in_sidebar: Option<bool>,
    /// Раскрывать дерево до активного файла (`autoRevealInSidebar`).
    pub auto_reveal_in_sidebar: Option<bool>,
    /// Сторона панели оглавления: `left` | `right` (`tocPosition`).
    pub toc_position: Option<String>,
    /// Переносить длинные строки оглавления (`wordWrapInToc`).
    pub word_wrap_in_toc: Option<bool>,
    /// Показывать скрытые файлы в дереве.
    pub tree_show_hidden: Option<bool>,
    /// Язык интерфейса (§4.11): `ru` | `en`.
    pub language: Option<String>,
    /// Пользовательский CSS (§4.10): безопасная область без `@import`/внешних `url()`.
    pub custom_css: Option<String>,
    /// Масштаб интерфейса (§4.10): проценты, 50–200 (0.5×–2.0×).
    pub zoom: Option<u8>,
    /// Скрывать полосы прокрутки (§4.10).
    pub hide_scrollbar: Option<bool>,
    /// Стиль заголовка окна (§4.10): `custom` | `native`.
    pub title_bar_style: Option<String>,
}

impl Prefs {
    /// Разбирает сохранённый файл, отбрасывая неизвестные темы и мусор.
    pub fn parse(text: &str) -> Self {
        let Ok(value) = serde_json::from_str::<Value>(text) else {
            return Self::default();
        };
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
        let file_sort_by = value
            .get("fileSortBy")
            .and_then(Value::as_str)
            .filter(|sort| matches!(*sort, "title" | "modified" | "created"))
            .map(str::to_owned);
        let file_sort_order = value
            .get("fileSortOrder")
            .and_then(Value::as_str)
            .filter(|order| matches!(*order, "asc" | "desc"))
            .map(str::to_owned);
        let tree_exclusions = value
            .get("treePathExcludePatterns")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .filter(|pattern| !pattern.is_empty())
                    .map(str::to_owned)
                    .collect::<Vec<String>>()
            });
        let opened_files_in_sidebar = value.get("openedFilesInSidebar").and_then(Value::as_bool);
        let auto_reveal_in_sidebar = value.get("autoRevealInSidebar").and_then(Value::as_bool);
        let toc_position = value
            .get("tocPosition")
            .and_then(Value::as_str)
            .filter(|side| matches!(*side, "left" | "right"))
            .map(str::to_owned);
        let word_wrap_in_toc = value.get("wordWrapInToc").and_then(Value::as_bool);
        let tree_show_hidden = value.get("treeShowHidden").and_then(Value::as_bool);
        let language = value
            .get("language")
            .and_then(Value::as_str)
            .filter(|lang| matches!(*lang, "ru" | "en"))
            .map(str::to_owned);
        // §4.10: отдельные поля под выбранную тему, свой CSS, масштаб и рамку.
        let theme = value
            .get("theme")
            .and_then(Value::as_str)
            .filter(|theme| {
                matches!(*theme, "light" | "dark" | "system") || crate::themes::has(theme)
            })
            .map(str::to_owned);
        let custom_css = value
            .get("customCss")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .filter(|css| !css.trim().is_empty());
        let zoom = value
            .get("zoom")
            .and_then(Value::as_u64)
            .and_then(|zoom| u8::try_from(zoom).ok())
            .filter(|zoom| (50..=200).contains(zoom));
        let hide_scrollbar = value.get("hideScrollbar").and_then(Value::as_bool);
        let title_bar_style = value
            .get("titleBarStyle")
            .and_then(Value::as_str)
            .filter(|style| matches!(*style, "custom" | "native"))
            .map(str::to_owned);
        Self {
            theme,
            tabs,
            outline,
            project,
            sidebar,
            default_open_mode,
            auto_save,
            auto_save_delay,
            file_sort_by,
            file_sort_order,
            tree_exclusions,
            opened_files_in_sidebar,
            auto_reveal_in_sidebar,
            toc_position,
            word_wrap_in_toc,
            tree_show_hidden,
            language,
            custom_css,
            zoom,
            hide_scrollbar,
            title_bar_style,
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
            "fileSortBy": self.file_sort_by,
            "fileSortOrder": self.file_sort_order,
            "treePathExcludePatterns": self.tree_exclusions,
            "openedFilesInSidebar": self.opened_files_in_sidebar,
            "autoRevealInSidebar": self.auto_reveal_in_sidebar,
            "tocPosition": self.toc_position,
            "wordWrapInToc": self.word_wrap_in_toc,
            "treeShowHidden": self.tree_show_hidden,
            "language": self.language,
            "customCss": self.custom_css,
            "zoom": self.zoom,
            "hideScrollbar": self.hide_scrollbar,
            "titleBarStyle": self.title_bar_style,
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
            file_sort_by: Some("modified".into()),
            file_sort_order: Some("desc".into()),
            tree_exclusions: Some(vec!["*.log".into(), "dist".into()]),
            opened_files_in_sidebar: Some(true),
            auto_reveal_in_sidebar: Some(false),
            toc_position: Some("right".into()),
            word_wrap_in_toc: Some(true),
            tree_show_hidden: Some(true),
            language: Some("en".into()),
            custom_css: Some("/* нет */".into()),
            zoom: Some(120),
            hide_scrollbar: Some(true),
            title_bar_style: Some("native".into()),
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
    fn tree_prefs_accept_only_known_values() {
        let prefs = Prefs::parse(
            r#"{"fileSortBy":"size","fileSortOrder":"up","tocPosition":"top",
                "treePathExcludePatterns":["*.log","",42,"dist"],
                "openedFilesInSidebar":true,"autoRevealInSidebar":"да",
                "wordWrapInToc":false,"treeShowHidden":true}"#,
        );
        assert_eq!(prefs.file_sort_by, None);
        assert_eq!(prefs.file_sort_order, None);
        assert_eq!(prefs.toc_position, None);
        assert_eq!(
            prefs.tree_exclusions,
            Some(vec!["*.log".to_string(), "dist".to_string()])
        );
        assert_eq!(prefs.opened_files_in_sidebar, Some(true));
        assert_eq!(prefs.auto_reveal_in_sidebar, None);
        assert_eq!(prefs.word_wrap_in_toc, Some(false));
        assert_eq!(prefs.tree_show_hidden, Some(true));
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

    #[test]
    fn accepts_catalog_theme_and_rejects_bad_appearance() {
        let prefs = Prefs::parse(
            r#"{"theme":"dracula","customCss":"  ","zoom":120,"hideScrollbar":true,"titleBarStyle":"native"}"#,
        );
        assert_eq!(prefs.theme, Some("dracula".into()));
        assert_eq!(prefs.custom_css, None, "пустой CSS не хранится");
        assert_eq!(prefs.zoom, Some(120));
        assert_eq!(prefs.hide_scrollbar, Some(true));
        assert_eq!(prefs.title_bar_style, Some("native".into()));
        assert_eq!(
            Prefs::parse(r#"{"zoom":0.1,"titleBarStyle":"weird"}"#).zoom,
            None
        );
        assert_eq!(
            Prefs::parse(r#"{"titleBarStyle":"weird"}"#).title_bar_style,
            None
        );
    }
}
