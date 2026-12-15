//! Нативное меню окна (muda, GTK).
//!
//! Меню не исполняет команды само: клик превращается в `UserEvent::Menu(id)`,
//! цикл событий передаёт его в `Host::dispatch`, а интерфейс получает
//! `command.execute {id}`. Так правки буфера остаются в UI, а окно, диалоги и
//! файлы — в ядре.
//!
//! Состав и порядок пунктов берутся из `commands::GROUPS`: тот же каталог
//! показывает команда-палитра, поэтому меню и палитра не расходятся.

use muda::accelerator::Accelerator;
use muda::{CheckMenuItem, IsMenuItem, Menu, MenuItem, Submenu};

use crate::commands;

/// Пункты с отмечаемым состоянием: тема и строка вкладок.
pub struct Checks {
    light: CheckMenuItem,
    dark: CheckMenuItem,
    system: CheckMenuItem,
    pub tabs: CheckMenuItem,
}

impl Checks {
    fn new(locale: &str) -> Self {
        let check = |id: &str, key: &str| {
            let text = crate::locales::get(locale, key);
            CheckMenuItem::with_id(id, text, true, false, None)
        };
        Self {
            light: check("theme.light", "cmd.theme.light"),
            dark: check("theme.dark", "cmd.theme.dark"),
            system: check("theme.system", "cmd.theme.system"),
            tabs: check("view.tabs", "cmd.view.tabs"),
        }
    }

    /// Пункт каталога, который в меню показывается галочкой.
    fn find(&self, id: &str) -> Option<&dyn IsMenuItem> {
        match id {
            "theme.light" => Some(&self.light),
            "theme.dark" => Some(&self.dark),
            "theme.system" => Some(&self.system),
            "view.tabs" => Some(&self.tabs),
            _ => None,
        }
    }

    /// Приводит галочки к сохранённым предпочтениям.
    pub fn sync(&self, theme: Option<&str>, tabs: Option<bool>) {
        let theme = theme.unwrap_or("system");
        self.light.set_checked(theme == "light");
        self.dark.set_checked(theme == "dark");
        self.system.set_checked(theme == "system");
        self.tabs.set_checked(tabs.unwrap_or(true));
    }

    /// Тема выбрана в меню: одна галочка, как у radio-пункта.
    pub fn select_theme(&self, id: &str) {
        self.light.set_checked(id == "theme.light");
        self.dark.set_checked(id == "theme.dark");
        self.system.set_checked(id == "theme.system");
    }

    /// Переключает галочку строки вкладок и возвращает новое состояние.
    pub fn toggle_tabs(&self) -> bool {
        let next = !self.tabs.is_checked();
        self.tabs.set_checked(next);
        next
    }
}

/// Собирает меню в порядке Mark Text: Файл, Правка, Абзац, Форматирование,
/// Таблица, Окно, Тема, Просмотр, Справка (§7.1). Заголовки — из каталога
/// локалей (§4.11): `locale` — `ru`/`en`.
pub fn build(locale: &str) -> (Menu, Checks) {
    let checks = Checks::new(locale);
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
            match checks.find(item.id) {
                Some(check) => submenu.append(check).expect("пункт меню"),
                None => {
                    let accelerator = item
                        .accel
                        .map(|(modifiers, code)| Accelerator::new(modifiers, code));
                    let key = format!("cmd.{}", item.id);
                    let entry = MenuItem::with_id(
                        item.id,
                        crate::locales::get_or(locale, &key, item.title),
                        true,
                        accelerator,
                    );
                    submenu.append(&entry).expect("пункт меню");
                }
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
