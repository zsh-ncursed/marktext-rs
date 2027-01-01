//! Каталог команд: единственный источник и для нативного меню (§7.1), и для
//! команда-палитры (§7.5).
//!
//! Меню и палитра не должны расходиться, поэтому подписи, акселераторы и
//! порядок пунктов описаны здесь один раз. `menu.rs` разворачивает таблицу в
//! `muda`, а `commands.catalog` отдаёт её интерфейсу как JSON.
//!
//! Порядок групп повторяет меню Mark Text: Файл, Правка, Абзац,
//! Форматирование, Таблица, Окно, Тема, Просмотр, Справка. `None` внутри
//! группы — разделитель.

use muda::accelerator::{Code, Modifiers};
use serde_json::{json, Value};

pub struct Item {
    pub id: &'static str,
    pub title: &'static str,
    /// Сочетание клавиш: `muda` вешает его как акселератор меню, палитра
    /// показывает подписью.
    pub accel: Option<(Modifiers, Code)>,
}

pub struct Group {
    pub key: &'static str,
    pub title: &'static str,
    /// Пункты в порядке меню; `None` — разделитель.
    pub entries: &'static [Option<Item>],
}

const fn cmd(
    id: &'static str,
    title: &'static str,
    accel: Option<(Modifiers, Code)>,
) -> Option<Item> {
    Some(Item { id, title, accel })
}

/// `Ctrl+Shift+S` собирается из битов без оператора `|`: таблица константная.
const CTRL_SHIFT: Modifiers = Modifiers::CONTROL.union(Modifiers::SHIFT);

