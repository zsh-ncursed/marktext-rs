//! Перетаскивание файлов в окно.
//!
//! WebKitGTK обрабатывает drop сам и уводит страницу на `file://`: интерфейс
//! редактора исчезал вместе с вкладками, вместо него показывался просмотр файла
//! в режиме «только чтение». Вдобавок окно переставало закрываться — ответить
//! на `app.closeRequested` было уже некому.
//!
//! Поэтому перенос перехватывается на уровне GTK-виджета: список URI вычитываем
//! сами и отдаём путями, а WebKit событие не получает вовсе.

use std::cell::Cell;
use std::path::PathBuf;
use std::rc::Rc;

use gtk::prelude::*;

/// Цель, по которой приходит список перетащенных файлов.
const URI_LIST: &str = "text/uri-list";

/// Вешает обработчики переноса файлов на WebView: `on_drop` получает пути
/// и точку сброса в координатах страницы.
///
/// Перенос текста внутри редактора не перехватывается — у него нет `uri-list`,
/// поэтому CodeMirror продолжает работать с собственным drag&drop.
pub fn connect<W>(webview: &W, on_drop: impl Fn(Vec<PathBuf>, (i32, i32)) + 'static)
where
    W: IsA<gtk::Widget> + 'static,
{
    // Принимаем перенос сами и объявляем действие COPY: иначе источник мог бы
    // счесть перенос успешным при действии MOVE и удалить оригинал.
    webview.connect_drag_motion(|_, context, _x, _y, time| {
        if !offers_files(context) {
            return false;
        }
        context.drag_status(gtk::gdk::DragAction::COPY, time);
        true
    });

    // Данные приходят отдельным сигналом уже после `drag-drop`, поэтому факт
    // принятого drop запоминается здесь, а пути разбираются ниже.
    let pending = Rc::new(Cell::new(false));

    {
        let pending = Rc::clone(&pending);
        webview.connect_drag_drop(move |widget, context, _x, _y, time| {
            if !offers_files(context) {
                return false;
            }
            widget.drag_get_data(context, &gtk::gdk::Atom::intern(URI_LIST), time);
            pending.set(true);
            // `true` останавливает обработку в WebKit: страница остаётся на месте.
            true
        });
    }

    webview.connect_drag_data_received(move |_, context, x, y, data, _info, time| {
        if !pending.replace(false) {
            return;
        }
        let paths: Vec<PathBuf> = data
            .uris()
            .iter()
            .map(|uri| crate::files::arg_path(std::ffi::OsStr::new(uri.as_str())))
            .collect();
        // Перенос завершаем сами: WebKit о нём не знает.
        context.drop_finish(!paths.is_empty(), time);
        if !paths.is_empty() {
            on_drop(paths, (x, y));
        }
    });
}

/// Предлагает ли перенос файлы (`text/uri-list`), а не текст или картинку.
fn offers_files(context: &gtk::gdk::DragContext) -> bool {
    let wanted = gtk::gdk::Atom::intern(URI_LIST);
    context.list_targets().contains(&wanted)
}
