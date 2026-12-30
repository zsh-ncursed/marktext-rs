//! Исполнение команд протокола: всё, что требует окна, диалогов и файловой системы.

use std::cell::{Cell, RefCell};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use gtk::prelude::*;
use tao::event_loop::EventLoopProxy;

use crate::UserEvent;
use mtx_ipc::{Command, Event, Kind, Reply};
use serde_json::{json, Value};
use wry::WebView;

use crate::{dialog, files, images, mark};

/// Состояние окна, доступное обработчикам команд.
pub struct Host {
    pub webview: Rc<RefCell<Option<WebView>>>,
    pub window: gtk::ApplicationWindow,
    /// Настройки (§4.9): полная схема, только отличия от умолчаний.
    settings: RefCell<crate::settings::Settings>,
    /// Отмечаемые пункты меню (темы/язык/вкладки): заменяются при пересборке.
    checks: RefCell<crate::menu::Checks>,
    /// Нативное меню окна: держим, чтобы `rebuild_menu` мог его разобрать.
    menu: RefCell<Option<muda::Menu>>,
    /// GTK-контейнер, в который меню укладывается (vbox окна).
    container_box: RefCell<Option<gtk::Box>>,
    /// Видна ли строка меню сейчас; Alt переключает (§7.1).
    menu_visible: Cell<bool>,
    /// Страница загрузилась и `window.__mtx_receive` уже определён.
    document_ready: Cell<bool>,
    queue: RefCell<Vec<String>>,
    proxy: EventLoopProxy<UserEvent>,
    /// Каталоги открытых документов: по ним `mtxfile://` решает, что можно отдать.
    /// `Arc<Mutex<_>>` нужен, чтобы тот же набор разделил handler кастомной схемы.
    roots: Arc<Mutex<images::Roots>>,
    /// Корень открытого проекта: `project.tree` не выпускает запросы за него.
    project: RefCell<Option<PathBuf>>,
    /// Флаг отмены текущего поиска по папке.
    search_cancel: RefCell<Option<Arc<AtomicBool>>>,
    /// Идентификатор окна tao: по нему цикл событий находит нужное окно (§4.5).
    window_id: tao::window::WindowId,
    /// Слот окна в сессии: у каждого окна свой снимок вкладок (§4.5).
    slot: usize,
}

impl Host {
    pub fn new(
        webview: Rc<RefCell<Option<WebView>>>,
        window: gtk::ApplicationWindow,
        proxy: EventLoopProxy<UserEvent>,
        checks: crate::menu::Checks,
        roots: Arc<Mutex<images::Roots>>,
        window_id: tao::window::WindowId,
        slot: usize,
    ) -> Self {
        let settings = crate::settings::load();
        checks.sync(
            Some(settings.get_str("theme")).as_deref(),
            Some(settings.get_bool("tabs")),
            Some(settings.get_str("language")).as_deref(),
        );
        Self {
            webview,
            window,
            settings: RefCell::new(settings),
            checks: RefCell::new(checks),
            menu: RefCell::new(None),
            container_box: RefCell::new(None),
            menu_visible: Cell::new(false),
            document_ready: Cell::new(false),
            queue: RefCell::new(Vec::new()),
            proxy,
            roots,
            project: RefCell::new(None),
            search_cancel: RefCell::new(None),
            window_id,
            slot,
        }
    }

    /// Регистрирует каталог документа, чтобы картинки рядом с ним открывались.
    pub fn register_document(&self, path: &Path) {
        if let Some(dir) = path.parent() {
            self.roots.lock().expect("roots").add(dir);
        }
    }

    /// Открывает пути вкладками. Общий вход для drag&drop, второго запуска
    /// и файлов из командной строки: у всех трёх одинаковые проверки и лог.
    pub fn open_paths(&self, paths: &[PathBuf], reason: &str) {
        self.open_paths_at(paths, reason, None);
    }

    /// То же, но с точкой сброса: по ней интерфейс открывает файл в той
    /// вкладке, на которую его бросили (FR-FILE-1).
    pub fn open_paths_at(&self, paths: &[PathBuf], reason: &str, at: Option<(i32, i32)>) {
        for (index, path) in paths.iter().enumerate() {
            if !path.is_file() {
                eprintln!("[doc] пропущен (не файл): {}", path.display());
                continue;
            }
            self.register_document(path);
            match files::read_document(path) {
                Ok(decoded) => {
                    eprintln!(
                        "[doc] открыт: {} ({} символов, {})",
                        path.display(),
                        decoded.text.chars().count(),
                        decoded.encoding.name()
                    );
                    let path_text = path.display().to_string();
                    // Точку сброса получает только первый файл: остальные
                    // из той же пачки становятся обычными вкладками.
                    let event = match at {
                        Some(point) if index == 0 => {
                            Event::document_dropped(&path_text, decoded.text, point)
                        }
                        _ => Event::document_opened_encoded(
                            &path_text,
                            decoded.text,
                            reason,
                            decoded.encoding.name(),
                            decoded.line_ending.as_str(),
                            decoded.bom,
                        ),
                    };
                    self.push(&event);
                }
                Err(error) => eprintln!("[doc] {}: {}", error.code, error.message),
            }
        }
    }

