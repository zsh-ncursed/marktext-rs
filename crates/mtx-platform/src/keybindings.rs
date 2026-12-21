//! Пользовательские сочетания клавиш (`keybindings.json`, §4.13).
//!
//! Формат совместим с Mark Text: плоский объект «идентификатор команды →
//! сочетание». Файл проверяется при загрузке: неизвестная команда, неизвестная
//! клавиша и дубль сочетания не ломают приложение — они попадают в список
//! замечаний, а исходное сочетание команды остаётся в силе.

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

use serde_json::Value;

use crate::commands;

/// Имя файла рядом с настройками: `<config>/marktext-rs/keybindings.json`.
pub fn path() -> Option<PathBuf> {
    crate::geometry::path().map(|path| path.with_file_name("keybindings.json"))
}

/// Замечание к одному сочетанию: показывается в окне настроек и в журнале.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Issue {
    pub command: String,
    pub reason: String,
}

/// Действующие сочетания и замечания к отброшенным.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Keymap {
    /// Команда → сочетание в привычной записи (`Ctrl+Shift+S`).
    map: BTreeMap<String, String>,
    issues: Vec<Issue>,
}

impl Keymap {
    /// Разбирает файл пользователя. Пустая строка — пустая карта без замечаний.
    pub fn parse(text: &str) -> Self {
        let Ok(Value::Object(object)) = serde_json::from_str::<Value>(text) else {
            return Self {
                map: BTreeMap::new(),
                issues: vec![Issue {
                    command: String::new(),
                    reason: "файл не разбирается как JSON-объект".to_owned(),
                }],
            };
        };
        let mut keymap = Self::default();
        for (command, value) in object {
            let Some(raw) = value.as_str() else {
                keymap.issues.push(Issue {
                    command,
                    reason: "сочетание должно быть строкой".to_owned(),
                });
                continue;
            };
            match keymap.assign(&command, raw) {
                Ok(()) => {}
                Err(reason) => keymap.issues.push(Issue { command, reason }),
            }
        }
        keymap.report_conflicts();
        keymap
    }

    /// Ставит сочетание команде; ошибка — причина отказа.
    pub fn assign(&mut self, command: &str, raw: &str) -> Result<(), String> {
        if commands::find(command).is_none() {
            return Err(format!("неизвестная команда: {command}"));
        }
        let shortcut = normalize(raw)?;
        self.map.insert(command.to_owned(), shortcut);
        Ok(())
    }

    /// Убирает дубли: второе (по алфавиту) сочетание остаётся замечанием.
    fn report_conflicts(&mut self) {
        let mut seen: BTreeMap<String, String> = BTreeMap::new();
        let mut issues = Vec::new();
        for (command, shortcut) in &self.map {
            let key = shortcut.to_ascii_lowercase();
            if let Some(first) = seen.get(&key) {
                issues.push(Issue {
                    command: command.clone(),
                    reason: format!("{shortcut} уже занято командой {first}"),
                });
            } else {
                seen.insert(key, command.clone());
            }
        }
        // Дубль остаётся за первой командой: у второй действует исходное сочетание.
        for issue in &issues {
            self.map.remove(&issue.command);
        }
        self.issues.append(&mut issues);
    }

    /// Действующее сочетание команды в привычной записи.
    pub fn binding(&self, command: &str) -> Option<&str> {
        self.map.get(command).map(String::as_str)
    }

    pub fn len(&self) -> usize {
        self.map.len()
    }

    pub fn is_empty(&self) -> bool {
        self.map.is_empty()
    }

    pub fn issues(&self) -> &[Issue] {
        &self.issues
    }

    /// Снимок для интерфейса: действующие сочетания и замечания.
    pub fn to_value(&self) -> Value {
        serde_json::json!({
            "bindings": self.map,
            "issues": self
                .issues
                .iter()
                .map(|issue| serde_json::json!({ "command": issue.command, "reason": issue.reason }))
                .collect::<Vec<Value>>(),
        })
    }
}

/// `CmdOrCtrl+Shift+S` → `Ctrl+Shift+S`; неизвестная клавиша — ошибка.
pub fn normalize(raw: &str) -> Result<String, String> {
    let parts: Vec<&str> = raw
        .split('+')
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .collect();
    let Some((last, modifiers)) = parts.split_last() else {
        return Err("пустое сочетание".to_owned());
    };
    let mut has_ctrl = false;
    let mut has_shift = false;
    let mut has_alt = false;
    let mut has_meta = false;
    for modifier in modifiers {
        match modifier.to_ascii_lowercase().as_str() {
            "cmdorctrl" | "commandorcontrol" | "ctrl" | "control" => has_ctrl = true,
            "cmd" | "command" | "super" | "meta" => has_meta = true,
            "shift" => has_shift = true,
            "alt" | "option" => has_alt = true,
            other => return Err(format!("неизвестный модификатор: {other}")),
        }
    }
    let key = key_name(last)?;
    let mut out = String::new();
    if has_ctrl {
        out.push_str("Ctrl+");
    }
    if has_shift {
        out.push_str("Shift+");
    }
    if has_alt {
        out.push_str("Alt+");
    }
    if has_meta {
        out.push_str("Meta+");
    }
    out.push_str(&key);
    Ok(out)
}

