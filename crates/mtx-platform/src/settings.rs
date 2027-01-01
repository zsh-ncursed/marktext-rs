//! Настройки приложения (§4.9): полная схема из 90 ключей Mark Text, валидация
//! по типам/диапазонам/enum, атомарная запись и безопасный разбор повреждённого
//! файла (мусор отбрасывается, значения по умолчанию остаются).
//!
//! Файл — `<config>/marktext-rs/preferences.json`, имена ключей совпадают
//! с Mark Text: миграция — это копия значений, а не переименование.
//! Хранятся только отличия от значений по умолчанию; снимок для интерфейса
//! всегда содержит все ключи.
//!
//! Помимо 90 ключей схемы есть служебные ключи окна (`APP_KEYS`): они тоже
//! живут в этом файле, но раздел настроек их не показывает.

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

use serde_json::{json, Map, Value};

use crate::encoding::TextEncoding;

/// Разделы окна настроек (§7.6) в порядке показа.
pub const CATEGORIES: &[&str] = &[
    "general",
    "editor",
    "markdown",
    "theme",
    "image",
    "spellchecker",
    "keybindings",
    "sidebar",
];

/// Тип значения: по нему валидируется запрос и строится поле в окне настроек.
#[derive(Debug, Clone, Copy)]
pub enum Kind {
    Bool,
    Int(i64, i64),
    Float(f64, f64),
    Text,
    Choice(&'static [&'static str]),
    /// Список строк: glob-шаблоны и исключения.
    List,
    /// Идентификатор темы: `system`/`light`/`dark` или тема из каталога.
    Theme,
    /// CSS без ограничений на длину; безопасность проверяет интерфейс.
    Css,
    /// Имя кодировки из `encoding_rs` (FR-FILE-4).
    Encoding,
    /// Ширина колонки: пусто, `800px`, `50em`, `100%`.
    Length,
}

/// Значение по умолчанию: константы `serde_json::Value` в `const` нельзя.
#[derive(Debug, Clone, Copy)]
pub enum Default {
    Bool(bool),
    Int(i64),
    Float(f64),
    Text(&'static str),
    List(&'static [&'static str]),
}

pub struct KeyDef {
    pub key: &'static str,
    pub group: &'static str,
    pub kind: Kind,
    pub default: Default,
}

const BOOL: Kind = Kind::Bool;

const fn key(key: &'static str, group: &'static str, kind: Kind, default: Default) -> KeyDef {
    KeyDef {
        key,
        group,
        kind,
        default,
    }
}