    /// Отправляет push-событие в интерфейс. Событие, отправленное до загрузки
    /// документа, ставится в очередь: скрипт в старом документе теряется вместе с ним.
    pub fn push(&self, event: &Event) -> bool {
        let payload = match serde_json::to_string(event) {
            Ok(payload) => payload,
            Err(error) => {
                eprintln!("[ipc] не удалось сериализовать событие: {error}");
                return false;
            }
        };

        // Страница ещё грузится: скрипт попал бы в документ, который вот-вот исчезнет.
        if !self.document_ready.get() {
            self.queue.borrow_mut().push(payload);
            return false;
        }
        if !self.queue.borrow().is_empty() {
            self.queue.borrow_mut().push(payload);
            self.flush_queue();
            return true;
        }
        self.deliver(&payload)
    }

    /// Документ загружен. Приёмник в интерфейсе появляется только после
    /// инициализации модулей, поэтому очередь (`Vec<(String, tries)>`) сбрасывается
    /// не сразу, а по мере доставки: `evaluate_script` выполняется в WebKit сразу,
    /// даже посреди загрузки документа кэш-источника.
    pub fn mark_document_ready(&self) {
        self.document_ready.set(true);
    }

    /// Страница начала загружаться заново: приёмник прошлого документа исчез
    /// вместе с ним, поэтому до нового `app.ready` считать интерфейс готовым
    /// нельзя — иначе окно будет ждать ответа от несуществующей страницы.
    pub fn reset_document_ready(&self) {
        self.document_ready.set(false);
    }

    /// Пробует доставить накопленные события. Недовезённое возвращается в очередь
    /// на следующий `push` или `flush`.
    pub fn flush_queue(&self) {
        let queued = std::mem::take(&mut *self.queue.borrow_mut());
        let mut deferred = Vec::new();
        for payload in queued {
            if !self.deliver(&payload) {
                deferred.push(payload);
            }
        }
        if !deferred.is_empty() {
            self.queue.borrow_mut().splice(0..0, deferred);
        }
    }

    /// Доставляет событие в уже загруженный документ; `false`, если UI его не принял.
    fn deliver(&self, payload: &str) -> bool {
        let delivered = self.evaluate(&format!(
            "window.__mtx_receive && typeof window.__mtx_receive({payload})"
        ));
        if !delivered {
            eprintln!("[ipc] приёмник не готов, событие отложено");
        }
        delivered
    }
    /// Выполняет JS в странице; ошибка только логируется.
    pub fn evaluate(&self, script: &str) -> bool {
        let webview = self.webview.borrow();
        let Some(webview) = webview.as_ref() else {
            return false;
        };
        if let Err(error) = webview.evaluate_script(script) {
            eprintln!("[ipc] не удалось выполнить скрипт: {error}");
            return false;
        }
        true
    }

