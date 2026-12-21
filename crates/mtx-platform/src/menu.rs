//! Нативное меню окна (muda, GTK).
//!
//! Меню не исполняет команды само: клик превращается в `UserEvent::Menu(id)`,
//! цикл событий передаёт его в `Host::dispatch`, а интерфейс получает
//! `command.execute {id}`. Так правки буфера остаются в UI, а окно, диалоги и
//! файлы — в ядре.
//!
//! Состав и порядок пунктов берутся из `commands::GROUPS`: тот же каталог
//! показывает команда-палитра, поэтому меню и палитра не расходятся.
//!
//! Галочками помечены три группы (§4.10, §4.11): тема (включая именованные),
//! язык и строка вкладок. При смене языка меню пересобирается целиком
//! (`Host::rebuild_menu`), потому что тексты пунктов задаются при создании.

use std::collections::HashMap;

use muda::accelerator::Accelerator;
use muda::{CheckMenuItem, IsMenuItem, Menu, MenuItem, Submenu};

use crate::commands;

/// Отмечаемые пункты меню: `id` команды → `CheckMenuItem`.
pub struct Checks {
    items: HashMap<&'static str, CheckMenuItem>,
}

impl Checks {
    fn new() -> Self {
        Self {
            items: HashMap::new(),
        }
    }

    /// Есть ли у команды радиоталочка в меню (темы, языки, строка вкладок).
    fn is_checkable(id: &str) -> bool {
        id == "view.tabs" || id.starts_with("theme.") || id.starts_with("language.")
    }

    /// Сохраняет созданный пункт; вызывается из `build()` при его добавлении.
    fn remember(&mut self, id: &'static str, item: CheckMenuItem) {
        self.items.insert(id, item);
    }

    fn set(&self, id: &str, checked: bool) {
        if let Some(item) = self.items.get(id) {
            item.set_checked(checked);
        }
    }

    fn clear_prefix(&self, prefix: &str) {
        for (id, item) in &self.items {
            if id.starts_with(prefix) {
                item.set_checked(false);
            }
        }
    }

    /// Приводит галочки к сохранённым предпочтениям (тема/язык/вкладки).
    pub fn sync(&self, theme: Option<&str>, tabs: Option<bool>, language: Option<&str>) {
        let theme = theme.unwrap_or("system");
        self.clear_prefix("theme.");
        self.set(&format!("theme.{theme}"), true);
        let language = language.unwrap_or("en");
        self.clear_prefix("language.");
        self.set(&format!("language.{language}"), true);
        self.set("view.tabs", tabs.unwrap_or(true));
    }

    /// Тема выбрана в меню: одна галочка, как у radio-пункта.
    pub fn select_theme(&self, id: &str) {
        self.clear_prefix("theme.");
        self.set(id, true);
    }

    /// Переключает галочку строки вкладок и возвращает новое состояние.
    pub fn toggle_tabs(&self) -> bool {
        let next = !self
            .items
            .get("view.tabs")
            .map(|item| item.is_checked())
            .unwrap_or(true);
        self.set("view.tabs", next);
        next
    }
}

/// Собирает меню в порядке Mark Text: Файл, Правка, Абзац, Форматирование,
/// Таблица, Окно, Тема, Просмотр, Справка (§7.1). Заголовки — из каталога
/// локалей (§4.11): `locale` — `ru`/`en`.
///
/// Сочетания берутся из встроенной таблицы или из `keybindings.json` (§4.13):
/// пользовательская замена действует и в меню, и в интерфейсе — оба читают
/// один файл.
pub fn build(locale: &str, keymap: &crate::keybindings::Keymap) -> (Menu, Checks) {
    let mut checks = Checks::new();
    let menu = Menu::new();
    let mut submenus: Vec<Submenu> = Vec::with_capacity(commands::GROUPS.len());

    for group in commands::GROUPS {
        let submenu = Submenu::new(crate::locales::get_or(locale, group.key, group.title), true);
        for entry in group.entries {
            let Some(item) = entry else {
                submenu
                    .append(&muda::PredefinedMenuItem::separator())
                    .expect("разделитель");
                continue;
            };
            let key = format!("cmd.{}", item.id);
            let text = crate::locales::get_or(locale, &key, item.title);
            if Checks::is_checkable(item.id) {
                let check = CheckMenuItem::with_id(item.id, &text, true, false, None);
                submenu.append(&check).expect("пункт меню");
                checks.remember(item.id, check);
            } else {
                let accelerator = keymap
                    .binding(item.id)
                    .and_then(|text| text.parse::<Accelerator>().ok())
                    .or_else(|| {
                        item.accel
                            .map(|(modifiers, code)| Accelerator::new(modifiers, code))
                    });
                let entry = MenuItem::with_id(item.id, &text, true, accelerator);
                submenu.append(&entry).expect("пункт меню");
            }
        }
        submenus.push(submenu);
    }

    let items: Vec<&dyn IsMenuItem> = submenus
        .iter()
        .map(|submenu| submenu as &dyn IsMenuItem)
        .collect();
    menu.append_items(&items).expect("подменю");

    (menu, checks)
}
