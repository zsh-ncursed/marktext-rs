//! Единый каталог локалей (§4.11): ядро переводит меню и палитру, интерфейс
//! получает тот же каталог через `ui.locale` и применяет без перезапуска.
//!
//! Тексты лежат в `resources/locales/*.json` и встраиваются в бинарь
//! `include_str!` — один источник и для ядра, и для UI.

use std::collections::HashMap;
use std::sync::OnceLock;

use serde_json::Value;

/// Доступные языки и их самоназвания (для пункта меню «Язык»).
pub const LANGUAGES: &[(&str, &str)] = &[
    ("ru", "Русский"),
    ("en", "English"),
    ("de", "Deutsch"),
    ("es", "Español"),
    ("fr", "Français"),
    ("it", "Italiano"),
    ("ja", "日本語"),
    ("ko", "한국어"),
    ("nl", "Nederlands"),
    ("pl", "Polski"),
    ("pt", "Português"),
    ("tr", "Türkçe"),
    ("zh-CN", "简体中文"),
    ("zh-TW", "繁體中文"),
];

const FILES: &[(&str, &str)] = &[
    ("ru", include_str!("../../../resources/locales/ru.json")),
    ("en", include_str!("../../../resources/locales/en.json")),
    ("de", include_str!("../../../resources/locales/de.json")),
    ("es", include_str!("../../../resources/locales/es.json")),
    ("fr", include_str!("../../../resources/locales/fr.json")),
    ("it", include_str!("../../../resources/locales/it.json")),
    ("ja", include_str!("../../../resources/locales/ja.json")),
    ("ko", include_str!("../../../resources/locales/ko.json")),
    ("nl", include_str!("../../../resources/locales/nl.json")),
    ("pl", include_str!("../../../resources/locales/pl.json")),
    ("pt", include_str!("../../../resources/locales/pt.json")),
    ("tr", include_str!("../../../resources/locales/tr.json")),
    (
        "zh-CN",
        include_str!("../../../resources/locales/zh-CN.json"),
    ),
    (
        "zh-TW",
        include_str!("../../../resources/locales/zh-TW.json"),
    ),
];

struct Catalog {
    /// locale (ru/en) → key → текст.
    tables: HashMap<&'static str, HashMap<String, String>>,
    /// Отсортированные ключи `en`: каталог UI отдаётся стабильным.
    keys: Vec<String>,
}

fn catalog() -> &'static Catalog {
    static CATALOG: OnceLock<Catalog> = OnceLock::new();
    CATALOG.get_or_init(|| {
        let mut tables = HashMap::new();
        let mut keys: Vec<String> = Vec::new();
        for &(locale, text) in FILES {
            let Ok(value) = serde_json::from_str::<Value>(text) else {
                eprintln!("[i18n] сломан каталог локали {locale}");
                continue;
            };
            let mut table = HashMap::new();
            if let Some(object) = value.as_object() {
                for (key, item) in object {
                    if let Some(translation) = item.as_str() {
                        table.insert(key.clone(), translation.to_owned());
                        if locale == "en" {
                            keys.push(key.clone());
                        }
                    }
                }
            }
            tables.insert(locale, table);
        }
        keys.sort();
        Catalog { tables, keys }
    })
}

/// Текст по ключу; отсутствие ключа или языка отдаёт `fallback` — русскую
/// подпись, поэтому частичный каталог не ломает меню.
pub fn get_or(locale: &str, key: &str, fallback: &str) -> String {
    let catalog = catalog();
    catalog
        .tables
        .get(locale)
        .and_then(|table| table.get(key).cloned())
        .or_else(|| {
            catalog
                .tables
                .get("en")
                .and_then(|table| table.get(key).cloned())
        })
        .unwrap_or_else(|| fallback.to_owned())
}

/// Весь каталог одной локали как JSON-объект для интерфейса.
pub fn ui_catalog(locale: &str) -> serde_json::Value {
    let catalog = catalog();
    let fallback = catalog.tables.get("en").expect("en в каталоге");
    let table = catalog.tables.get(locale).unwrap_or(fallback);
    let object: Vec<(String, Value)> = catalog
        .keys
        .iter()
        .filter_map(|key| {
            let text = table.get(key).or_else(|| fallback.get(key))?;
            Some((key.clone(), Value::String(text.clone())))
        })
        .collect();
    Value::Object(object.into_iter().collect())
}

/// Язык из настроек; неизвестный или пустой — `ru` (интерфейс русский).
pub fn normalize(maybe: Option<&str>) -> &'static str {
    match maybe {
        Some(code) if FILES.iter().any(|(locale, _)| *locale == code) => code_of(code),
        _ => "ru",
    }
}

fn code_of(code: &str) -> &'static str {
    FILES
        .iter()
        .find(|(locale, _)| *locale == code)
        .map(|(locale, _)| *locale)
        .unwrap_or("ru")
}

#[cfg(test)]
mod tests {
    #[test]
    fn translation_is_found() {
        assert_eq!(super::get_or("ru", "menu.file", "menu.file"), "Файл");
        assert_eq!(super::get_or("en", "menu.file", "menu.file"), "File");
    }

    #[test]
    fn missing_key_returns_key() {
        assert_eq!(
            super::get_or("ru", "нет.такого", "нет.такого"),
            "нет.такого"
        );
    }

    #[test]
    fn unknown_locale_falls_back_to_en() {
        assert_eq!(super::get_or("xx", "menu.file", "menu.file"), "File");
    }

    #[test]
    fn ui_catalog_is_a_flat_object() {
        let catalog = super::ui_catalog("ru");
        let object = catalog.as_object().expect("каталог — объект");
        assert!(object.contains_key("menu.file"));
        assert!(object.contains_key("app.starting"));
    }

    #[test]
    fn normalize_picks_known_locale() {
        assert_eq!(super::normalize(Some("en")), "en");
        assert_eq!(super::normalize(Some("zz")), "ru");
        assert_eq!(super::normalize(None), "ru");
    }
}