    /// Заголовок окна по имени файла.
    pub fn set_title_from(&self, path: &Path) {
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.display().to_string());
        self.set_title(&name, false);
    }

    /// Заголовок окна из интерфейса: имя вкладки и признак правок.
    pub fn set_title(&self, name: &str, dirty: bool) {
        let dot = if dirty { " •" } else { "" };
        self.window.set_title(&format!("{name}{dot} — marktext-rs"));
    }

    /// Диалог «О программе» (§7.9) показывает интерфейс: версии и пути
    /// собирает `sys.diagnostics`, нативный AboutDialog не умеет кнопок
    /// «Открыть папку логов» и ссылок на репозиторий.
    fn about(&self) {
        self.push(&Event::command_execute("help.about"));
    }

    /// Три варианта закрытия вкладки с несохранёнными правками (§4.5).
    fn close_decision(&self, message: &str) -> Reply {
        let dialog = gtk::MessageDialog::new(
            Some(&self.window),
            gtk::DialogFlags::MODAL,
            gtk::MessageType::Question,
            gtk::ButtonsType::None,
            message,
        );
        dialog.add_button("Отмена", gtk::ResponseType::Cancel);
        dialog.add_button("Не сохранять", gtk::ResponseType::Reject);
        dialog.add_button("Сохранить", gtk::ResponseType::Accept);
        let response = dialog.run();
        dialog.close();
        let choice = match response {
            gtk::ResponseType::Accept => "save",
            gtk::ResponseType::Reject => "discard",
            _ => "cancel",
        };
        Reply::ok(0, json!({ "choice": choice }))
    }

    /// Прикрепляет построенное меню к GTK-окну и запоминает контейнер для
    /// пересборки. Вызывается после того, как vbox окна создан (§7.1).
    pub fn attach_menu(&self, menu: muda::Menu, container: &gtk::Box) {
        menu.init_for_gtk_window(&self.window, Some(container))
            .expect("строка меню GTK");
        *self.container_box.borrow_mut() = Some(container.clone());
        // По умолчанию строка меню скрыта — Alt показывает/прячет её (§7.1).
        let _ = menu.hide_for_gtk_window(&self.window);
        self.menu_visible.set(false);
        *self.menu.borrow_mut() = Some(menu);
    }

    /// Alt: показать/скрыть строку нативного меню (§7.1).
    pub fn toggle_menu_bar(&self) {
        let guard = self.menu.borrow();
        let Some(menu) = guard.as_ref() else { return };
        let visible = menu.is_visible_on_gtk_window(&self.window);
        let result = if visible {
            menu.hide_for_gtk_window(&self.window)
        } else {
            menu.show_for_gtk_window(&self.window)
        };
        if result.is_ok() {
            self.menu_visible.set(!visible);
        }
    }

    /// Пересобирает нативное меню на новом языке (§4.11): тексты пунктов
    /// задаются при создании, поэтому старое меню разбирается и строится
    /// заново. Страницу переводит интерфейс по `applyLocale`.
    pub fn rebuild_menu(&self, language: &str) {
        let (new_menu, new_checks) = crate::menu::build(language, &crate::keybindings::load());
        let (theme, tabs) = {
            let settings = self.settings.borrow();
            (
                Some(settings.get_str("theme")),
                Some(settings.get_bool("tabs")),
            )
        };
        new_checks.sync(theme.as_deref(), tabs, Some(language));
        if let Some(old) = self.menu.borrow_mut().take() {
            let _ = old.remove_for_gtk_window(&self.window);
        }
        if let Some(container) = self.container_box.borrow().as_ref() {
            new_menu
                .init_for_gtk_window(&self.window, Some(container))
                .expect("пересборка меню GTK");
        }
        // Смена языка не отменяет Alt-скрытие: если строка была спрятана,
        // пересобранное меню прячем снова.
        if !self.menu_visible.get() {
            let _ = new_menu.hide_for_gtk_window(&self.window);
        }
        *self.checks.borrow_mut() = new_checks;
        *self.menu.borrow_mut() = Some(new_menu);
    }

    /// Команда нативного меню или акселератора.
    pub fn dispatch(&self, id: &str) {
        match id {
            "help.about" => self.about(),
            "window.minimize" => self.window.iconify(),
            id if id.starts_with("theme.") => {
                self.checks.borrow().select_theme(id);
                self.push(&Event::command_execute(id));
            }
            id if id.starts_with("language.") => {
                let code = &id["language.".len()..];
                self.rebuild_menu(code);
                self.push(&Event::command_execute(id));
            }
            "view.tabs" => {
                let visible = self.checks.borrow().toggle_tabs();
                self.set_prefs_tabs(visible);
                self.push(&Event::command_execute(id));
            }
            "window.toggleMaximize" => {
                if self.window.is_maximized() {
                    self.window.unmaximize();
                } else {
                    self.window.maximize();
                }
            }
            // Всё, что меняет буфер или вкладки, исполняет интерфейс.
            other => {
                self.push(&Event::command_execute(other));
            }
        }
    }

    /// Опции разбора документа (§4.1.3) из действующих настроек: расширения
    /// Mark Text включаются и выключаются теми же ключами, что показывает
    /// окно настроек.
    fn document_options(&self) -> mtx_markdown::ParseOptions {
        let settings = self.settings.borrow();
        let mut options = mtx_markdown::ParseOptions::marktext();
        let ext = &mut options.extensions;
        ext.tex_math_dollars = settings.get_bool("texMathDollars");
        ext.tex_math_gfm = settings.get_bool("texMathGFM");
        ext.tex_math_single_backslash = settings.get_bool("texMathSingleBackslash");
        ext.tex_math_double_backslash = settings.get_bool("texMathDoubleBackslash");
        ext.github_alerts = settings.get_bool("githubAlerts");
        ext.super_sub_script = settings.get_bool("superSubScript");
        ext.highlight = settings.get_bool("highlightSyntax");
        ext.inline_diff = settings.get_bool("inlineDiff");
        options
    }

    /// Импорт из Mark Text (§6.3, A7): настройки, клавиши и восстановленные
    /// вкладки. Итог отдаётся интерфейсу тостом; каталога нет — код ошибки.
    fn import_mark_text(&self) -> Reply {
        let mut settings = self.settings.borrow_mut();
        let Some(report) = crate::import::import(&mut settings) else {
            return Reply::err(0, "NO_MARKTEXT", "каталог Mark Text не найден");
        };
        crate::settings::save(&settings);
        eprintln!(
            "[import] настроек {}, клавиш {}, вкладок {}",
            report.preferences, report.keybindings, report.recovered
        );
        Reply::ok(0, report.to_json())
    }

    fn set_prefs_tabs(&self, visible: bool) {
        let mut settings = self.settings.borrow_mut();
        let _ = settings.set("tabs", json!(visible));
        crate::settings::save(&settings);
    }

    /// Окно закрывают: даём интерфейсу проверить несохранённые вкладки.
    /// `false` — закрываться нужно сразу, не дожидаясь ответа интерфейса.
    pub fn request_close(&self) -> bool {
        if !self.document_ready.get() {
            return false;
        }
        // Недоставленные события означают, что приёмника в странице нет: ответа
        // на `app.closeRequested` не будет, и окно осталось бы «живым», но
        // незакрываемым (помогает только kill).
        if !self.queue.borrow().is_empty() {
            eprintln!("[ipc] приёмник недоступен, окно закрывается без интерфейса");
            return false;
        }
        self.push(&Event::command_execute("app.closeRequested"))
    }

    /// Открывает файл, выбранный пользователем, и возвращает его содержимое.
    fn open(&self) -> Reply {
        let Some(path) = dialog::pick_open(self.window.upcast_ref()) else {
            return Reply::err(0, "CANCELLED", "диалог закрыт без выбора");
        };
        self.read_document(&path)
    }

    /// Читает документ по пути: общий путь для диалога, дерева и quick open.
    /// В ответе — кодировка, переводы строк и BOM, чтобы сохранить их при записи.
    fn read_document(&self, path: &Path) -> Reply {
        match files::read_document(path) {
            Ok(decoded) => {
                mark("doc-opened");
                self.register_document(path);
                self.set_title_from(path);
                Reply::ok(
                    0,
                    json!({
                        "path": path.display().to_string(),
                        "text": decoded.text,
                        "encoding": decoded.encoding.name(),
                        "lineEnding": decoded.line_ending.as_str(),
                        "bom": decoded.bom,
                    }),
                )
            }
            Err(error) => Reply::err(0, error.code, error.message),
        }
    }

    fn write(&self, path: PathBuf, text: &str) -> Reply {
        self.write_with(&path, text, None, None, false)
    }

    /// Пишет документ в заданной кодировке и с заданными переводами строк (FR-FILE-4/5).
    fn write_with(
        &self,
        path: &Path,
        text: &str,
        encoding: Option<&str>,
        line_ending: Option<&str>,
        bom: bool,
    ) -> Reply {
        let encoding = match encoding {
            Some(name) => match crate::encoding::TextEncoding::from_name(name) {
                Some(value) => value,
                None => {
                    return Reply::err(0, "BAD_ENCODING", format!("неизвестная кодировка: {name}"))
                }
            },
            None => crate::encoding::TextEncoding::Utf8,
        };
        let ending = match line_ending {
            Some(name) => match crate::encoding::LineEnding::from_str(name) {
                Some(value) => value,
                None => {
                    return Reply::err(
                        0,
                        "BAD_LINE_ENDING",
                        format!("неизвестный перевод строк: {name}"),
                    )
                }
            },
            None => crate::encoding::LineEnding::Lf,
        };
        match files::write_document(path, text, encoding, ending, bom) {
            Ok(lost) => {
                mark("doc-saved");
                self.register_document(path);
                self.set_title_from(path);
                Reply::ok(
                    0,
                    json!({ "path": path.display().to_string(), "lost": lost }),
                )
            }
            Err(error) => Reply::err(0, error.code, error.message),
        }
    }

    /// Экспорт в самостоятельный HTML (§4.8): страницу собирает `mtx-export`,
    /// ядро только спрашивает путь и пишет файл. `plain` — без стилизации.
    fn export_html(
        &self,
        text: &str,
        source: Option<&str>,
        theme: Option<&str>,
        plain: bool,
    ) -> Reply {
        let page = mtx_export::export_with_options(
            text,
            source,
            mtx_export::Theme::from_preference(theme),
            plain,
            &self.document_options(),
        );
        let suggested = mtx_export::html_file_name(source);
        let Some(path) = dialog::pick_save_html(self.window.upcast_ref(), Some(&suggested)) else {
            return Reply::err(0, "CANCELLED", "диалог закрыт без выбора");
        };
        match files::write_atomic(&path, &page) {
            Ok(()) => {
                eprintln!("[export] {}", path.display());
                Reply::ok(0, json!({ "path": path.display().to_string() }))
            }
            Err(error) => Reply::err(0, error.code, error.message),
        }
    }

    /// Системный диалог печати (§7.12): печатает текущую страницу окна через
    /// WebKitGTK. Диалог сам даёт предпросмотр и «печать в файл» (PDF).
    fn print_dialog(&self) -> Reply {
        let webview = self.webview.borrow();
        let Some(webview) = webview.as_ref() else {
            return Reply::err(0, "NO_WEBVIEW", "страница ещё не готова");
        };
        if webview.print().is_err() {
            return Reply::err(0, "PRINT", "не удалось открыть диалог печати");
        }
        Reply::ok(0, json!({}))
    }

    /// Экспорт в PDF (§4.8): страницу печатает WebKit в выбранный файл.
    /// Параметры диалога §7.7 (страница, ориентация, поля) — опциональные.
    fn export_pdf(
        &self,
        text: &str,
        source: Option<&str>,
        theme: Option<&str>,
        page_size: Option<&str>,
        orientation: Option<&str>,
        margin_mm: Option<u32>,
    ) -> Reply {
        let page = mtx_export::export_with_options(
            text,
            source,
            mtx_export::Theme::from_preference(theme),
            false,
            &self.document_options(),
        );
        let options = crate::pdf::PdfOptions {
            page_size: match page_size {
                Some("letter") => crate::pdf::PageSize::Letter,
                _ => crate::pdf::PageSize::A4,
            },
            orientation: match orientation {
                Some("landscape") => gtk::PageOrientation::Landscape,
                _ => gtk::PageOrientation::Portrait,
            },
            margin_mm: margin_mm.map(|millimetres| millimetres as f64),
        };
        let suggested = mtx_export::pdf_file_name(source);
        let Some(path) = dialog::pick_save_pdf(self.window.upcast_ref(), Some(&suggested)) else {
            return Reply::err(0, "CANCELLED", "диалог закрыт без выбора");
        };
        match crate::pdf::html_to_pdf(&page, &path, &options) {
            Ok(()) => {
                eprintln!("[export] {}", path.display());
                Reply::ok(0, json!({ "path": path.display().to_string() }))
            }
            Err(message) => Reply::err(0, "PDF", message),
        }
    }

    /// Растровый экспорт PNG/JPEG (§4.8, P1): страницу рисует движок WebView
    /// в отдельном окне, файл пишется в выбранный путь.
    fn export_image(
        &self,
        text: &str,
        source: Option<&str>,
        theme: Option<&str>,
        format: &str,
    ) -> Reply {
        let page = mtx_export::export_with_options(
            text,
            source,
            mtx_export::Theme::from_preference(theme),
            false,
            &self.document_options(),
        );
        let format = crate::snapshot::ImageFormat::from_name(format);
        let suggested = mtx_export::file_name_for(source, format.extension());
        let jpeg = format == crate::snapshot::ImageFormat::Jpeg;
        let Some(path) = dialog::pick_save_image(self.window.upcast_ref(), Some(&suggested), jpeg)
        else {
            return Reply::err(0, "CANCELLED", "диалог закрыт без выбора");
        };
        match crate::snapshot::html_to_image(&page, &path, format) {
            Ok(()) => {
                eprintln!("[export] {}", path.display());
                Reply::ok(0, json!({ "path": path.display().to_string() }))
            }
            Err(message) => Reply::err(0, "SNAPSHOT", message),
        }
    }

    /// Экспорт через внешний pandoc (§4.8, P1): без программы — понятная ошибка.
    fn export_pandoc(&self, text: &str, source: Option<&str>, format: &str) -> Reply {
        let Some(def) = crate::pandoc::find(format) else {
            return Reply::err(0, "BAD_FORMAT", format!("неизвестный формат: {format}"));
        };
        if !crate::pandoc::available() {
            return Reply::err(0, "NO_PANDOC", "pandoc не найден в PATH");
        }
        let suggested = mtx_export::file_name_for(source, def.extension);
        let Some(path) = dialog::pick_save_document(
            self.window.upcast_ref(),
            &format!("Экспорт в {}", def.title),
            def.title,
            def.extension,
            Some(&suggested),
        ) else {
            return Reply::err(0, "CANCELLED", "диалог закрыт без выбора");
        };
        match crate::pandoc::convert(text, format, &path) {
            Ok(()) => {
                eprintln!("[export] {}", path.display());
                Reply::ok(0, json!({ "path": path.display().to_string() }))
            }
            Err(message) => Reply::err(0, "PANDOC", message),
        }
    }

    /// Записи одного каталога в виде, который рисует дерево интерфейса.
    fn entries(root: &Path, rel: &str, options: &mtx_search::TreeOptions) -> Result<Value, Reply> {
        let entries = mtx_search::list_dir(root, rel, options).map_err(|error| {
            Reply::err(0, "TREE", format!("{}: {error}", root.join(rel).display()))
        })?;
        let items: Vec<Value> = entries
            .iter()
            .map(|entry| {
                json!({
                    "name": entry.name,
                    "path": entry.path,
                    "dir": entry.is_dir,
                    "modified": entry.modified,
                    "created": entry.created,
                })
            })
            .collect();
        Ok(json!({ "entries": items }))
    }

    /// Настройки дерева из предпочтений: сортировка и исключения (§4.6).
    fn tree_options(&self, show_hidden: bool) -> mtx_search::TreeOptions {
        let settings = self.settings.borrow();
        mtx_search::TreeOptions {
            show_hidden,
            sort_by: mtx_search::SortBy::parse(&settings.get_str("fileSortBy")),
            sort_desc: settings.get_str("fileSortOrder") == "desc",
            exclusions: settings.get_strings("treePathExcludePatterns"),
        }
    }

    /// Диалог выбора папки проекта (§4.6): корень и его первый уровень.
    fn project_open(&self) -> Reply {
        let Some(root) = dialog::pick_folder(self.window.upcast_ref()) else {
            return Reply::err(0, "CANCELLED", "диалог закрыт без выбора");
        };
        *self.project.borrow_mut() = Some(root.clone());
        let options = self.tree_options(false);
        let mut payload = match Self::entries(&root, "", &options) {
            Ok(payload) => payload,
            Err(reply) => return reply,
        };
        payload["root"] = json!(root.display().to_string());
        Reply::ok(0, payload)
    }

    /// Содержимое одного каталога: дерево раскрывается по уровням.
    fn project_tree(
        &self,
        root: &str,
        rel: &str,
        show_hidden: bool,
        sort_by: &str,
        sort_desc: bool,
        exclusions: &[String],
    ) -> Reply {
        let root = PathBuf::from(root);
        if !root.is_dir() {
            return Reply::err(0, "PROJECT", format!("не каталог: {}", root.display()));
        }
        *self.project.borrow_mut() = Some(root.clone());
        // Параметры запроса важнее сохранённых: интерфейс присылает их сам.
        let mut options = self.tree_options(show_hidden);
        options.sort_by = mtx_search::SortBy::parse(sort_by);
        options.sort_desc = sort_desc;
        if !exclusions.is_empty() {
            options.exclusions = exclusions.to_vec();
        }
        match Self::entries(&root, rel, &options) {
            Ok(payload) => Reply::ok(0, payload),
            Err(reply) => reply,
        }
    }

    /// Плоский список файлов для quick open (FR-SEARCH-3).
    fn project_files(&self, root: &str, limit: usize) -> Reply {
        let root = PathBuf::from(root);
        if !root.is_dir() {
            return Reply::err(0, "PROJECT", format!("не каталог: {}", root.display()));
        }
        let limit = limit.clamp(1, 20_000);
        let files = mtx_search::collect_files(&root, &mtx_search::SearchOptions::default(), limit);
        Reply::ok(0, json!({ "files": files }))
    }

    /// Запускает поиск в фоновой нити: обход большого проекта не должен
    /// останавливать интерфейс. Результаты приходят событиями.
    fn start_search(
        &self,
        root: PathBuf,
        query: mtx_search::SearchQuery,
        options: mtx_search::SearchOptions,
    ) -> Reply {
        if !root.is_dir() {
            return Reply::err(0, "PROJECT", format!("не каталог: {}", root.display()));
        }
        // Предыдущий обход останавливаем: одновременно нужен только один.
        if let Some(flag) = self.search_cancel.borrow().as_ref() {
            flag.store(true, Ordering::Relaxed);
        }
        let cancel = Arc::new(AtomicBool::new(false));
        *self.search_cancel.borrow_mut() = Some(Arc::clone(&cancel));
        let proxy = self.proxy.clone();
        let window_id = self.window_id;
        std::thread::spawn(move || run_search(proxy, window_id, root, query, options, cancel));
        Reply::ok(0, json!({ "started": true }))
    }

    /// Один разобранный запрос → один ответ. `id` подставляется здесь же.
    pub fn handle(&self, command: Command) -> Reply {
        let id = command.id;
        let mut reply = match command.kind {
            Kind::AppReady { renderer_ms } => {
                mark("app-ready");
                eprintln!("[boot] renderer-ready {renderer_ms}");
                // Приёмник в интерфейсе уже стоит: отдаём открытый файл и команды.
                self.flush_queue();
                Reply::ok(id, json!({ "editorReady": true }))
            }
            Kind::AppLanguageReady { renderer_ms } => {
                mark("language-ready");
                eprintln!("[boot] language-ready {renderer_ms}");
                Reply::ok(id, json!({ "languageReady": true }))
            }
            Kind::AppPing => Reply::ok(
                id,
                json!({ "pong": true, "version": env!("CARGO_PKG_VERSION") }),
            ),
            Kind::DocOpen => self.open(),
            Kind::DocOpenPath { path } => self.read_document(Path::new(&path)),
            Kind::DocSaveAs { text } => {
                let suggested = self.window.title();
                let name = suggested
                    .as_deref()
                    .and_then(|title| title.split(" — ").next());
                match dialog::pick_save(self.window.upcast_ref(), name) {
                    Some(path) => self.write(path, &text),
                    None => Reply::err(id, "CANCELLED", "диалог закрыт без выбора"),
                }
            }
            Kind::DocSave {
                path,
                text,
                encoding,
                line_ending,
                bom,
            } => self.write_with(
                Path::new(&path),
                &text,
                encoding.as_deref(),
                line_ending.as_deref(),
                bom,
            ),
            Kind::DocRename { path, name } => {
                let source = PathBuf::from(path);
                match files::rename(&source, &name) {
                    Ok(target) => {
                        self.register_document(&target);
                        self.set_title_from(&target);
                        Reply::ok(id, json!({ "path": target.display().to_string() }))
                    }
                    Err(error) => Reply::err(id, error.code, error.message),
                }
            }
            Kind::FileReveal { path } => match files::reveal(Path::new(&path)) {
                Ok(()) => Reply::ok(id, json!({ "revealed": path })),
                Err(error) => Reply::err(id, error.code, error.message),
            },
            Kind::FileTrash { path } => match files::trash(Path::new(&path)) {
                Ok(()) => Reply::ok(id, json!({ "trashed": path })),
                Err(error) => Reply::err(id, error.code, error.message),
            },
            Kind::RecentList => Reply::ok(id, json!({ "items": crate::recent::load_recent() })),
            Kind::RecentAdd { path } => {
                let items = crate::recent::remember_recent(&path);
                Reply::ok(id, json!({ "items": items }))
            }
            Kind::DocStamp { path } => match crate::recent::stamp(Path::new(&path)) {
                Some(stamp) => Reply::ok(
                    id,
                    json!({
                        "len": stamp.len,
                        "modified": stamp.modified.and_then(|time| time
                            .duration_since(std::time::UNIX_EPOCH)
                            .ok())
                            .map(|duration| duration.as_millis() as u64),
                    }),
                ),
                None => Reply::err(id, "NOT_FOUND", format!("{path} не существует")),
            },
            Kind::FileMove { path, target_dir } => {
                match files::move_to(Path::new(&path), Path::new(&target_dir)) {
                    Ok(target) => Reply::ok(id, json!({ "path": target.display().to_string() })),
                    Err(error) => Reply::err(id, error.code, error.message),
                }
            }
            Kind::OpenUrl { url } => match files::open_url(&url) {
                Ok(()) => Reply::ok(id, json!({ "opened": url })),
                Err(error) => Reply::err(id, error.code, error.message),
            },
            Kind::ImgPick => match crate::dialog::pick_image(self.window.upcast_ref()) {
                Some(path) => Reply::ok(id, json!({ "path": path.display().to_string() })),
                None => Reply::err(id, "CANCELLED", "диалог закрыт без выбора"),
            },
            Kind::WindowTitle { name, dirty } => {
                self.set_title(&name, dirty);
                Reply::ok(id, json!({ "title": name }))
            }
            Kind::AppQuit => {
                // Штатный выход: снимок больше не нужен.
                crate::session::clear_all();
                let _ = self.proxy.send_event(crate::UserEvent::Quit);
                Reply::ok(id, json!({}))
            }
            Kind::WindowNew { paths } => {
                let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
                let _ = self.proxy.send_event(crate::UserEvent::NewWindow(paths));
                Reply::ok(id, json!({ "opened": true }))
            }
            Kind::WindowClose => {
                let _ = self
                    .proxy
                    .send_event(crate::UserEvent::CloseWindow(self.window_id));
                Reply::ok(id, json!({ "closing": true }))
            }
            Kind::CloseDecision { message } => self.close_decision(&message),
            Kind::UiPrefsGet => Reply::ok(id, self.settings.borrow().snapshot()),
            Kind::SettingsSet { patch } => {
                let mut settings = self.settings.borrow_mut();
                let rejected = settings.patch(&patch);
                crate::settings::save(&settings);
                Reply::ok(id, json!({ "rejected": rejected }))
            }
            Kind::SettingsReset => {
                let mut settings = self.settings.borrow_mut();
                settings.reset();
                crate::settings::save(&settings);
                Reply::ok(id, settings.snapshot())
            }
            Kind::SettingsSchema => Reply::ok(id, crate::settings::Settings::schema_json()),
            Kind::SettingsImport => self.import_mark_text(),
            Kind::KeymapGet => Reply::ok(id, crate::keybindings::load().to_value()),
            Kind::SpellCheck { text, language } => {
                Reply::ok(id, crate::spell::check(&language, &text))
            }
            Kind::SpellAdd { word, language } => Reply::ok(id, crate::spell::add(&language, &word)),
            Kind::UiLog { message } => {
                if std::env::var_os("MTX_TRACE").is_some() {
                    eprintln!("[ui] {message}");
                }
                Reply::ok(id, json!({}))
            }
            Kind::MarkdownToHtml { text } => {
                let html = mtx_markdown::to_html_document(&text, &self.document_options());
                Reply::ok(id, json!({ "html": html }))
            }
            Kind::ExportHtml {
                text,
                source,
                theme,
                plain,
            } => self.export_html(&text, source.as_deref(), theme.as_deref(), plain),
            Kind::PdfExport {
                text,
                source,
                theme,
                page_size,
                orientation,
                margin_mm,
            } => self.export_pdf(
                &text,
                source.as_deref(),
                theme.as_deref(),
                page_size.as_deref(),
                orientation.as_deref(),
                margin_mm,
            ),
            Kind::Print => self.print_dialog(),
            Kind::ImageExport {
                text,
                source,
                theme,
                format,
            } => self.export_image(&text, source.as_deref(), theme.as_deref(), &format),
            Kind::PandocExport {
                text,
                source,
                format,
            } => self.export_pandoc(&text, source.as_deref(), &format),
            Kind::PandocCatalog => Reply::ok(id, crate::pandoc::catalog()),
            Kind::ProjectOpen => self.project_open(),
            Kind::ProjectTree {
                root,
                path,
                show_hidden,
                sort_by,
                sort_desc,
                exclusions,
            } => self.project_tree(&root, &path, show_hidden, &sort_by, sort_desc, &exclusions),
            Kind::FileCreate { path } => match files::create_file(Path::new(&path)) {
                Ok(()) => Reply::ok(id, json!({ "path": path })),
                Err(error) => Reply::err(id, error.code, error.message),
            },
            Kind::FileCreateDir { path } => match files::create_dir(Path::new(&path)) {
                Ok(()) => Reply::ok(id, json!({ "path": path })),
                Err(error) => Reply::err(id, error.code, error.message),
            },
            Kind::ProjectFiles { root, limit } => self.project_files(&root, limit),
            Kind::SearchStart {
                root,
                text,
                case_sensitive,
                whole_word,
                include_hidden,
                respect_ignore,
                follow_symlinks,
                max_file_size,
                exclusions,
            } => self.start_search(
                PathBuf::from(root),
                mtx_search::SearchQuery {
                    text,
                    case_sensitive,
                    whole_word,
                },
                mtx_search::SearchOptions {
                    max_file_size,
                    include_hidden,
                    respect_ignore,
                    follow_symlinks,
                    exclusions,
                },
            ),
            Kind::SearchCancel => {
                if let Some(flag) = self.search_cancel.borrow().as_ref() {
                    flag.store(true, Ordering::Relaxed);
                }
                Reply::ok(id, json!({}))
            }
            Kind::SessionSave { payload } => match crate::session::save_slot(self.slot, &payload) {
                Ok(()) => Reply::ok(id, json!({})),
                Err(reply) => reply,
            },
            // Диагностика «О программе» (§7.9): версии, движок WebView,
            // активная тема, пути настроек. Журнал у приложения — stderr
            // (systemd-journald при запуске из .desktop), отдельного каталога
            // логов нет, поэтому UI показывает путь конфигурации.
            Kind::SysDiagnostics => {
                // «Mozilla/5.0 … WebKitGTK/2.48.1 …» — тип движка и его версия
                // одной строкой; user agent доступен только у живого WebView.
                let engine = self
                    .webview
                    .borrow()
                    .as_ref()
                    .and_then(|view| {
                        use wry::WebViewExtUnix as _;
                        view.webview().settings().and_then(|settings| {
                            // Свойство вместо SettingsExt::user_agent: тот
                            // же GString без доптрейта.
                            settings.property::<Option<String>>("user-agent")
                        })
                    })
                    .unwrap_or_else(|| wry::webview_version().unwrap_or_default());
                Reply::ok(
                    id,
                    json!({
                        "appVersion": env!("CARGO_PKG_VERSION"),
                        "coreVersion": env!("CARGO_PKG_VERSION"),
                        "os": format!("{} {}", std::env::consts::OS, std::env::consts::ARCH),
                        "engine": engine,
                        "engineVersion": wry::webview_version().unwrap_or_default(),
                        "ipcSchema": mtx_ipc::SCHEMA_VERSION,
                        "theme": self.settings.borrow().get_str("theme"),
                        "language": self.settings.borrow().get_str("language"),
                        "configPath": crate::geometry::path()
                            .map(|path| {
                                path.with_file_name("preferences.json")
                                    .display()
                                    .to_string()
                            })
                            .unwrap_or_default(),
                        "repository": "https://github.com/zsh-ncursed/marktext-rs",
                    }),
                )
            }
            Kind::CommandsCatalog => {
                let language =
                    crate::locales::normalize(Some(&self.settings.borrow().get_str("language")));
                Reply::ok(
                    id,
                    crate::commands::catalog(language, &crate::keybindings::load()),
                )
            }
            Kind::LocaleCatalog { language } => {
                // ui.locale без языка отдаёт каталог текущей локали — UI узнаёт
                // её и сам решает, менять ли тексты.
                let current =
                    crate::locales::normalize(Some(&self.settings.borrow().get_str("language")));
                let requested = language
                    .as_deref()
                    .map(|code| crate::locales::normalize(Some(code)));
                let language = requested.unwrap_or(current);
                let strings = crate::locales::ui_catalog(language);
                Reply::ok(id, json!({ "language": language, "strings": strings }))
            }
            Kind::ThemeList => {
                let themes: Vec<Value> = crate::themes::THEMES
                    .iter()
                    .map(|theme| {
                        json!({ "id": theme.id, "name": theme.name, "kind": theme.kind, "title": theme.title })
                    })
                    .collect();
                Reply::ok(id, json!({ "themes": themes }))
            }
            Kind::CommandRun { id: command } => {
                // Тот же путь, что и у меню: часть команд исполняет ядро,
                // остальные уходят интерфейсу событием `command.execute`.
                self.dispatch(&command);
                Reply::ok(id, json!({ "id": command }))
            }
            Kind::BenchReport { payload } => {
                // Результат замеров печатается одной строкой, чтобы его можно было
                // вычитать из stdout и разобрать в scripts/bench.sh.
                println!(
                    "[bench] {}",
                    serde_json::to_string(&payload).unwrap_or_default()
                );
                use std::io::Write;
                let _ = std::io::stdout().flush();
                // Отчёт приходит один раз: в режиме замеров больше ждать нечего.
                std::process::exit(0);
            }
        };
        reply.id = id;
        reply
    }
}