/// Полная схема: 90 ключей §4.9 (приложение A). Порядок — порядок раздела.
pub const SCHEMA: &[KeyDef] = &[
    // ---- general ----
    key(
        "startUpAction",
        "general",
        Kind::Choice(&["lastState", "folder", "blank"]),
        Default::Text("lastState"),
    ),
    key(
        "defaultDirectoryToOpen",
        "general",
        Kind::Text,
        Default::Text(""),
    ),
    key("restoreLayoutState", "general", BOOL, Default::Bool(true)),
    key("restoreEditors", "general", BOOL, Default::Bool(true)),
    key("restoreViewState", "general", BOOL, Default::Bool(true)),
    key("autoSave", "general", BOOL, Default::Bool(false)),
    key(
        "autoSaveDelay",
        "general",
        Kind::Int(500, 600_000),
        Default::Int(5000),
    ),
    key(
        "titleBarStyle",
        "general",
        Kind::Choice(&["custom", "native"]),
        Default::Text("custom"),
    ),
    key(
        "openFilesInNewWindow",
        "general",
        BOOL,
        Default::Bool(false),
    ),
    key(
        "openFolderInNewWindow",
        "general",
        BOOL,
        Default::Bool(false),
    ),
    key("zoom", "general", Kind::Int(50, 200), Default::Int(100)),
    key("hideScrollbar", "general", BOOL, Default::Bool(false)),
    key("smoothScrolling", "general", BOOL, Default::Bool(true)),
    key(
        "defaultOpenMode",
        "general",
        Kind::Choice(&["edit", "read"]),
        Default::Text("edit"),
    ),
    key(
        "language",
        "general",
        Kind::Choice(&[
            "ru",
            "en",
            "de",
            "es",
            "fr",
            "it",
            "ja",
            "ko",
            "nl",
            "pl",
            "pt",
            "tr",
            "zh-CN",
            "zh-TW",
        ]),
        Default::Text("ru"),
    ),
    key(
        "openFilesInPreviewMode",
        "general",
        BOOL,
        Default::Bool(false),
    ),
    key("showPandocConvert", "general", BOOL, Default::Bool(true)),
    key("watcherUsePolling", "general", BOOL, Default::Bool(false)),
    // ---- editor ----
    // Пустое имя — системный набор шрифтов из оформления редактора.
    key("editorFontFamily", "editor", Kind::Text, Default::Text("")),
    key("fontSize", "editor", Kind::Int(12, 48), Default::Int(16)),
    key(
        "lineHeight",
        "editor",
        Kind::Float(1.0, 3.0),
        Default::Float(1.6),
    ),
    key("wrapCodeBlocks", "editor", BOOL, Default::Bool(false)),
    key(
        "editorLineWidth",
        "editor",
        Kind::Length,
        Default::Text("800px"),
    ),
    key(
        "codeFontSize",
        "editor",
        Kind::Int(10, 40),
        Default::Int(14),
    ),
    key("codeFontFamily", "editor", Kind::Text, Default::Text("")),
    key("codeBlockLineNumbers", "editor", BOOL, Default::Bool(false)),
    key(
        "sourceCodeLineNumbers",
        "editor",
        BOOL,
        Default::Bool(false),
    ),
    key(
        "trimUnnecessaryCodeBlockEmptyLines",
        "editor",
        BOOL,
        Default::Bool(true),
    ),
    key("autoPairBracket", "editor", BOOL, Default::Bool(true)),
    key(
        "autoPairMarkdownSyntax",
        "editor",
        BOOL,
        Default::Bool(true),
    ),
    key("autoPairQuote", "editor", BOOL, Default::Bool(true)),
    key(
        "endOfLine",
        "editor",
        Kind::Choice(&["default", "lf", "crlf", "cr"]),
        Default::Text("default"),
    ),
    key(
        "defaultEncoding",
        "editor",
        Kind::Encoding,
        Default::Text("utf-8"),
    ),
    key("autoGuessEncoding", "editor", BOOL, Default::Bool(true)),
    key(
        "trimTrailingNewline",
        "editor",
        Kind::Int(0, 3),
        Default::Int(1),
    ),
    key(
        "textDirection",
        "editor",
        Kind::Choice(&["ltr", "rtl"]),
        Default::Text("ltr"),
    ),
    key("hideQuickInsertHint", "editor", BOOL, Default::Bool(false)),
    key("hideLinkPopup", "editor", BOOL, Default::Bool(false)),
    key(
        "autoNormalizeLineEndings",
        "editor",
        BOOL,
        Default::Bool(true),
    ),
    key("preferLooseListItem", "editor", BOOL, Default::Bool(true)),
    key(
        "bulletListMarker",
        "editor",
        Kind::Choice(&["-", "*", "+"]),
        Default::Text("-"),
    ),
    key(
        "orderListDelimiter",
        "editor",
        Kind::Choice(&[".", ")"]),
        Default::Text("."),
    ),
    key(
        "preferHeadingStyle",
        "editor",
        Kind::Choice(&["atx", "setext"]),
        Default::Text("atx"),
    ),
    key("tabSize", "editor", Kind::Int(1, 10), Default::Int(4)),
    key("listIndentation", "editor", Kind::Text, Default::Text("1")),
    key(
        "sourceCodeModeEnabled",
        "editor",
        BOOL,
        Default::Bool(false),
    ),
    // ---- markdown ----
    key(
        "frontmatterType",
        "markdown",
        Kind::Choice(&["-", "+", ";", "{"]),
        Default::Text("-"),
    ),
    key("cjkEmphasis", "markdown", BOOL, Default::Bool(true)),
    key("superSubScript", "markdown", BOOL, Default::Bool(true)),
    key("footnote", "markdown", BOOL, Default::Bool(true)),
    key("texMathDollars", "markdown", BOOL, Default::Bool(true)),
    key("texMathGFM", "markdown", BOOL, Default::Bool(true)),
    key(
        "texMathSingleBackslash",
        "markdown",
        BOOL,
        Default::Bool(false),
    ),
    key(
        "texMathDoubleBackslash",
        "markdown",
        BOOL,
        Default::Bool(false),
    ),
    key("fancyLists", "markdown", BOOL, Default::Bool(false)),
    key("highlightSyntax", "markdown", BOOL, Default::Bool(true)),
    key("inlineDiff", "markdown", BOOL, Default::Bool(true)),
    key("githubAlerts", "markdown", BOOL, Default::Bool(true)),
    key("multilineBlockquote", "markdown", BOOL, Default::Bool(true)),
    key("isHtmlEnabled", "markdown", BOOL, Default::Bool(true)),
    key("softNewlineAsSpace", "markdown", BOOL, Default::Bool(false)),
    key(
        "sequenceTheme",
        "markdown",
        Kind::Choice(&["hand", "simple"]),
        Default::Text("hand"),
    ),
    key(
        "mermaidLightTheme",
        "markdown",
        Kind::Text,
        Default::Text("default"),
    ),
    key(
        "mermaidDarkTheme",
        "markdown",
        Kind::Text,
        Default::Text("dark"),
    ),
    key("plantumlServer", "markdown", Kind::Text, Default::Text("")),
    key("autoCheck", "markdown", BOOL, Default::Bool(false)),
    // ---- theme ----
    key("theme", "theme", Kind::Theme, Default::Text("system")),
    key("followSystemTheme", "theme", BOOL, Default::Bool(true)),
    key(
        "lightModeTheme",
        "theme",
        Kind::Theme,
        Default::Text("light"),
    ),
    key("darkModeTheme", "theme", Kind::Theme, Default::Text("dark")),
    key("customCss", "theme", Kind::Css, Default::Text("")),
    // ---- image ----
    key(
        "imageInsertAction",
        "image",
        Kind::Choice(&["path", "folder", "upload"]),
        Default::Text("path"),
    ),
    key(
        "imagePreferRelativeDirectory",
        "image",
        BOOL,
        Default::Bool(false),
    ),
    key(
        "imageRelativeDirectoryBase",
        "image",
        Kind::Choice(&["file", "project"]),
        Default::Text("file"),
    ),
    key(
        "imageRelativeDirectoryName",
        "image",
        Kind::Text,
        Default::Text("assets"),
    ),
    // ---- spellchecker ----
    key(
        "spellcheckerEnabled",
        "spellchecker",
        BOOL,
        Default::Bool(true),
    ),
    key(
        "spellcheckerNoUnderline",
        "spellchecker",
        BOOL,
        Default::Bool(false),
    ),
    key(
        "spellcheckerLanguage",
        "spellchecker",
        Kind::Choice(&[
            "en", "ru", "de", "es", "fr", "it", "ja", "ko", "nl", "pl", "pt", "tr", "zh-CN",
            "zh-TW",
        ]),
        Default::Text("en"),
    ),
    // ---- sidebar ----
    key("wordWrapInToc", "sidebar", BOOL, Default::Bool(true)),
    key(
        "tocPosition",
        "sidebar",
        Kind::Choice(&["left", "right"]),
        Default::Text("left"),
    ),
    key(
        "treePathExcludePatterns",
        "sidebar",
        Kind::List,
        Default::List(&[]),
    ),
    key(
        "fileSortBy",
        "sidebar",
        Kind::Choice(&["title", "modified", "created"]),
        Default::Text("title"),
    ),
    key(
        "fileSortOrder",
        "sidebar",
        Kind::Choice(&["asc", "desc"]),
        Default::Text("asc"),
    ),
    key("openedFilesInSidebar", "sidebar", BOOL, Default::Bool(true)),
    key("autoRevealInSidebar", "sidebar", BOOL, Default::Bool(true)),
    key(
        "searchExclusions",
        "sidebar",
        Kind::List,
        Default::List(&[]),
    ),
    key(
        "searchMaxFileSize",
        "sidebar",
        Kind::Int(0, 1_073_741_824),
        Default::Int(4_194_304),
    ),
    key("searchIncludeHidden", "sidebar", BOOL, Default::Bool(false)),
    key("searchNoIgnore", "sidebar", BOOL, Default::Bool(false)),
    key(
        "searchFollowSymlinks",
        "sidebar",
        BOOL,
        Default::Bool(false),
    ),
];

