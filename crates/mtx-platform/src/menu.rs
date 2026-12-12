//! Нативное меню окна (muda, GTK).
//!
//! Меню не исполняет команды само: клик превращается в `UserEvent::Menu(id)`,
//! цикл событий передаёт его в `Host::dispatch`, а интерфейс получает
//! `command.execute {id}`. Так правки буфера остаются в UI, а окно, диалоги и
//! файлы — в ядре.

use muda::accelerator::{Accelerator, Code, Modifiers};
use muda::{CheckMenuItem, IsMenuItem, Menu, MenuItem, Submenu};

/// Пункт меню: идентификатор команды и подпись.
fn item(menu: &Submenu, id: &str, text: &str, accel: Option<(Modifiers, Code)>) {
    let accelerator = accel.map(|(modifiers, code)| Accelerator::new(modifiers, code));
    let entry = MenuItem::with_id(id, text, true, accelerator);
    menu.append(&entry).expect("пункт меню");
}

fn separator(menu: &Submenu) {
    menu.append(&muda::PredefinedMenuItem::separator())
        .expect("разделитель");
}

/// Пункты с отмечаемым состоянием: тема и строка вкладок.
pub struct Checks {
    light: CheckMenuItem,
    dark: CheckMenuItem,
    system: CheckMenuItem,
    pub tabs: CheckMenuItem,
}

