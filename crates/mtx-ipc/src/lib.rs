//! Typed IPC envelope between the Rust core and the TypeScript UI.
//!
//! Request: `{ "id": 1, "method": "doc.open", "params": { ... } }`
//! Reply:   `{ "id": 1, "ok": { ... } }` or `{ "id": 1, "error": { "code", "message" } }`
//! Event:   `{ "event": "doc.opened", "payload": { ... } }`
//!
//! This crate only describes and parses the protocol: no filesystem, no dialogs, no
//! window handles. The platform crate executes what `parse` accepts.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Deserialize)]
pub struct Request {
    pub id: u64,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Reply {
    pub id: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ok: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ErrorBody>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ErrorBody {
    pub code: String,
    pub message: String,
}

impl Reply {
    pub fn ok(id: u64, value: Value) -> Self {
        Self {
            id,
            ok: Some(value),
            error: None,
        }
    }

    pub fn err(id: u64, code: &str, message: impl Into<String>) -> Self {
        Self {
            id,
            ok: None,
            error: Some(ErrorBody {
                code: code.to_owned(),
                message: message.into(),
            }),
        }
    }
}

/// Push message from the core to the UI; the UI routes it by `event`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Event {
    pub event: &'static str,
    pub payload: Value,
}

impl Event {
    pub fn document_opened(path: &str, text: String, reason: &str) -> Self {
        Self {
            event: "doc.opened",
            payload: json!({ "path": path, "text": text, "reason": reason }),
        }
    }

    /// Открытый документ с кодировкой и переводами строк (FR-FILE-4/5).
    pub fn document_opened_encoded(
        path: &str,
        text: String,
        reason: &str,
        encoding: &str,
        line_ending: &str,
        bom: bool,
    ) -> Self {
        Self {
            event: "doc.opened",
            payload: json!({
                "path": path,
                "text": text,
                "reason": reason,
                "encoding": encoding,
                "lineEnding": line_ending,
                "bom": bom,
            }),
        }
    }

    /// Файл, брошенный в окно. `at` — точка сброса в координатах страницы:
    /// по ней интерфейс решает, открыть файл в конкретной вкладке или новой.
    pub fn document_dropped(path: &str, text: String, at: (i32, i32)) -> Self {
        Self {
            event: "doc.opened",
            payload: json!({
                "path": path,
                "text": text,
                "reason": "drop",
                "at": { "x": at.0, "y": at.1 },
            }),
        }
    }

    pub fn document_saved(path: &str) -> Self {
        Self {
            event: "doc.saved",
            payload: json!({ "path": path }),
        }
    }

    /// Команда из нативного меню или акселератора: интерфейс исполняет её,
    /// если она меняет буфер, иначе действует через IPC.
    /// Снимок вкладок, восстановленный ядром после аварийного завершения.
    pub fn session_restore(payload: Value) -> Self {
        Self {
            event: "session.restore",
            payload,
        }
    }

    pub fn command_execute(id: &str) -> Self {
        Self {
            event: "command.execute",
            payload: json!({ "id": id }),
        }
    }

    /// Порция результатов поиска по проекту: файл и его совпадения.
    pub fn search_results(files: &[crate::FileHits]) -> Self {
        Self {
            event: "search.results",
            payload: json!({ "files": files }),
        }
    }

    /// Обход завершён: счётчики для строки прогресса.
    pub fn search_done(summary: crate::SearchSummary) -> Self {
        Self {
            event: "search.done",
            payload: json!({
                "scanned": summary.scanned,
                "matched": summary.matched,
                "hits": summary.hits,
                "cancelled": summary.cancelled,
            }),
        }
    }
}

/// Совпадения в одном файле (сериализуются в событие `search.results`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FileHits {
    pub path: String,
    pub hits: Vec<Hit>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Hit {
    pub line: u32,
    pub column: u32,
    pub text: String,
}

/// Итог поиска для строки состояния.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SearchSummary {
    pub scanned: u64,
    pub matched: u64,
    pub hits: u64,
    pub cancelled: bool,
}