/// Служебные ключи окна: раздел настроек их не показывает, но хранит тот же файл.
pub const APP_KEYS: &[KeyDef] = &[
    key("project", "app", Kind::Text, Default::Text("")),
    key("sidebar", "app", BOOL, Default::Bool(false)),
    key("tabs", "app", BOOL, Default::Bool(true)),
    key("outline", "app", BOOL, Default::Bool(false)),
    key("treeShowHidden", "app", BOOL, Default::Bool(false)),
    key("treeShowExclusions", "app", BOOL, Default::Bool(false)),
];

/// Ключ по имени: сначала схема, потом служебные.
pub fn find(key: &str) -> Option<&'static KeyDef> {
    SCHEMA
        .iter()
        .chain(APP_KEYS.iter())
        .find(|def| def.key == key)
}

impl KeyDef {
    pub fn default_value(&self) -> Value {
        match self.default {
            Default::Bool(value) => Value::Bool(value),
            Default::Int(value) => json!(value),
            Default::Float(value) => json!(value),
            Default::Text(value) => Value::String(value.to_owned()),
            Default::List(items) => json!(items),
        }
    }

    /// Тип значения: неверный тип, выход за диапазон и чужой enum отклоняются.
    pub fn accepts(&self, value: &Value) -> bool {
        match self.kind {
            Kind::Bool => value.is_boolean(),
            Kind::Int(min, max) => value
                .as_i64()
                .is_some_and(|number| (min..=max).contains(&number)),
            Kind::Float(min, max) => value
                .as_f64()
                .is_some_and(|number| (min..=max).contains(&number)),
            Kind::Text | Kind::Css => value.is_string(),
            Kind::Choice(options) => value.as_str().is_some_and(|text| options.contains(&text)),
            Kind::List => value
                .as_array()
                .is_some_and(|items| items.iter().all(|item| item.is_string())),
            Kind::Theme => value.as_str().is_some_and(valid_theme),
            Kind::Encoding => value
                .as_str()
                .is_some_and(|name| TextEncoding::from_name(name).is_some()),
            Kind::Length => value.as_str().is_some_and(valid_length),
        }
    }