impl Checks {
    fn new() -> Self {
        let check = |id: &str, text: &str| CheckMenuItem::with_id(id, text, true, false, None);
        Self {
            light: check("theme.light", "Светлая"),
            dark: check("theme.dark", "Тёмная"),
            system: check("theme.system", "Как в системе"),
            tabs: check("view.tabs", "Строка вкладок"),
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
/// Окно, Тема, Просмотр, Справка (§7.1).
pub fn build() -> (Menu, Checks) {
    let menu = Menu::new();

    let file = Submenu::new("Файл", true);
    item(
        &file,
        "tabs.new",
        "Новая вкладка",
        Some((Modifiers::CONTROL, Code::KeyT)),
    );
    item(
        &file,
        "file.open",
        "Открыть…",
        Some((Modifiers::CONTROL, Code::KeyO)),
    );
    separator(&file);
    item(
        &file,
        "file.save",
        "Сохранить",
        Some((Modifiers::CONTROL, Code::KeyS)),
    );
    item(
        &file,
        "file.saveAs",
        "Сохранить как…",
        Some((Modifiers::CONTROL | Modifiers::SHIFT, Code::KeyS)),
    );
    separator(&file);
    item(
        &file,
        "tabs.close",
        "Закрыть вкладку",
        Some((Modifiers::CONTROL, Code::KeyW)),
    );
    item(
        &file,
        "app.quit",
        "Выход",
        Some((Modifiers::CONTROL, Code::KeyQ)),
    );

    let edit = Submenu::new("Правка", true);
    item(
        &edit,
        "edit.undo",
        "Отменить",
        Some((Modifiers::CONTROL, Code::KeyZ)),
    );
    item(
        &edit,
        "edit.redo",
        "Повторить",
        Some((Modifiers::CONTROL | Modifiers::SHIFT, Code::KeyZ)),
    );
    separator(&edit);
    item(
        &edit,
        "edit.cut",
        "Вырезать",
        Some((Modifiers::CONTROL, Code::KeyX)),
    );
    item(
        &edit,
        "edit.copy",
        "Копировать",
        Some((Modifiers::CONTROL, Code::KeyC)),
    );
    item(&edit, "edit.copyHtml", "Копировать как HTML", None);
    item(&edit, "edit.copyRich", "Копировать как rich text", None);
    item(
        &edit,
        "edit.paste",
        "Вставить",
        Some((Modifiers::CONTROL, Code::KeyV)),
    );
    item(
        &edit,
        "edit.pastePlain",
        "Вставить как plain text",
        Some((Modifiers::CONTROL | Modifiers::SHIFT, Code::KeyV)),
    );
    item(
        &edit,
        "edit.selectAll",
        "Выделить всё",
        Some((Modifiers::CONTROL, Code::KeyA)),
    );
    item(&edit, "edit.quickInsert", "Быстрая вставка блока", None);
    separator(&edit);
    item(
        &edit,
        "edit.find",
        "Найти",
        Some((Modifiers::CONTROL, Code::KeyF)),
    );
    item(
        &edit,
        "edit.findNext",
        "Найти следующее",
        Some((Modifiers::empty(), Code::F3)),
    );
    item(&edit, "edit.findPrevious", "Найти предыдущее", None);
    item(
        &edit,
        "edit.replace",
        "Заменить",
        Some((Modifiers::CONTROL, Code::KeyH)),
    );

    let paragraph = Submenu::new("Абзац", true);
    for level in 1..=6 {
        item(
            &paragraph,
            &format!("paragraph.h{level}"),
            &format!("Заголовок {level}"),
            None,
        );
    }
    item(&paragraph, "paragraph.paragraph", "Обычный текст", None);
    separator(&paragraph);
    item(&paragraph, "paragraph.quote", "Цитата", None);
    item(&paragraph, "paragraph.ul", "Маркированный список", None);
    item(&paragraph, "paragraph.ol", "Нумерованный список", None);
    item(&paragraph, "paragraph.task", "Список задач", None);

    let format = Submenu::new("Форматирование", true);
    item(
        &format,
        "format.bold",
        "Жирный",
        Some((Modifiers::CONTROL, Code::KeyB)),
    );
    item(
        &format,
        "format.italic",
        "Курсив",
        Some((Modifiers::CONTROL, Code::KeyI)),
    );
    item(
        &format,
        "format.underline",
        "Подчёркнутый",
        Some((Modifiers::CONTROL, Code::KeyU)),
    );
    item(&format, "format.strike", "Зачёркнутый", None);
    item(&format, "format.highlight", "Выделение", None);
    item(&format, "format.code", "Код", None);
    item(&format, "format.math", "Формула", None);
    item(&format, "format.superscript", "Верхний индекс", None);
    item(&format, "format.subscript", "Нижний индекс", None);
    item(&format, "format.link", "Ссылка", None);
    item(&format, "format.image", "Картинка", None);

    let table = Submenu::new("Таблица", true);
    item(&table, "table.insert", "Вставить таблицу", None);
    separator(&table);
    item(&table, "table.row.above", "Строка выше", None);
    item(&table, "table.row.below", "Строка ниже", None);
    item(&table, "table.row.delete", "Удалить строку", None);
    separator(&table);
    item(&table, "table.column.left", "Столбец слева", None);
    item(&table, "table.column.right", "Столбец справа", None);
    item(&table, "table.column.delete", "Удалить столбец", None);
    separator(&table);
    item(&table, "table.align", "Выравнивание столбца", None);

    let window = Submenu::new("Окно", true);
    item(&window, "window.minimize", "Свернуть", None);
    item(&window, "window.close", "Закрыть окно", None);

    let checks = Checks::new();
    let theme = Submenu::new("Тема", true);
    theme.append(&checks.light).expect("тема: светлая");
    theme.append(&checks.dark).expect("тема: тёмная");
    theme.append(&checks.system).expect("тема: системная");

    let view = Submenu::new("Просмотр", true);
    item(
        &view,
        "view.source",
        "Режим исходника",
        Some((Modifiers::CONTROL, Code::KeyE)),
    );
    view.append(&checks.tabs).expect("строка вкладок");
    item(&view, "view.outline", "Outline", None);

    let help = Submenu::new("Справка", true);
    item(&help, "help.about", "О программе", None);

    let items: [&dyn IsMenuItem; 9] = [
        &file, &edit, &paragraph, &format, &table, &window, &theme, &view, &help,
    ];
    menu.append_items(&items).expect("подменю");

    (menu, checks)
}