/// A parsed, executable request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Command {
    pub id: u64,
    pub kind: Kind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Kind {
    /// The UI mounted and accepts input.
    AppReady {
        renderer_ms: u64,
    },
    /// Markdown highlighting attached after the editor became usable.
    AppLanguageReady {
        renderer_ms: u64,
    },
    AppPing,
    /// Show the open dialog and read the chosen file.
    DocOpen,
    /// Прочитать документ по известному пути: дерево проекта и quick open
    /// открывают файл без диалога.
    DocOpenPath {
        path: String,
    },
    /// Show the save dialog, then write.
    DocSaveAs {
        text: String,
    },
    /// Write to a known path without a dialog.
    DocSave {
        path: String,
        text: String,
        /// Кодировка файла (FR-FILE-4); `None` — UTF-8.
        encoding: Option<String>,
        /// Переводы строк (FR-FILE-5); `None` — LF.
        line_ending: Option<String>,
        /// Писать BOM в начале файла.
        bom: bool,
    },
    /// Переименовать документ в его каталоге; возвращает новый путь.
    DocRename {
        path: String,
        name: String,
    },
    /// Показать файл в системном файловом менеджере.
    FileReveal {
        path: String,
    },
    /// Удалить файл в корзину (FR-FILE-6).
    FileTrash {
        path: String,
    },
    /// Список недавних документов (FR-FILE-7).
    RecentList,
    /// Добавить путь в недавние (FR-FILE-7).
    RecentAdd {
        path: String,
    },
    /// Метка файла для обнаружения внешних правок (FR-FILE-9).
    DocStamp {
        path: String,
    },
    /// Переместить файл или папку в другой каталог (FR-FILE-6).
    FileMove {
        path: String,
        target_dir: String,
    },
    /// Открыть внешний URL в браузере по умолчанию (Ctrl+Click по ссылке).
    OpenUrl {
        url: String,
    },
    /// Диалог выбора картинки; возвращает путь или CANCELLED.
    ImgPick,
    /// Заголовок окна: имя активной вкладки и признак несохранённых правок.
    WindowTitle {
        name: String,
        dirty: bool,
    },
    /// Закрыть процесс после подтверждения в интерфейсе.
    AppQuit,
    /// Открыть новое окно (§4.5); `paths` — файлы, которые в нём открыть.
    WindowNew {
        paths: Vec<String>,
    },
    /// Закрыть текущее окно, не завершая процесс (§4.5).
    WindowClose,
    /// Вопрос о несохранённых правках: сохранить, закрыть без сохранения или отмена.
    CloseDecision {
        message: String,
    },
    /// Прочитать сохранённые предпочтения интерфейса.
    UiPrefsGet,
    /// Сохранить тему, видимость строки вкладок и outline-панели, корень проекта.
    UiPrefsSet {
        theme: Option<String>,
        tabs: Option<bool>,
        outline: Option<bool>,
        /// Пустая строка закрывает проект.
        project: Option<String>,
        sidebar: Option<bool>,
        /// Режим открытия документа: `edit` или `read` (§4.3).
        default_open_mode: Option<String>,
        /// Автосохранение (FR-FILE-2).
        auto_save: Option<bool>,
        /// Задержка автосохранения, мс.
        auto_save_delay: Option<u32>,
        /// Порядок сортировки дерева (§4.6): `title` | `modified` | `created`.
        file_sort_by: Option<String>,
        /// Направление сортировки дерева: `asc` | `desc`.
        file_sort_order: Option<String>,
        /// Glob-шаблоны исключений дерева (`treePathExcludePatterns`).
        tree_exclusions: Option<Vec<String>>,
        /// Показывать открытые файлы в дереве (`openedFilesInSidebar`).
        opened_files_in_sidebar: Option<bool>,
        /// Раскрывать дерево до активного файла (`autoRevealInSidebar`).
        auto_reveal_in_sidebar: Option<bool>,
        /// Сторона панели оглавления: `left` | `right` (`tocPosition`).
        toc_position: Option<String>,
        /// Переносить длинные строки оглавления (`wordWrapInToc`).
        word_wrap_in_toc: Option<bool>,
        /// Показывать скрытые файлы в дереве.
        tree_show_hidden: Option<bool>,
        /// Язык интерфейса (§4.11): `ru` | `en`.
        language: Option<String>,
        /// Пользовательский CSS (§4.10) — безопасная область.
        custom_css: Option<String>,
        /// Масштаб интерфейса (§4.10): проценты, 50–200 (0.5×–2.0×).
        zoom: Option<u8>,
        /// Скрывать полосы прокрутки (§4.10).
        hide_scrollbar: Option<bool>,
        /// Стиль заголовка окна (§4.10): `custom` | `native`.
        title_bar_style: Option<String>,
    },
    /// Диагностическая строка интерфейса в журнал ядра (`MTX_TRACE=1`).
    UiLog {
        message: String,
    },
    /// HTML по Markdown-тексту: для копирования выделения (FR-EDIT-8).
    MarkdownToHtml {
        text: String,
    },
    /// Снимок вкладок для восстановления после аварийного завершения.
    SessionSave {
        payload: Value,
    },
    /// Результат замеров спайка (§9.2), пришедший из WebView.
    BenchReport {
        payload: Value,
    },
    /// Каталог команд для палитры (§7.5): подписи, группы и сочетания.
    CommandsCatalog,
    /// Каталог локалей интерфейса (§4.11): UI запрашивает его при старте и
    /// при смене языка, чтобы применить тексты без перезапуска.
    LocaleCatalog {
        language: Option<String>,
    },
    /// Список встроенных тем (§4.10): метаданные для интерфейса и рамки окна.
    ThemeList,
    /// Выполнить команду по идентификатору. Палитра идёт тем же путём, что и
    /// меню: решение «ядро или интерфейс» принимает `Host::dispatch`.
    CommandRun {
        id: String,
    },
    /// Экспорт документа в самостоятельный HTML (§4.8): ядро разбирает текст,
    /// спрашивает путь и пишет страницу. `source` — путь к `.md` для имени
    /// по умолчанию, `theme` — `auto`/`light`/`dark`. `plain` — экспорт без
    /// стилизации.
    ExportHtml {
        text: String,
        source: Option<String>,
        theme: Option<String>,
        plain: bool,
    },
    /// Экспорт в PDF (§4.8): страница собирается как для HTML и печатается
    /// WebKit в файл, который выбирает пользователь. `page_size` — `a4`/`letter`,
    /// `orientation` — `portrait`/`landscape`, `margin_mm` — поля со всех сторон
    /// (все три — параметры диалога §7.7, отсутствие — значения по умолчанию).
    PdfExport {
        text: String,
        source: Option<String>,
        theme: Option<String>,
        page_size: Option<String>,
        orientation: Option<String>,
        margin_mm: Option<u32>,
    },
    /// Системный диалог печати (§7.12): печатает текущую страницу окна (%7.12).
    /// Интерфейс перед вызовом может сохранить документ; сам диалог открывает ядро.
    Print,
    /// Диалог выбора папки проекта (§4.6); возвращает корень и его содержимое.
    ProjectOpen,
    /// Содержимое одного каталога проекта — дерево грузится по уровням.
    ProjectTree {
        root: String,
        path: String,
        show_hidden: bool,
        /// `title` | `modified` | `created` (§4.6).
        sort_by: String,
        sort_desc: bool,
        /// Glob-шаблоны исключений (`treePathExcludePatterns`).
        exclusions: Vec<String>,
    },
    /// Создать пустой файл в каталоге проекта (§4.6).
    FileCreate {
        path: String,
    },
    /// Создать каталог в проекте (§4.6).
    FileCreateDir {
        path: String,
    },
    /// Плоский список файлов для quick open (FR-SEARCH-3).
    ProjectFiles {
        root: String,
        limit: usize,
    },
    /// Поиск по папке (FR-SEARCH-2). Идёт в фоновой нити, результат — событиями.
    SearchStart {
        root: String,
        text: String,
        case_sensitive: bool,
        whole_word: bool,
        include_hidden: bool,
        respect_ignore: bool,
        follow_symlinks: bool,
        max_file_size: u64,
        exclusions: Vec<String>,
    },
    /// Остановить текущий поиск.
    SearchCancel,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Parsed {
    Command(Command),
    /// The request could not be understood; answer it and carry on.
    Rejected(Reply),
}

fn number(params: &Value, key: &str) -> u64 {
    params.get(key).and_then(Value::as_u64).unwrap_or(0)
}

fn text(params: &Value, key: &str) -> Result<String, Reply> {
    params
        .get(key)
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| Reply::err(0, "BAD_PARAMS", format!("missing string param: {key}")))
}

