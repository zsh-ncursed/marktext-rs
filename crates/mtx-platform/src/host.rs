//! Исполнение команд протокола: всё, что требует окна, диалогов и файловой системы.

use std::cell::{Cell, RefCell};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::{Arc, Mutex};

use gtk::prelude::*;
use tao::event_loop::EventLoopProxy;

use crate::UserEvent;
use mtx_ipc::{Command, Event, Kind, Reply};
use serde_json::json;
use wry::WebView;

use crate::{dialog, files, images, mark};

/// Состояние окна, доступное обработчикам команд.
pub struct Host {
    pub webview: Rc<RefCell<Option<WebView>>>,
    pub window: gtk::ApplicationWindow,
    prefs: RefCell<crate::state::Prefs>,
    checks: crate::menu::Checks,
    /// Страница загрузилась и `window.__mtx_receive` уже определён.
    document_ready: Cell<bool>,
    queue: RefCell<Vec<String>>,
    proxy: EventLoopProxy<UserEvent>,
    /// Каталоги открытых документов: по ним `mtxfile://` решает, что можно отдать.
    /// `Arc<Mutex<_>>` нужен, чтобы тот же набор разделил handler кастомной схемы.
    roots: Arc<Mutex<images::Roots>>,
}

impl Host {
    pub fn new(
        webview: Rc<RefCell<Option<WebView>>>,
        window: gtk::ApplicationWindow,
        proxy: EventLoopProxy<UserEvent>,
        checks: crate::menu::Checks,
        roots: Arc<Mutex<images::Roots>>,
    ) -> Self {
        let prefs = crate::state::load();
        checks.sync(prefs.theme.as_deref(), prefs.tabs);
        Self {
            webview,
            window,
            prefs: RefCell::new(prefs),
            checks,
            document_ready: Cell::new(false),
            queue: RefCell::new(Vec::new()),
            proxy,
            roots,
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
            match files::read_text(path) {
                Ok(text) => {
                    eprintln!(
                        "[doc] открыт: {} ({} символов)",
                        path.display(),
                        text.chars().count()
                    );
                    let path_text = path.display().to_string();
                    // Точку сброса получает только первый файл: остальные
                    // из той же пачки становятся обычными вкладками.
                    let event = match at {
                        Some(point) if index == 0 => {
                            Event::document_dropped(&path_text, text, point)
                        }
                        _ => Event::document_opened(&path_text, text, reason),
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

    /// Диалог «О программе».
    fn about(&self) {
        let dialog = gtk::AboutDialog::new();
        dialog.set_program_name("marktext-rs");
        dialog.set_version(Some(env!("CARGO_PKG_VERSION")));
        dialog.set_comments(Some(
            "Редактор Markdown: ядро на Rust, интерфейс на TypeScript в системном WebView.",
        ));
        dialog.set_license_type(gtk::License::MitX11);
        dialog.set_transient_for(Some(&self.window));
        dialog.run();
        dialog.close();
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

    /// Команда нативного меню или акселератора.
    pub fn dispatch(&self, id: &str) {
        match id {
            "help.about" => self.about(),
            "window.minimize" => self.window.iconify(),
            "theme.light" | "theme.dark" | "theme.system" => {
                self.checks.select_theme(id);
                self.push(&Event::command_execute(id));
            }
            "view.tabs" => {
                let visible = self.checks.toggle_tabs();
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

    fn set_prefs_tabs(&self, visible: bool) {
        let mut prefs = self.prefs.borrow_mut();
        prefs.tabs = Some(visible);
        crate::state::save(&prefs);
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
        match files::read_text(&path) {
            Ok(text) => {
                mark("doc-opened");
                self.register_document(&path);
                self.set_title_from(&path);
                Reply::ok(
                    0,
                    json!({ "path": path.display().to_string(), "text": text }),
                )
            }
            Err(error) => Reply::err(0, error.code, error.message),
        }
    }

    fn write(&self, path: PathBuf, text: &str) -> Reply {
        match files::write_atomic(&path, text) {
            Ok(()) => {
                mark("doc-saved");
                self.register_document(&path);
                self.set_title_from(&path);
                Reply::ok(0, json!({ "path": path.display().to_string() }))
            }
            Err(error) => Reply::err(0, error.code, error.message),
        }
    }

    /// Экспорт в самостоятельный HTML (§4.8): страницу собирает `mtx-export`,
    /// ядро только спрашивает путь и пишет файл.
    fn export_html(&self, text: &str, source: Option<&str>, theme: Option<&str>) -> Reply {
        let page = mtx_export::export(text, source, mtx_export::Theme::from_preference(theme));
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
            Kind::DocSave { path, text } => self.write(PathBuf::from(path), &text),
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
                crate::session::clear();
                let _ = self.proxy.send_event(crate::UserEvent::Quit);
                Reply::ok(id, json!({}))
            }
            Kind::CloseDecision { message } => self.close_decision(&message),
            Kind::UiPrefsGet => {
                let prefs = self.prefs.borrow();
                Reply::ok(
                    id,
                    json!({ "theme": prefs.theme, "tabs": prefs.tabs, "outline": prefs.outline }),
                )
            }
            Kind::UiPrefsSet {
                theme,
                tabs,
                outline,
            } => {
                let mut prefs = self.prefs.borrow_mut();
                if theme.is_some() {
                    prefs.theme = theme;
                }
                if tabs.is_some() {
                    prefs.tabs = tabs;
                }
                if outline.is_some() {
                    prefs.outline = outline;
                }
                crate::state::save(&prefs);
                Reply::ok(id, json!({}))
            }
            Kind::UiLog { message } => {
                if std::env::var_os("MTX_TRACE").is_some() {
                    eprintln!("[ui] {message}");
                }
                Reply::ok(id, json!({}))
            }
            Kind::MarkdownToHtml { text } => {
                let html =
                    mtx_markdown::to_html_document(&text, &mtx_markdown::ParseOptions::marktext());
                Reply::ok(id, json!({ "html": html }))
            }
            Kind::ExportHtml {
                text,
                source,
                theme,
            } => self.export_html(&text, source.as_deref(), theme.as_deref()),
            Kind::SessionSave { payload } => match crate::session::save(&payload) {
                Ok(()) => Reply::ok(id, json!({})),
                Err(reply) => reply,
            },
            Kind::CommandsCatalog => Reply::ok(id, crate::commands::catalog()),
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