    /// Описание поля для окна настроек (§7.6).
    pub fn spec_json(&self) -> Value {
        let mut spec = Map::new();
        spec.insert("key".into(), json!(self.key));
        spec.insert("group".into(), json!(self.group));
        spec.insert("default".into(), self.default_value());
        let (kind, extra) = match self.kind {
            Kind::Bool => ("bool", None),
            Kind::Int(min, max) => ("int", Some(json!({ "min": min, "max": max }))),
            Kind::Float(min, max) => ("float", Some(json!({ "min": min, "max": max }))),
            Kind::Text => ("text", None),
            Kind::Choice(options) => ("choice", Some(json!(options))),
            Kind::List => ("list", None),
            Kind::Theme => ("theme", None),
            Kind::Css => ("css", None),
            Kind::Encoding => ("encoding", None),
            Kind::Length => ("length", None),
        };
        spec.insert("kind".into(), json!(kind));
        if let Some(extra) = extra {
            spec.insert("options".into(), extra);
        }
        Value::Object(spec)
    }
}

fn valid_theme(name: &str) -> bool {
    matches!(name, "system" | "light" | "dark") || crate::themes::has(name)
}

/// `800px`, `50em`, `60rem`, `100%` или пустая строка («как по умолчанию»).
fn valid_length(text: &str) -> bool {
    let text = text.trim();
    if text.is_empty() {
        return true;
    }
    let number = text.trim_end_matches(|c: char| c.is_ascii_alphabetic() || c == '%');
    let unit = &text[number.len()..];
    !number.is_empty()
        && number.parse::<f64>().is_ok()
        && matches!(unit, "" | "px" | "em" | "rem" | "%")
}

/// Отличия от значений по умолчанию: файл остаётся коротким и читаемым.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Settings {
    values: BTreeMap<String, Value>,
}

impl Settings {
    /// Разбирает файл: неизвестные ключи и значения неверного типа отбрасываются.
    pub fn parse(text: &str) -> Self {
        let Ok(Value::Object(object)) = serde_json::from_str::<Value>(text) else {
            return Self::default();
        };
        let mut settings = Self::default();
        for (key, value) in object {
            settings.set_if_valid(&key, value);
        }
        settings
    }

    /// Значение ключа: сохранённое или по умолчанию.
    pub fn get(&self, key: &str) -> Value {
        if let Some(value) = self.values.get(key) {
            return value.clone();
        }
        find(key)
            .map(|def| def.default_value())
            .unwrap_or(Value::Null)
    }