/// Сколько файлов с совпадениями отдаём одним событием: реже дёргаем WebView.
const SEARCH_BATCH_FILES: usize = 16;

fn flush_search(
    proxy: &EventLoopProxy<UserEvent>,
    window_id: tao::window::WindowId,
    batch: &mut Vec<mtx_ipc::FileHits>,
) {
    if batch.is_empty() {
        return;
    }
    let _ = proxy.send_event(UserEvent::Push(window_id, Event::search_results(batch)));
    batch.clear();
}

/// Тело фонового поиска: обход идёт в отдельной нити, наружу — только события.
fn run_search(
    proxy: EventLoopProxy<UserEvent>,
    window_id: tao::window::WindowId,
    root: PathBuf,
    query: mtx_search::SearchQuery,
    options: mtx_search::SearchOptions,
    cancel: Arc<AtomicBool>,
) {
    let mut batch: Vec<mtx_ipc::FileHits> = Vec::new();
    let summary = mtx_search::search(&root, &query, &options, &cancel, |file| {
        batch.push(mtx_ipc::FileHits {
            path: file.path,
            hits: file
                .hits
                .into_iter()
                .map(|hit| mtx_ipc::Hit {
                    line: hit.line,
                    column: hit.column,
                    text: hit.text,
                })
                .collect(),
        });
        if batch.len() >= SEARCH_BATCH_FILES {
            flush_search(&proxy, window_id, &mut batch);
        }
        true
    });
    flush_search(&proxy, window_id, &mut batch);
    let _ = proxy.send_event(UserEvent::Push(
        window_id,
        Event::search_done(mtx_ipc::SearchSummary {
            scanned: summary.scanned,
            matched: summary.matched,
            hits: summary.hits,
            cancelled: summary.cancelled,
        }),
    ));
}