/// Имя клавиши: латинская буква, цифра или известное название.
fn key_name(raw: &str) -> Result<String, String> {
    let lower = raw.to_ascii_lowercase();
    let known = [
        "f1",
        "f2",
        "f3",
        "f4",
        "f5",
        "f6",
        "f7",
        "f8",
        "f9",
        "f10",
        "f11",
        "f12",
        "enter",
        "return",
        "tab",
        "space",
        "backspace",
        "delete",
        "escape",
        "esc",
        "up",
        "down",
        "left",
        "right",
        "home",
        "end",
        "pageup",
        "pagedown",
        "insert",
        "minus",
        "equal",
        "comma",
        "period",
        "slash",
        "backslash",
        "semicolon",
        "quote",
        "backquote",
    ];
    if raw.chars().count() == 1 {
        let char = raw.chars().next().expect("один символ");
        if char.is_ascii_alphanumeric() {
            return Ok(char.to_ascii_uppercase().to_string());
        }
        return Err(format!("неизвестная клавиша: {raw}"));
    }
    if known.contains(&lower.as_str()) {
        let mut chars = lower.chars();
        let first = chars.next().expect("непусто").to_ascii_uppercase();
        return Ok(format!("{first}{}", chars.collect::<String>()));
    }
    Err(format!("неизвестная клавиша: {raw}"))
}

pub fn load() -> Keymap {
    path()
        .and_then(|path| fs::read_to_string(path).ok())
        .map(|text| Keymap::parse(&text))
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_accelerators() {
        assert_eq!(
            normalize("CmdOrCtrl+Shift+S").expect("сочетание"),
            "Ctrl+Shift+S"
        );
        assert_eq!(normalize("ctrl+b").expect("сочетание"), "Ctrl+B");
        assert_eq!(normalize("F3").expect("сочетание"), "F3");
        assert_eq!(normalize("Control+Alt+p").expect("сочетание"), "Ctrl+Alt+P");
    }

    #[test]
    fn rejects_unknown_parts() {
        assert!(normalize("Hyper+S").is_err());
        assert!(normalize("Ctrl+Нет").is_err());
        assert!(normalize("").is_err());
    }

    fn binding(keymap: &Keymap, command: &str) -> Option<String> {
        keymap.to_value()["bindings"][command]
            .as_str()
            .map(str::to_owned)
    }

    #[test]
    fn parses_known_commands_only() {
        let keymap =
            Keymap::parse(r#"{"file.save":"CmdOrCtrl+S","нет.такой":"Ctrl+Q","edit.undo":5}"#);
        assert_eq!(binding(&keymap, "file.save").as_deref(), Some("Ctrl+S"));
        assert_eq!(keymap.len(), 1);
        assert_eq!(keymap.issues().len(), 2);
    }

    #[test]
    fn duplicate_shortcuts_become_issues() {
        let keymap =
            Keymap::parse(r#"{"file.save":"Ctrl+K","file.saveAs":"ctrl+k","tabs.new":"Ctrl+T"}"#);
        // file.save идёт раньше по алфавиту — сочетание остаётся за ним.
        assert_eq!(binding(&keymap, "file.save").as_deref(), Some("Ctrl+K"));
        assert_eq!(binding(&keymap, "file.saveAs"), None);
        assert_eq!(binding(&keymap, "tabs.new").as_deref(), Some("Ctrl+T"));
        assert_eq!(keymap.issues().len(), 1);
        assert!(keymap.issues()[0].reason.contains("Ctrl+K"));
    }

    #[test]
    fn normalized_shortcuts_parse_as_menu_accelerators() {
        // Ровно эти строки получает меню (muda): файл и меню не расходятся.
        for raw in ["CmdOrCtrl+Shift+S", "Ctrl+B", "F3", "Ctrl+Comma", "Alt+F"] {
            let shortcut = normalize(raw).expect("сочетание");
            assert!(
                shortcut.parse::<muda::accelerator::Accelerator>().is_ok(),
                "{shortcut} не разбирается меню"
            );
        }
    }

    #[test]
    fn broken_file_is_a_single_issue() {
        let keymap = Keymap::parse("{");
        assert!(keymap.is_empty());
        assert_eq!(keymap.issues().len(), 1);
    }
}