    pub fn get_bool(&self, key: &str) -> bool {
        self.get(key).as_bool().unwrap_or(false)
    }

    pub fn get_str(&self, key: &str) -> String {
        self.get(key)
            .as_str()
            .map(str::to_owned)
            .unwrap_or_default()
    }

    pub fn get_strings(&self, key: &str) -> Vec<String> {
        self.get(key)
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default()
    }

    /// Ставит значение с проверкой по схеме; ошибка — текст для статуса.
    pub fn set(&mut self, key: &str, value: Value) -> Result<(), String> {
        let Some(def) = find(key) else {
            return Err(format!("неизвестный ключ: {key}"));
        };
        if key == "language"
            && !value.as_str().is_some_and(|code| {
                crate::locales::LANGUAGES
                    .iter()
                    .any(|(name, _)| *name == code)
            })
        {
            return Err("неизвестный язык".to_owned());
        }
        if !def.accepts(&value) {
            return Err(format!("недопустимое значение для {key}"));
        }
        if value == def.default_value() {
            self.values.remove(key);
        } else {
            self.values.insert(key.to_owned(), value);
        }
        Ok(())
    }

    /// То же, но отклонённое значение молча пропускается (загрузка файла).
    pub fn set_if_valid(&mut self, key: &str, value: Value) -> bool {
        self.set(key, value).is_ok()
    }

    /// Применяет патч `{key: value}`; возвращает список отклонённых ключей.
    pub fn patch(&mut self, patch: &Value) -> Vec<String> {
        let mut rejected = Vec::new();
        let Some(object) = patch.as_object() else {
            return vec!["<патч>".to_owned()];
        };
        for (key, value) in object {
            if self.set(key, value.clone()).is_err() {
                rejected.push(key.clone());
            }
        }
        rejected
    }

    /// Сбрасывает все значения к умолчаниям.
    pub fn reset(&mut self) {
        self.values.clear();
    }

    /// Снимок всех ключей для интерфейса: схема и служебные ключи.
    pub fn snapshot(&self) -> Value {
        let mut object = Map::new();
        for def in SCHEMA.iter().chain(APP_KEYS.iter()) {
            object.insert(def.key.to_owned(), self.get(def.key));
        }
        Value::Object(object)
    }

    /// Сохраняемый файл: только отличия от умолчаний.
    pub fn to_json(&self) -> String {
        Value::Object(
            self.values
                .iter()
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect(),
        )
        .to_string()
    }

    /// Описание схемы для окна настроек: разделы и поля.
    pub fn schema_json() -> Value {
        let groups: Vec<Value> = CATEGORIES
            .iter()
            .map(|group| {
                let fields: Vec<Value> = SCHEMA
                    .iter()
                    .filter(|def| def.group == *group)
                    .map(KeyDef::spec_json)
                    .collect();
                json!({ "group": group, "fields": fields })
            })
            .collect();
        json!({ "groups": groups, "total": SCHEMA.len() })
    }
}

/// `<config>/marktext-rs/preferences.json` рядом с геометрией окна.
pub fn path() -> Option<PathBuf> {
    crate::geometry::path().map(|path| path.with_file_name("preferences.json"))
}

/// Прежнее имя файла настроек: читается один раз, если нового файла нет.
fn legacy_path() -> Option<PathBuf> {
    crate::geometry::path().map(|path| path.with_file_name("ui.json"))
}

pub fn load() -> Settings {
    if let Some(text) = path().and_then(|path| fs::read_to_string(path).ok()) {
        return Settings::parse(&text);
    }
    // Прежний формат (ui.json) — тот же набор ключей в плоском объекте.
    legacy_path()
        .and_then(|path| fs::read_to_string(path).ok())
        .map(|text| Settings::parse(&text))
        .unwrap_or_default()
}