pub const GROUPS: &[Group] = &[
    Group {
        key: "menu.file",
        title: "Файл",
        entries: &[
            cmd(
                "tabs.new",
                "Новая вкладка",
                Some((Modifiers::CONTROL, Code::KeyT)),
            ),
            cmd(
                "file.open",
                "Открыть…",
                Some((Modifiers::CONTROL, Code::KeyO)),
            ),
            cmd("file.openRecent", "Недавние документы", None),
            cmd(
                "project.open",
                "Открыть папку…",
                Some((CTRL_SHIFT, Code::KeyO)),
            ),
            cmd(
                "file.quickOpen",
                "Быстрое открытие файла…",
                Some((Modifiers::CONTROL, Code::KeyP)),
            ),
            None,
            cmd(
                "file.save",
                "Сохранить",
                Some((Modifiers::CONTROL, Code::KeyS)),
            ),
            cmd(
                "file.saveAs",
                "Сохранить как…",
                Some((CTRL_SHIFT, Code::KeyS)),
            ),
            cmd("file.saveAll", "Сохранить все", None),
            None,
            cmd(
                "export.html",
                "Экспорт в HTML…",
                Some((CTRL_SHIFT, Code::KeyE)),
            ),
            cmd("export.pdf", "Экспорт в PDF…", None),
            cmd("file.print", "Печать…", None),
            None,
            cmd(
                "file.settings",
                "Настройки…",
                Some((Modifiers::CONTROL, Code::Comma)),
            ),
            None,
            cmd(
                "tabs.close",
                "Закрыть вкладку",
                Some((Modifiers::CONTROL, Code::KeyW)),
            ),
            cmd("app.quit", "Выход", Some((Modifiers::CONTROL, Code::KeyQ))),
        ],
    },
    Group {
        key: "menu.edit",
        title: "Правка",
        entries: &[
            cmd(
                "edit.undo",
                "Отменить",
                Some((Modifiers::CONTROL, Code::KeyZ)),
            ),
            cmd("edit.redo", "Повторить", Some((CTRL_SHIFT, Code::KeyZ))),
            None,
            cmd(
                "edit.cut",
                "Вырезать",
                Some((Modifiers::CONTROL, Code::KeyX)),
            ),
            cmd(
                "edit.copy",
                "Копировать",
                Some((Modifiers::CONTROL, Code::KeyC)),
            ),
            cmd("edit.copyHtml", "Копировать как HTML", None),
            cmd("edit.copyRich", "Копировать как rich text", None),
            cmd(
                "edit.paste",
                "Вставить",
                Some((Modifiers::CONTROL, Code::KeyV)),
            ),
            cmd(
                "edit.pastePlain",
                "Вставить как plain text",
                Some((CTRL_SHIFT, Code::KeyV)),
            ),
            cmd(
                "edit.selectAll",
                "Выделить всё",
                Some((Modifiers::CONTROL, Code::KeyA)),
            ),
            cmd("edit.quickInsert", "Быстрая вставка блока", None),
            None,
            cmd("edit.find", "Найти", Some((Modifiers::CONTROL, Code::KeyF))),
            cmd(
                "edit.findNext",
                "Найти следующее",
                Some((Modifiers::empty(), Code::F3)),
            ),
            cmd("edit.findPrevious", "Найти предыдущее", None),
            cmd(
                "edit.replace",
                "Заменить",
                Some((Modifiers::CONTROL, Code::KeyH)),
            ),
        ],
    },
    Group {
        key: "menu.paragraph",
        title: "Абзац",
        entries: &[
            cmd("paragraph.h1", "Заголовок 1", None),
            cmd("paragraph.h2", "Заголовок 2", None),
            cmd("paragraph.h3", "Заголовок 3", None),
            cmd("paragraph.h4", "Заголовок 4", None),
            cmd("paragraph.h5", "Заголовок 5", None),
            cmd("paragraph.h6", "Заголовок 6", None),
            cmd("paragraph.paragraph", "Обычный текст", None),
            None,
            cmd("paragraph.quote", "Цитата", None),
            cmd("paragraph.ul", "Маркированный список", None),
            cmd("paragraph.ol", "Нумерованный список", None),
            cmd("paragraph.task", "Список задач", None),
        ],
    },
    Group {
        key: "menu.format",
        title: "Форматирование",
        entries: &[
            cmd(
                "format.bold",
                "Жирный",
                Some((Modifiers::CONTROL, Code::KeyB)),
            ),
            cmd(
                "format.italic",
                "Курсив",
                Some((Modifiers::CONTROL, Code::KeyI)),
            ),
            cmd(
                "format.underline",
                "Подчёркнутый",
                Some((Modifiers::CONTROL, Code::KeyU)),
            ),
            cmd("format.strike", "Зачёркнутый", None),
            cmd("format.highlight", "Выделение", None),
            cmd("format.code", "Код", None),
            cmd("format.math", "Формула", None),
            cmd("format.superscript", "Верхний индекс", None),
            cmd("format.subscript", "Нижний индекс", None),
            cmd("format.link", "Ссылка", None),
            cmd("format.image", "Картинка", None),
        ],
    },
    Group {
        key: "menu.table",
        title: "Таблица",
        entries: &[
            cmd("table.insert", "Вставить таблицу", None),
            None,
            cmd("table.row.above", "Строка выше", None),
            cmd("table.row.below", "Строка ниже", None),
            cmd("table.row.delete", "Удалить строку", None),
            None,
            cmd("table.column.left", "Столбец слева", None),
            cmd("table.column.right", "Столбец справа", None),
            cmd("table.column.delete", "Удалить столбец", None),
            None,
            cmd("table.align", "Выравнивание столбца", None),
        ],
    },
    Group {
        key: "menu.window",
        title: "Окно",
        entries: &[
            cmd("window.new", "Новое окно", None),
            cmd("window.minimize", "Свернуть", None),
            cmd("window.close", "Закрыть окно", None),
        ],
    },
    Group {
        key: "menu.theme",
        title: "Тема",
        entries: &[
            cmd("theme.light", "Светлая", None),
            cmd("theme.dark", "Тёмная", None),
            cmd("theme.system", "Как в системе", None),
            None,
            cmd("theme.atom-dark", "Atom Dark", None),
            cmd("theme.ayu-dark", "Ayu Dark", None),
            cmd("theme.ayu-light", "Ayu Light", None),
            cmd("theme.catppuccin-frappe", "Catppuccin Frappé", None),
            cmd("theme.catppuccin-latte", "Catppuccin Latte", None),
            cmd("theme.catppuccin-mocha", "Catppuccin Mocha", None),
            cmd("theme.dracula", "Dracula", None),
            cmd("theme.github-dark", "GitHub Dark", None),
            cmd("theme.github-light", "GitHub Light", None),
            cmd("theme.gruvbox-dark", "Gruvbox Dark", None),
            cmd("theme.gruvbox-light", "Gruvbox Light", None),
            cmd("theme.gruvbox-material-dark", "Gruvbox Material Dark", None),
            cmd("theme.kanagawa-light", "Kanagawa Light", None),
            cmd("theme.kanagawa", "Kanagawa", None),
            cmd("theme.material-dark", "Material Dark", None),
            cmd("theme.material-light", "Material Light", None),
            cmd("theme.monokai-pro", "Monokai Pro", None),
            cmd("theme.night-owl", "Night Owl", None),
            cmd("theme.nord-light", "Nord Light", None),
            cmd("theme.nord", "Nord", None),
            cmd("theme.obsidian", "Obsidian", None),
            cmd("theme.one-dark", "One Dark", None),
            cmd("theme.one-light", "One Light", None),
            cmd("theme.plain-dark", "Plain Dark", None),
            cmd("theme.plain-light", "Plain Light", None),
            cmd("theme.rose-pine-dawn", "Rosé Pine Dawn", None),
            cmd("theme.rose-pine", "Rosé Pine", None),
            cmd("theme.slate-light", "Slate Light", None),
            cmd("theme.solarized-dark", "Solarized Dark", None),
            cmd("theme.solarized-light", "Solarized Light", None),
            cmd("theme.synthwave", "Synthwave", None),
            cmd("theme.tokyo-night-light", "Tokyo Night Light", None),
            cmd("theme.tokyo-night", "Tokyo Night", None),
        ],
    },
    Group {
        key: "menu.view",
        title: "Просмотр",
        entries: &[
            cmd(
                "view.commandPalette",
                "Команда-палитра",
                Some((CTRL_SHIFT, Code::KeyP)),
            ),
            cmd(
                "search.project",
                "Поиск по проекту",
                Some((CTRL_SHIFT, Code::KeyF)),
            ),
            None,
            cmd(
                "view.sidebar",
                "Боковая панель",
                Some((CTRL_SHIFT, Code::KeyB)),
            ),
            cmd("view.tabs", "Строка вкладок", None),
            cmd("view.outline", "Outline", None),
            None,
            cmd("view.readOnly", "Только чтение", None),
            cmd("view.focus", "Focus mode", None),
            cmd("view.typewriter", "Typewriter mode", None),
            None,
            cmd(
                "zoom.in",
                "Увеличить",
                Some((Modifiers::CONTROL, Code::Equal)),
            ),
            cmd(
                "zoom.out",
                "Уменьшить",
                Some((Modifiers::CONTROL, Code::Minus)),
            ),
        ],
    },
    Group {
        key: "menu.help",
        title: "Справка",
        entries: &[cmd("help.about", "О программе", None)],
    },
    Group {
        key: "menu.language",
        title: "Язык",
        entries: &[
            cmd("language.ru", "Русский", None),
            cmd("language.en", "English", None),
            cmd("language.de", "Deutsch", None),
            cmd("language.es", "Español", None),
            cmd("language.fr", "Français", None),
            cmd("language.it", "Italiano", None),
            cmd("language.ja", "日本語", None),
            cmd("language.ko", "한국어", None),
            cmd("language.nl", "Nederlands", None),
            cmd("language.pl", "Polski", None),
            cmd("language.pt", "Português", None),
            cmd("language.tr", "Türkçe", None),
            cmd("language.zh-CN", "简体中文", None),
            cmd("language.zh-TW", "繁體中文", None),
        ],
    },
];