/// Необязательная строка: `null`, отсутствие ключа и не-строка дают `None`.
fn optional_text(params: &Value, key: &str) -> Option<String> {
    params.get(key).and_then(Value::as_str).map(str::to_owned)
}

/// Флаг со значением по умолчанию: отсутствие ключа не ошибка.
fn flag(params: &Value, key: &str, default: bool) -> bool {
    params.get(key).and_then(Value::as_bool).unwrap_or(default)
}

/// Число со значением по умолчанию.
fn number_or(params: &Value, key: &str, default: u64) -> u64 {
    params.get(key).and_then(Value::as_u64).unwrap_or(default)
}

/// Необязательное целое (миллиметры и т.п.): отсутствие/`null` дают `None`.
fn optional_uint(params: &Value, key: &str) -> Option<u32> {
    params
        .get(key)
        .and_then(Value::as_u64)
        .map(|value| value as u32)
}

/// Список строк: не-строки и мусор отбрасываются.
fn strings(params: &Value, key: &str) -> Vec<String> {
    params
        .get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// Parses one envelope. A malformed message becomes `Parsed::Rejected`, never a panic.
pub fn parse(raw: &str) -> Parsed {
    let request: Request = match serde_json::from_str(raw) {
        Ok(request) => request,
        Err(error) => {
            return Parsed::Rejected(Reply::err(
                0,
                "BAD_REQUEST",
                format!("malformed envelope: {error}"),
            ))
        }
    };

    let id = request.id;
    let kind = match request.method.as_str() {
        "app.ready" => Kind::AppReady {
            renderer_ms: number(&request.params, "rendererMs"),
        },
        "app.languageReady" => Kind::AppLanguageReady {
            renderer_ms: number(&request.params, "rendererMs"),
        },
        "app.ping" => Kind::AppPing,
        "window.title" => {
            let name = match text(&request.params, "name") {
                Ok(name) => name,
                Err(mut reply) => {
                    reply.id = id;
                    return Parsed::Rejected(reply);
                }
            };
            Kind::WindowTitle {
                name,
                dirty: request
                    .params
                    .get("dirty")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
            }
        }
        "app.quit" => Kind::AppQuit,
        "window.new" => Kind::WindowNew {
            paths: request
                .params
                .get("paths")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default(),
        },
        "window.close" => Kind::WindowClose,
        "app.openUrl" => match text(&request.params, "url") {
            Ok(url) => Kind::OpenUrl { url },
            Err(mut reply) => {
                reply.id = id;
                return Parsed::Rejected(reply);
            }
        },
        "img.pick" => Kind::ImgPick,
        "app.closeDecision" => match text(&request.params, "message") {
            Ok(message) => Kind::CloseDecision { message },
            Err(mut reply) => {
                reply.id = id;
                return Parsed::Rejected(reply);
            }
        },
        "ui.prefs.get" => Kind::UiPrefsGet,
        "ui.prefs.set" => Kind::UiPrefsSet {
            theme: request
                .params
                .get("theme")
                .and_then(Value::as_str)
                .map(str::to_owned),
            tabs: request.params.get("tabs").and_then(Value::as_bool),
            outline: request.params.get("outline").and_then(Value::as_bool),
            project: optional_text(&request.params, "project"),
            sidebar: request.params.get("sidebar").and_then(Value::as_bool),
            default_open_mode: request
                .params
                .get("defaultOpenMode")
                .and_then(Value::as_str)
                .map(str::to_owned),
            auto_save: request.params.get("autoSave").and_then(Value::as_bool),
            auto_save_delay: request
                .params
                .get("autoSaveDelay")
                .and_then(Value::as_u64)
                .map(|delay| delay as u32),
            file_sort_by: optional_text(&request.params, "fileSortBy"),
            file_sort_order: optional_text(&request.params, "fileSortOrder"),
            tree_exclusions: request
                .params
                .get("treePathExcludePatterns")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                }),
            opened_files_in_sidebar: request
                .params
                .get("openedFilesInSidebar")
                .and_then(Value::as_bool),
            auto_reveal_in_sidebar: request
                .params
                .get("autoRevealInSidebar")
                .and_then(Value::as_bool),
            toc_position: optional_text(&request.params, "tocPosition"),
            word_wrap_in_toc: request.params.get("wordWrapInToc").and_then(Value::as_bool),
            tree_show_hidden: request
                .params
                .get("treeShowHidden")
                .and_then(Value::as_bool),
            language: optional_text(&request.params, "language"),
            custom_css: optional_text(&request.params, "customCss"),
            zoom: request
                .params
                .get("zoom")
                .and_then(Value::as_u64)
                .and_then(|zoom| u8::try_from(zoom).ok())
                .filter(|zoom| (50..=200).contains(zoom)),
            hide_scrollbar: request.params.get("hideScrollbar").and_then(Value::as_bool),
            title_bar_style: optional_text(&request.params, "titleBarStyle"),
        },
        "ui.log" => match text(&request.params, "message") {
            Ok(message) => Kind::UiLog { message },
            Err(mut reply) => {
                reply.id = id;
                return Parsed::Rejected(reply);
            }
        },
        "markdown.toHtml" => match text(&request.params, "text") {
            Ok(text) => Kind::MarkdownToHtml { text },
            Err(mut reply) => {
                reply.id = id;
                return Parsed::Rejected(reply);
            }
        },
        "doc.open" => Kind::DocOpen,
        "doc.openPath" => match text(&request.params, "path") {
            Ok(path) => Kind::DocOpenPath { path },
            Err(mut reply) => {
                reply.id = id;
                return Parsed::Rejected(reply);
            }
        },
        "doc.saveAs" => match text(&request.params, "text") {
            Ok(text) => Kind::DocSaveAs { text },
            Err(mut reply) => {
                reply.id = id;
                return Parsed::Rejected(reply);
            }
        },
        "doc.save" => {
            let path = match text(&request.params, "path") {
                Ok(path) => path,
                Err(mut reply) => {
                    reply.id = id;
                    return Parsed::Rejected(reply);
                }
            };
            match text(&request.params, "text") {
                Ok(text) => Kind::DocSave {
                    path,
                    text,
                    encoding: request
                        .params
                        .get("encoding")
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                    line_ending: request
                        .params
                        .get("lineEnding")
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                    bom: request
                        .params
                        .get("bom")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                },
                Err(mut reply) => {
                    reply.id = id;
                    return Parsed::Rejected(reply);
                }
            }
        }
        "doc.rename" => {
            let path = match text(&request.params, "path") {
                Ok(path) => path,
                Err(mut reply) => {
                    reply.id = id;
                    return Parsed::Rejected(reply);
                }
            };
            match text(&request.params, "name") {
                Ok(name) => Kind::DocRename { path, name },
                Err(mut reply) => {
                    reply.id = id;
                    return Parsed::Rejected(reply);
                }
            }
        }
        "file.reveal" => match text(&request.params, "path") {
            Ok(path) => Kind::FileReveal { path },
            Err(mut reply) => {
                reply.id = id;
                return Parsed::Rejected(reply);
            }
        },
        "file.trash" => match text(&request.params, "path") {
            Ok(path) => Kind::FileTrash { path },
            Err(mut reply) => {
                reply.id = id;
                return Parsed::Rejected(reply);
            }
        },
        "recent.list" => Kind::RecentList,
        "recent.add" => match text(&request.params, "path") {
            Ok(path) => Kind::RecentAdd { path },
            Err(mut reply) => {
                reply.id = id;
                return Parsed::Rejected(reply);
            }
        },
        "doc.stamp" => match text(&request.params, "path") {
            Ok(path) => Kind::DocStamp { path },
            Err(mut reply) => {
                reply.id = id;
                return Parsed::Rejected(reply);
            }
        },
        "file.move" => {
            let path = match text(&request.params, "path") {
                Ok(path) => path,
                Err(mut reply) => {
                    reply.id = id;
                    return Parsed::Rejected(reply);
                }
            };
            match text(&request.params, "targetDir") {
                Ok(target_dir) => Kind::FileMove { path, target_dir },
                Err(mut reply) => {
                    reply.id = id;
                    return Parsed::Rejected(reply);
                }
            }
        }
        "session.save" => Kind::SessionSave {
            payload: request.params.clone(),
        },
        "commands.catalog" => Kind::CommandsCatalog,
        "ui.locale" => Kind::LocaleCatalog {
            language: optional_text(&request.params, "language"),
        },
        "theme.list" => Kind::ThemeList,
        "command.run" => match text(&request.params, "id") {
            Ok(id) => Kind::CommandRun { id },
            Err(mut reply) => {
                reply.id = id;
                return Parsed::Rejected(reply);
            }
        },
        "export.html" => match text(&request.params, "text") {
            Ok(text) => Kind::ExportHtml {
                text,
                source: optional_text(&request.params, "source"),
                theme: optional_text(&request.params, "theme"),
                plain: flag(&request.params, "plain", false),
            },
            Err(mut reply) => {
                reply.id = id;
                return Parsed::Rejected(reply);
            }
        },
        "export.pdf" => match text(&request.params, "text") {
            Ok(text) => Kind::PdfExport {
                text,
                source: optional_text(&request.params, "source"),
                theme: optional_text(&request.params, "theme"),
                page_size: optional_text(&request.params, "pageSize"),
                orientation: optional_text(&request.params, "orientation"),
                margin_mm: optional_uint(&request.params, "marginMm"),
            },
            Err(mut reply) => {
                reply.id = id;
                return Parsed::Rejected(reply);
            }
        },
        "print.dialog" => Kind::Print,
        "project.open" => Kind::ProjectOpen,
        "project.tree" => match text(&request.params, "root") {
            Ok(root) => Kind::ProjectTree {
                root,
                path: optional_text(&request.params, "path").unwrap_or_default(),
                show_hidden: flag(&request.params, "showHidden", false),
                sort_by: optional_text(&request.params, "sortBy").unwrap_or_else(|| "title".into()),
                sort_desc: flag(&request.params, "sortDesc", false),
                exclusions: strings(&request.params, "exclusions"),
            },
            Err(mut reply) => {
                reply.id = id;
                return Parsed::Rejected(reply);
            }
        },
        "file.create" => match text(&request.params, "path") {
            Ok(path) => Kind::FileCreate { path },
            Err(mut reply) => {
                reply.id = id;
                return Parsed::Rejected(reply);
            }
        },
        "file.createDir" => match text(&request.params, "path") {
            Ok(path) => Kind::FileCreateDir { path },
            Err(mut reply) => {
                reply.id = id;
                return Parsed::Rejected(reply);
            }
        },
        "project.files" => match text(&request.params, "root") {
            Ok(root) => Kind::ProjectFiles {
                root,
                limit: number_or(&request.params, "limit", 2000) as usize,
            },
            Err(mut reply) => {
                reply.id = id;
                return Parsed::Rejected(reply);
            }
        },
        "search.start" => {
            let root = match text(&request.params, "root") {
                Ok(root) => root,
                Err(mut reply) => {
                    reply.id = id;
                    return Parsed::Rejected(reply);
                }
            };
            match text(&request.params, "text") {
                Ok(text) => Kind::SearchStart {
                    root,
                    text,
                    case_sensitive: flag(&request.params, "caseSensitive", false),
                    whole_word: flag(&request.params, "wholeWord", false),
                    include_hidden: flag(&request.params, "includeHidden", false),
                    respect_ignore: flag(&request.params, "respectIgnore", true),
                    follow_symlinks: flag(&request.params, "followSymlinks", false),
                    max_file_size: number_or(&request.params, "maxFileSize", 2 * 1024 * 1024),
                    exclusions: strings(&request.params, "exclusions"),
                },
                Err(mut reply) => {
                    reply.id = id;
                    return Parsed::Rejected(reply);
                }
            }
        }
        "search.cancel" => Kind::SearchCancel,
        "bench.report" => Kind::BenchReport {
            payload: request.params.clone(),
        },
        other => {
            return Parsed::Rejected(Reply::err(
                id,
                "UNKNOWN_METHOD",
                format!("unknown method: {other}"),
            ))
        }
    };

    Parsed::Command(Command { id, kind })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command(raw: &str) -> Command {
        match parse(raw) {
            Parsed::Command(command) => command,
            Parsed::Rejected(reply) => panic!("rejected: {reply:?}"),
        }
    }

    #[test]
    fn app_ready_carries_renderer_timing() {
        let command = command(r#"{"id":7,"method":"app.ready","params":{"rendererMs":412}}"#);
        assert_eq!(command.id, 7);
        assert_eq!(command.kind, Kind::AppReady { renderer_ms: 412 });
    }

    #[test]
    fn save_without_path_is_rejected_with_its_id() {
        let Parsed::Rejected(reply) =
            parse(r#"{"id":9,"method":"doc.save","params":{"text":"a"}}"#)
        else {
            panic!("expected rejection");
        };
        assert_eq!(reply.id, 9);
        assert_eq!(reply.error.unwrap().code, "BAD_PARAMS");
    }

    #[test]
    fn parses_ui_prefs() {
        let Parsed::Command(command) = parse(
            r#"{"id":3,"method":"ui.prefs.set","params":{"theme":"dark","tabs":false,"outline":true}}"#,
        ) else {
            panic!("ожидалась команда");
        };
        assert_eq!(
            command.kind,
            Kind::UiPrefsSet {
                theme: Some("dark".into()),
                tabs: Some(false),
                outline: Some(true),
                project: None,
                sidebar: None,
                default_open_mode: None,
                auto_save: None,
                auto_save_delay: None,
                file_sort_by: None,
                file_sort_order: None,
                tree_exclusions: None,
                opened_files_in_sidebar: None,
                auto_reveal_in_sidebar: None,
                toc_position: None,
                word_wrap_in_toc: None,
                tree_show_hidden: None,
                language: None,
                custom_css: None,
                zoom: None,
                hide_scrollbar: None,
                title_bar_style: None,
            }
        );
        let Parsed::Command(command) = parse(r#"{"id":4,"method":"ui.prefs.get"}"#) else {
            panic!("ожидалась команда");
        };
        assert_eq!(command.kind, Kind::UiPrefsGet);
    }

    #[test]
    fn parses_locale_catalog() {
        let Parsed::Command(command) =
            parse(r#"{"id":5,"method":"ui.locale","params":{"language":"en"}}"#)
        else {
            panic!("ожидалась команда");
        };
        assert_eq!(
            command.kind,
            Kind::LocaleCatalog {
                language: Some("en".into())
            }
        );
        let Parsed::Command(command) = parse(r#"{"id":6,"method":"ui.locale"}"#) else {
            panic!("ожидалась команда");
        };
        assert_eq!(command.kind, Kind::LocaleCatalog { language: None });
    }

    #[test]
    fn parses_theme_list_and_appearance_prefs() {
        let Parsed::Command(command) = parse(r#"{"id":7,"method":"theme.list"}"#) else {
            panic!("ожидалась команда");
        };
        assert_eq!(command.kind, Kind::ThemeList);
        let Parsed::Command(command) = parse(
            r#"{"id":8,"method":"ui.prefs.set","params":{"customCss":"x{}","zoom":130,"hideScrollbar":true,"titleBarStyle":"native","zoom":300}}"#,
        ) else {
            panic!("ожидалась команда");
        };
        let Kind::UiPrefsSet {
            custom_css,
            zoom,
            hide_scrollbar,
            title_bar_style,
            ..
        } = command.kind
        else {
            panic!("UiPrefsSet");
        };
        assert_eq!(custom_css, Some("x{}".into()));
        assert_eq!(
            zoom, None,
            "zoom 300 вне диапазона; дубль-ключ берёт последний"
        );
        assert_eq!(hide_scrollbar, Some(true));
        assert_eq!(title_bar_style, Some("native".into()));
    }

    #[test]
    fn parses_session_snapshot() {
        let Parsed::Command(command) = parse(
            r#"{"id":5,"method":"session.save","params":{"tabs":[{"text":"a"}],"active":0}}"#,
        ) else {
            panic!("ожидалась команда");
        };
        match command.kind {
            Kind::SessionSave { payload } => assert_eq!(payload["active"], 0),
            other => panic!("не тот вид: {other:?}"),
        }
    }

    #[test]
    fn parses_rename_and_reveal() {
        let Parsed::Command(command) =
            parse(r#"{"id":4,"method":"doc.rename","params":{"path":"/a.md","name":"b.md"}}"#)
        else {
            panic!("ожидалась команда");
        };
        assert_eq!(
            command.kind,
            Kind::DocRename {
                path: "/a.md".into(),
                name: "b.md".into()
            }
        );
        let Parsed::Command(command) =
            parse(r#"{"id":5,"method":"file.reveal","params":{"path":"/a.md"}}"#)
        else {
            panic!("ожидалась команда");
        };
        assert_eq!(
            command.kind,
            Kind::FileReveal {
                path: "/a.md".into()
            }
        );
        let Parsed::Command(command) =
            parse(r#"{"id":6,"method":"app.openUrl","params":{"url":"https://example.com"}}"#)
        else {
            panic!("ожидалась команда");
        };
        assert_eq!(
            command.kind,
            Kind::OpenUrl {
                url: "https://example.com".into()
            }
        );
        let Parsed::Command(command) =
            parse(r##"{"id":7,"method":"markdown.toHtml","params":{"text":"# Заголовок"}}"##)
        else {
            panic!("ожидалась команда");
        };
        assert_eq!(
            command.kind,
            Kind::MarkdownToHtml {
                text: "# Заголовок".into()
            }
        );
        let Parsed::Command(command) = parse(r#"{"id":8,"method":"img.pick"}"#) else {
            panic!("ожидалась команда");
        };
        assert_eq!(command.kind, Kind::ImgPick);
    }

    #[test]
    fn unknown_method_is_an_error_reply() {
        let Parsed::Rejected(reply) = parse(r#"{"id":1,"method":"nope"}"#) else {
            panic!("expected rejection");
        };
        assert_eq!(reply.error.unwrap().code, "UNKNOWN_METHOD");
    }

    #[test]
    fn malformed_json_does_not_panic() {
        let Parsed::Rejected(reply) = parse("{ not json") else {
            panic!("expected rejection")
        };
        assert_eq!(reply.error.unwrap().code, "BAD_REQUEST");
    }

    #[test]
    fn save_keeps_path_and_text() {
        let command =
            command(r#"{"id":2,"method":"doc.save","params":{"path":"/a.md","text":"hi"}}"#);
        assert_eq!(
            command.kind,
            Kind::DocSave {
                path: "/a.md".into(),
                text: "hi".into(),
                encoding: None,
                line_ending: None,
                bom: false,
            }
        );
    }

    #[test]
    fn save_carries_encoding_and_line_endings() {
        let command = command(
            r#"{"id":3,"method":"doc.save","params":{"path":"/a.md","text":"hi","encoding":"windows-1251","lineEnding":"crlf","bom":true}}"#,
        );
        assert_eq!(
            command.kind,
            Kind::DocSave {
                path: "/a.md".into(),
                text: "hi".into(),
                encoding: Some("windows-1251".into()),
                line_ending: Some("crlf".into()),
                bom: true,
            }
        );
    }

    #[test]
    fn reply_serializes_without_null_fields() {
        let json = serde_json::to_string(&Reply::ok(3, json!({ "a": 1 }))).unwrap();
        assert_eq!(json, r#"{"id":3,"ok":{"a":1}}"#);
    }

    #[test]
    fn event_has_event_and_payload() {
        let json = serde_json::to_string(&Event::document_saved("/a.md")).unwrap();
        assert_eq!(json, r#"{"event":"doc.saved","payload":{"path":"/a.md"}}"#);
    }

    #[test]
    fn menu_command_is_an_event() {
        let json = serde_json::to_string(&Event::command_execute("tabs.new")).unwrap();
        assert_eq!(
            json,
            r#"{"event":"command.execute","payload":{"id":"tabs.new"}}"#
        );
    }

    #[test]
    fn window_title_parses_dirty_flag() {
        let command =
            command(r#"{"id":3,"method":"window.title","params":{"name":"a.md","dirty":true}}"#);
        assert_eq!(
            command.kind,
            Kind::WindowTitle {
                name: "a.md".into(),
                dirty: true
            }
        );
    }

    #[test]
    fn close_decision_parses_message() {
        let command =
            command(r#"{"id":5,"method":"app.closeDecision","params":{"message":"Закрыть?"}}"#);
        assert_eq!(
            command.kind,
            Kind::CloseDecision {
                message: "Закрыть?".into()
            }
        );
    }

    #[test]
    fn quit_is_parsed() {
        assert_eq!(
            command(r#"{"id":4,"method":"app.quit"}"#).kind,
            Kind::AppQuit
        );
    }

    #[test]
    fn dropped_document_carries_drop_point() {
        let event = Event::document_dropped("/tmp/a.md", "# a\n".into(), (120, 40));
        assert_eq!(event.event, "doc.opened");
        assert_eq!(event.payload["reason"], "drop");
        assert_eq!(event.payload["at"]["x"], 120);
        assert_eq!(event.payload["at"]["y"], 40);
    }

    #[test]
    fn plain_document_event_has_no_drop_point() {
        let event = Event::document_opened("/tmp/a.md", "# a\n".into(), "startup");
        assert_eq!(event.payload["reason"], "startup");
        assert!(event.payload.get("at").is_none());
    }

    #[test]
    fn parses_command_catalog_and_run() {
        let Parsed::Command(command) = parse(r#"{"id":2,"method":"commands.catalog"}"#) else {
            panic!("ожидалась команда");
        };
        assert_eq!(command.kind, Kind::CommandsCatalog);
        let Parsed::Command(command) =
            parse(r#"{"id":3,"method":"command.run","params":{"id":"format.bold"}}"#)
        else {
            panic!("ожидалась команда");
        };
        assert_eq!(
            command.kind,
            Kind::CommandRun {
                id: "format.bold".into()
            }
        );
    }

    #[test]
    fn command_run_without_id_keeps_its_reply_id() {
        let Parsed::Rejected(reply) = parse(r#"{"id":8,"method":"command.run"}"#) else {
            panic!("ожидался отказ");
        };
        assert_eq!(reply.id, 8);
        assert_eq!(reply.error.unwrap().code, "BAD_PARAMS");
    }

    #[test]
    fn export_html_carries_source_and_theme() {
        // `r##` нужен из-за `"#` внутри текста документа.
        let command = command(
            r##"{"id":9,"method":"export.html","params":{"text":"# a\n","source":"/tmp/a.md","theme":"dark"}}"##,
        );
        assert_eq!(
            command.kind,
            Kind::ExportHtml {
                text: "# a\n".into(),
                source: Some("/tmp/a.md".into()),
                theme: Some("dark".into()),
                plain: false,
            }
        );
    }

    #[test]
    fn export_html_plain_flag_is_parsed() {
        let command =
            command(r#"{"id":10,"method":"export.html","params":{"text":"x","plain":true}}"#);
        assert_eq!(
            command.kind,
            Kind::ExportHtml {
                text: "x".into(),
                source: None,
                theme: None,
                plain: true,
            }
        );
    }

    #[test]
    fn export_html_without_optional_params() {
        let command = command(r#"{"id":11,"method":"export.html","params":{"text":"x"}}"#);
        assert_eq!(
            command.kind,
            Kind::ExportHtml {
                text: "x".into(),
                source: None,
                theme: None,
                plain: false,
            }
        );
    }

    #[test]
    fn export_html_requires_text() {
        let Parsed::Rejected(reply) = parse(r#"{"id":12,"method":"export.html"}"#) else {
            panic!("ожидался отказ");
        };
        assert_eq!(reply.id, 12);
        assert_eq!(reply.error.unwrap().code, "BAD_PARAMS");
    }

    #[test]
    fn print_dialog_is_parsed() {
        let command = command(r#"{"id":13,"method":"print.dialog"}"#);
        assert_eq!(command.kind, Kind::Print);
    }

    #[test]
    fn export_pdf_carries_source_theme_and_page_options() {
        let full = command(
            r##"{"id":14,"method":"export.pdf","params":{"text":"# a\n","source":"/tmp/a.md","theme":"dark","pageSize":"letter","orientation":"landscape","marginMm":20}}"##,
        );
        assert_eq!(
            full.kind,
            Kind::PdfExport {
                text: "# a\n".into(),
                source: Some("/tmp/a.md".into()),
                theme: Some("dark".into()),
                page_size: Some("letter".into()),
                orientation: Some("landscape".into()),
                margin_mm: Some(20),
            }
        );
        // Без параметров диалога поля по умолчанию — `None`.
        let minimal = command(r##"{"id":14,"method":"export.pdf","params":{"text":"# a\n"}}"##);
        assert_eq!(
            minimal.kind,
            Kind::PdfExport {
                text: "# a\n".into(),
                source: None,
                theme: None,
                page_size: None,
                orientation: None,
                margin_mm: None,
            }
        );
    }

    #[test]
    fn export_pdf_requires_text() {
        let Parsed::Rejected(reply) = parse(r#"{"id":15,"method":"export.pdf"}"#) else {
            panic!("ожидался отказ");
        };
        assert_eq!(reply.id, 15);
        assert_eq!(reply.error.unwrap().code, "BAD_PARAMS");
    }

    #[test]
    fn doc_open_path_is_parsed() {
        let command = command(r#"{"id":17,"method":"doc.openPath","params":{"path":"/tmp/a.md"}}"#);
        assert_eq!(
            command.kind,
            Kind::DocOpenPath {
                path: "/tmp/a.md".into()
            }
        );
    }

    #[test]
    fn project_tree_and_files_are_parsed() {
        let tree = command(
            r#"{"id":12,"method":"project.tree","params":{"root":"/tmp/p","path":"sub","showHidden":true}}"#,
        );
        assert_eq!(
            tree.kind,
            Kind::ProjectTree {
                root: "/tmp/p".into(),
                path: "sub".into(),
                show_hidden: true,
                sort_by: "title".into(),
                sort_desc: false,
                exclusions: Vec::new(),
            }
        );
        // Пустой `path` — сам корень проекта.
        let root = command(r#"{"id":13,"method":"project.tree","params":{"root":"/tmp/p"}}"#);
        assert_eq!(
            root.kind,
            Kind::ProjectTree {
                root: "/tmp/p".into(),
                path: String::new(),
                show_hidden: false,
                sort_by: "title".into(),
                sort_desc: false,
                exclusions: Vec::new(),
            }
        );
        let files = command(r#"{"id":14,"method":"project.files","params":{"root":"/tmp/p"}}"#);
        assert_eq!(
            files.kind,
            Kind::ProjectFiles {
                root: "/tmp/p".into(),
                limit: 2000,
            }
        );
    }

    #[test]
    fn search_start_fills_defaults() {
        let search = command(
            r#"{"id":15,"method":"search.start","params":{"root":"/tmp/p","text":"иголка","wholeWord":true,"exclusions":["vendor/**",3]}}"#,
        );
        assert_eq!(
            search.kind,
            Kind::SearchStart {
                root: "/tmp/p".into(),
                text: "иголка".into(),
                case_sensitive: false,
                whole_word: true,
                include_hidden: false,
                respect_ignore: true,
                follow_symlinks: false,
                max_file_size: 2 * 1024 * 1024,
                exclusions: vec!["vendor/**".into()],
            }
        );
        assert_eq!(
            command(r#"{"id":16,"method":"search.cancel"}"#).kind,
            Kind::SearchCancel
        );
    }

    #[test]
    fn search_results_event_carries_hits() {
        let event = Event::search_results(&[FileHits {
            path: "note.md".into(),
            hits: vec![Hit {
                line: 3,
                column: 5,
                text: "иголка".into(),
            }],
        }]);
        assert_eq!(event.event, "search.results");
        assert_eq!(event.payload["files"][0]["path"], "note.md");
        assert_eq!(event.payload["files"][0]["hits"][0]["line"], 3);
        assert_eq!(event.payload["files"][0]["hits"][0]["column"], 5);
    }

    #[test]
    fn search_done_event_reports_summary() {
        let event = Event::search_done(SearchSummary {
            scanned: 10,
            matched: 2,
            hits: 3,
            cancelled: true,
        });
        assert_eq!(event.event, "search.done");
        assert_eq!(event.payload["scanned"], 10);
        assert_eq!(event.payload["hits"], 3);
        assert_eq!(event.payload["cancelled"], true);
    }
}