/// Атомарная запись настроек; ошибка не роняет приложение.
pub fn save(settings: &Settings) {
    let Some(path) = path() else { return };
    if let Some(parent) = path.parent() {
        if fs::create_dir_all(parent).is_err() {
            return;
        }
    }
    if let Err(error) = crate::files::write_atomic(&path, &settings.to_json()) {
        eprintln!("[settings] не сохранено: {}", error.message);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn schema_has_all_ninety_keys() {
        assert_eq!(SCHEMA.len(), 90, "полная схема приложения A");
        let mut names: Vec<&str> = SCHEMA.iter().map(|def| def.key).collect();
        let count = names.len();
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), count, "повторяющийся ключ");
    }

    #[test]
    fn every_category_has_fields() {
        for group in CATEGORIES {
            if *group == "keybindings" {
                // Сочетания живут в keybindings.json, полей в окне нет.
                continue;
            }
            assert!(
                SCHEMA.iter().any(|def| def.group == *group),
                "пустой раздел {group}"
            );
        }
    }

    #[test]
    fn defaults_match_their_kind() {
        for def in SCHEMA {
            assert!(
                def.accepts(&def.default_value()),
                "умолчание не проходит проверку: {}",
                def.key
            );
        }
    }

    #[test]
    fn snapshot_contains_every_key() {
        let settings = Settings::default();
        let snapshot = settings.snapshot();
        let object = snapshot.as_object().expect("объект");
        for def in SCHEMA.iter().chain(APP_KEYS.iter()) {
            assert!(object.contains_key(def.key), "нет ключа {}", def.key);
        }
        assert_eq!(settings, Settings::default(), "умолчания не хранятся");
    }

    #[test]
    fn invalid_values_are_rejected() {
        let mut settings = Settings::default();
        assert!(settings.set("zoom", json!(10)).is_err());
        assert!(settings.set("zoom", json!("много")).is_err());
        assert!(settings.set("theme", json!("neon")).is_err());
        assert!(settings.set("defaultOpenMode", json!("preview")).is_err());
        assert!(settings.set("нетТакого", json!(1)).is_err());
        assert!(settings.set("zoom", json!(150)).is_ok());
        assert_eq!(settings.get("zoom"), 150);
    }

    #[test]
    fn patch_applies_known_and_reports_rejected() {
        let mut settings = Settings::default();
        let rejected = settings.patch(&json!({
            "autoSave": true,
            "zoom": 900,
            "неизвестно": 1,
        }));
        assert_eq!(rejected.len(), 2);
        assert!(settings.get_bool("autoSave"));
        assert_eq!(settings.get("zoom"), 100, "осталось умолчание");
    }

    #[test]
    fn broken_file_falls_back_to_defaults() {
        let broken = Settings::parse("{");
        assert_eq!(broken, Settings::default());
        let mixed = Settings::parse(
            r#"{"zoom":"a","autoSave":true,"treePathExcludePatterns":["*.log",3]}"#,
        );
        assert_eq!(mixed.get("zoom"), json!(100));
        assert!(mixed.get_bool("autoSave"));
        // Элемент-не-строка отбрасывает весь список, а не ломает файл.
        assert!(mixed.get_strings("treePathExcludePatterns").is_empty());
    }

    #[test]
    fn only_overrides_are_written() {
        let mut settings = Settings::default();
        settings.set("autoSave", json!(true)).expect("значение");
        settings.set("zoom", json!(100)).expect("значение");
        let text = settings.to_json();
        assert!(text.contains("autoSave"));
        assert!(!text.contains("zoom"), "умолчание не пишется");
        assert_eq!(Settings::parse(&text), settings);
    }

    #[test]
    fn theme_and_length_checks() {
        assert!(valid_theme("dracula"));
        assert!(!valid_theme("neon"));
        assert!(valid_length("800px"));
        assert!(valid_length(""));
        assert!(valid_length("50em"));
        assert!(!valid_length("800 кекс"));
    }

    #[test]
    fn schema_json_lists_fields_by_group() {
        let schema = Settings::schema_json();
        assert_eq!(schema["total"], 90);
        let groups = schema["groups"].as_array().expect("разделы");
        assert_eq!(groups.len(), CATEGORIES.len());
        let general = groups
            .iter()
            .find(|group| group["group"] == "general")
            .expect("общий раздел");
        let fields = general["fields"].as_array().expect("поля");
        assert!(fields.iter().any(|field| field["key"] == "autoSave"));
        let zoom = fields
            .iter()
            .find(|field| field["key"] == "zoom")
            .expect("zoom");
        assert_eq!(zoom["kind"], "int");
        assert_eq!(zoom["options"]["max"], 200);
    }

    #[test]
    fn reset_drops_overrides() {
        let mut settings = Settings::parse(r#"{"autoSave":true,"zoom":150}"#);
        settings.reset();
        assert_eq!(settings, Settings::default());
    }
}
