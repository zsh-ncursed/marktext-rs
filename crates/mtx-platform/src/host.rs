//! Исполнение команд протокола: всё, что требует окна, диалогов и файловой системы.

use std::cell::{Cell, RefCell};
use std::path::{Path, PathBuf};
use std::rc::Rc;

use gtk::prelude::*;
use mtx_ipc::{Command, Event, Kind, Reply};
use serde_json::json;
use wry::WebView;

use crate::{dialog, files, mark};

/// Состояние окна, доступное обработчикам команд.
pub struct Host {
    pub webview: Rc<RefCell<Option<WebView>>>,
    pub window: gtk::ApplicationWindow,
    /// Страница загрузилась и `window.__mtx_receive` уже определён.
    document_ready: Cell<bool>,
    queue: RefCell<Vec<String>>,
}

impl Host {
    pub fn new(webview: Rc<RefCell<Option<WebView>>>, window: gtk::ApplicationWindow) -> Self {
        Self {
            webview,
            window,
            document_ready: Cell::new(false),
            queue: RefCell::new(Vec::new()),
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
        self.deliver(&payload)
    }

    /// Доставляет накопленные события; вызывается, когда документ готов.
    pub fn mark_document_ready(&self) {
        self.document_ready.set(true);
        let queued = std::mem::take(&mut *self.queue.borrow_mut());
        for payload in queued {
            self.deliver(&payload);
        }
    }

    /// Доставляет событие в уже загруженный документ; `false`, если UI его не принял.
    fn deliver(&self, payload: &str) -> bool {
        self.evaluate(&format!(
            "window.__mtx_receive && typeof window.__mtx_receive({payload})"
        ))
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
        self.window.set_title(&format!("{name} — marktext-rs"));
    }

    /// Открывает файл, выбранный пользователем, и возвращает его содержимое.
    fn open(&self) -> Reply {
        let Some(path) = dialog::pick_open(self.window.upcast_ref()) else {
            return Reply::err(0, "CANCELLED", "диалог закрыт без выбора");
        };
        match files::read_text(&path) {
            Ok(text) => {
                mark("doc-opened");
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
                self.set_title_from(&path);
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