/// Пункт каталога по идентификатору команды (для `keybindings.json`, §4.13).
pub fn find(id: &str) -> Option<&'static Item> {
    GROUPS
        .iter()
        .flat_map(|group| group.entries.iter().flatten())
        .find(|item| item.id == id)
}

/// Подпись горячей клавиши для палитры: `Ctrl+Shift+S`.
pub fn shortcut(accel: (Modifiers, Code)) -> String {
    let (mods, code) = accel;
    let mut parts: Vec<&str> = Vec::with_capacity(4);
    if mods.contains(Modifiers::CONTROL) {
        parts.push("Ctrl");
    }
    if mods.contains(Modifiers::SHIFT) {
        parts.push("Shift");
    }
    if mods.contains(Modifiers::ALT) {
        parts.push("Alt");
    }
    if mods.contains(Modifiers::META) {
        parts.push("Meta");
    }
    let key = key_label(code);
    if parts.is_empty() {
        return key;
    }
    format!("{}+{key}", parts.join("+"))
}

/// `KeyS` → `S`, `Digit1` → `1`, `F3` → `F3`.
fn key_label(code: Code) -> String {
    let name = code.to_string();
    if let Some(letter) = name.strip_prefix("Key") {
        return letter.to_owned();
    }
    if let Some(digit) = name.strip_prefix("Digit") {
        return digit.to_owned();
    }
    name
}

/// Каталог для интерфейса: группы с пунктами и подписями сочетаний.
/// Заголовки переводятся каталогом локалей (§4.11): `locale` — `ru`/`en`.
/// Сочетания из `keybindings.json` (§4.13) важнее встроенной таблицы: палитра,
/// меню и обработчик клавиш показывают одно и то же.
pub fn catalog(locale: &str, keymap: &crate::keybindings::Keymap) -> Value {
    let groups: Vec<Value> = GROUPS
        .iter()
        .map(|group| {
            let items: Vec<Value> = group
                .entries
                .iter()
                .flatten()
                .map(|item| {
                    json!({
                        "id": item.id,
                        "title": crate::locales::get_or(locale, &format!("cmd.{}", item.id), item.title),
                        "shortcut": keymap
                            .binding(item.id)
                            .map(str::to_owned)
                            .or_else(|| item.accel.map(shortcut)),
                    })
                })
                .collect();
            json!({ "title": crate::locales::get_or(locale, group.key, group.title), "items": items })
        })
        .collect();
    json!({ "groups": groups })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn ids() -> Vec<&'static str> {
        GROUPS
            .iter()
            .flat_map(|group| group.entries.iter().flatten())
            .map(|item| item.id)
            .collect()
    }

    #[test]
    fn command_ids_are_unique() {
        let all = ids();
        let unique: HashSet<&str> = all.iter().copied().collect();
        assert_eq!(
            all.len(),
            unique.len(),
            "повторяющийся идентификатор команды"
        );
    }

    #[test]
    fn every_item_has_a_title() {
        for id in ids() {
            let item = GROUPS
                .iter()
                .flat_map(|group| group.entries.iter().flatten())
                .find(|item| item.id == id)
                .expect("пункт найден");
            assert!(!item.title.is_empty(), "пустая подпись у {id}");
        }
    }

    #[test]
    fn shortcut_uses_familiar_names() {
        assert_eq!(shortcut((Modifiers::CONTROL, Code::KeyS)), "Ctrl+S");
        assert_eq!(shortcut((CTRL_SHIFT, Code::KeyS)), "Ctrl+Shift+S");
        assert_eq!(shortcut((Modifiers::empty(), Code::F3)), "F3");
        assert_eq!(
            shortcut((Modifiers::CONTROL | Modifiers::ALT, Code::KeyP)),
            "Ctrl+Alt+P"
        );
    }

    #[test]
    fn user_keybindings_override_catalog_shortcuts() {
        let mut keymap = crate::keybindings::Keymap::default();
        keymap
            .assign("file.save", "Ctrl+Shift+S")
            .expect("сочетание");
        let catalog = catalog("ru", &keymap);
        let file = catalog["groups"]
            .as_array()
            .expect("группы")
            .iter()
            .find(|group| group["title"] == "Файл")
            .expect("группа «Файл»");
        let save = file["items"]
            .as_array()
            .expect("пункты")
            .iter()
            .find(|item| item["id"] == "file.save")
            .expect("команда сохранения");
        assert_eq!(save["shortcut"], "Ctrl+Shift+S");
        // Остальные пункты остаются со встроенными сочетаниями.
        let open = file["items"]
            .as_array()
            .expect("пункты")
            .iter()
            .find(|item| item["id"] == "file.open")
            .expect("команда открытия");
        assert_eq!(open["shortcut"], "Ctrl+O");
    }

    #[test]
    fn palette_command_is_in_the_catalog() {
        assert!(ids().contains(&"view.commandPalette"));
    }

    #[test]
    fn export_command_is_in_the_file_menu() {
        let catalog = catalog("ru", &crate::keybindings::Keymap::default());
        let file = catalog["groups"]
            .as_array()
            .expect("группы")
            .iter()
            .find(|group| group["title"] == "Файл")
            .expect("группа «Файл»");
        let export = file["items"]
            .as_array()
            .expect("пункты")
            .iter()
            .find(|item| item["id"] == "export.html")
            .expect("команда экспорта");
        assert_eq!(export["shortcut"], "Ctrl+Shift+E");
    }

    #[test]
    fn catalog_json_lists_items_with_shortcuts() {
        let catalog = catalog("ru", &crate::keybindings::Keymap::default());
        let groups = catalog["groups"].as_array().expect("группы");
        assert_eq!(groups.len(), GROUPS.len());
        let view = groups
            .iter()
            .find(|group| group["title"] == "Просмотр")
            .expect("группа «Просмотр»");
        let palette = view["items"]
            .as_array()
            .expect("пункты")
            .iter()
            .find(|item| item["id"] == "view.commandPalette")
            .expect("команда палитры");
        assert_eq!(palette["shortcut"], "Ctrl+Shift+P");
        // Пункт без сочетания отдаётся как `null`, а не пустой строкой.
        let outline = view["items"]
            .as_array()
            .expect("пункты")
            .iter()
            .find(|item| item["id"] == "view.outline")
            .expect("outline");
        assert!(outline["shortcut"].is_null());
    }
}
