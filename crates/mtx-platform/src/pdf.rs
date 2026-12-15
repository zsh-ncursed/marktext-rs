//! Программная печать в PDF (§4.8): временный WebView грузит самодостаточную
//! HTML-страницу, WebKitPrintOperation пишет файл через файловый принтер GTK.
//!
//! `webkit_print_operation_print` не умеет писать в файл напрямую: он всегда
//! выбирает принтер по имени из настроек (WebPrintOperationGtk.cpp,
//! `printerFromSettingsOrDefault`). Поэтому находим принтер файлового бэкенда
//! GTK перечислением — ровно как это делает сам WebKit в `findFilePrinter` для
//! портального пути.
//!
//! Параметры страницы фиксированы (A4, портрет, поля 10 и 12 мм). Диалог
//! параметров экспорта — §7.7. Закладки по заголовкам не генерируются:
//! WebKitPrintOperation не пишет outline.

use std::cell::RefCell;
use std::ffi::{c_char, c_void, CStr};
use std::path::Path;
use std::rc::Rc;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use gtk::prelude::*;
use webkit2gtk::{LoadEvent, PrintOperationExt, WebView, WebViewExt};

/// Верхний предел ожидания печати: страницу надо отрисовать и напечатать.
const TIMEOUT: Duration = Duration::from_secs(20);

/// Размер листа экспорта (§7.7): параметр диалога.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PageSize {
    A4,
    Letter,
}

impl PageSize {
    /// Техническое имя листа и габариты в миллиметрах (ширина × высота).
    fn paper_mm(self) -> (&'static str, f64, f64) {
        match self {
            PageSize::A4 => ("a4", 210.0, 297.0),
            PageSize::Letter => ("letter", 215.9, 279.4),
        }
    }
}

/// Параметры печати из диалога экспорта (§7.7). `margin_mm` — единые поля со
/// всех сторон; `None` оставляет прежние 10 мм сверху/снизу и 12 мм по бокам.
#[derive(Debug, Clone, Copy)]
pub struct PdfOptions {
    pub page_size: PageSize,
    pub orientation: gtk::PageOrientation,
    pub margin_mm: Option<f64>,
}

impl Default for PdfOptions {
    fn default() -> Self {
        Self {
            page_size: PageSize::A4,
            orientation: gtk::PageOrientation::Portrait,
            margin_mm: None,
        }
    }
}

impl PdfOptions {
    /// Ориентированный лист в пикселях @96 dpi: вьюпор окна должен быть во всю
    /// страницу, иначе WebKit не отрисует её и PDF выйдет пустым.
    fn viewport_px(self) -> (i32, i32) {
        let (_, width, height) = self.page_size.paper_mm();
        let (width, height) = match self.orientation {
            gtk::PageOrientation::Landscape => (height, width),
            _ => (width, height),
        };
        (
            (width / 25.4 * 96.0).round() as i32,
            (height / 25.4 * 96.0).round() as i32,
        )
    }
}

/// Имя принтера файлового бэкенда, найденное последним перечислением.
/// Перечисление выполняется на главном потоке внутри `gtk_enumerate_printers`.
static FILE_PRINTER: Mutex<Option<String>> = Mutex::new(None);

/// Ограниченная модель `GTypeInstance`, чтобы добраться до типа бэкенда без
/// привязок unix-print (их нет в gtk-0.19): первый член — указатель на класс.
#[repr(C)]
struct GTypeInstance {
    g_class: *const GTypeClass,
}

#[repr(C)]
struct GTypeClass {
    g_type: gtk::glib::types::Type,
}

/// Колбэк `GtkPrinterFunc`: останавливаемся на принтере файлового бэкенда.
extern "C" fn on_file_printer(
    printer: *mut c_void,
    _data: *mut c_void,
) -> gtk::glib::ffi::gboolean {
    unsafe {
        let backend = gtk_printer_get_backend(printer);
        if backend.is_null() {
            return 0;
        }
        let inst = backend as *const GTypeInstance;
        let type_name = inst.as_ref().and_then(|i| i.g_class.as_ref()).map(|class| {
            CStr::from_ptr(g_type_name(class.g_type))
                .to_string_lossy()
                .into_owned()
        });
        let is_file = type_name.as_deref() == Some("GtkPrintBackendFile")
            || type_name.as_deref() == Some("GtkPrintBackendFileBuiltin");
        if !is_file {
            return 0;
        }
        let name = gtk_printer_get_name(printer);
        if name.is_null() {
            return 0;
        }
        if let Ok(mut slot) = FILE_PRINTER.lock() {
            *slot = Some(CStr::from_ptr(name).to_string_lossy().into_owned());
        }
        // Нашли нужный принтер — перечисление можно прекратить.
        1
    }
}

// Связывает недостающие функции печати GTK (в gtk-0.19 их нет).
extern "C" {
    fn gtk_enumerate_printers(
        func: extern "C" fn(*mut c_void, *mut c_void) -> gtk::glib::ffi::gboolean,
        data: *mut c_void,
        destroy: *mut c_void,
        wait: gtk::glib::ffi::gboolean,
    );
    fn gtk_printer_get_backend(printer: *mut c_void) -> *mut c_void;
    fn gtk_printer_get_name(printer: *mut c_void) -> *const c_char;
    fn g_type_name(type_id: gtk::glib::types::Type) -> *const c_char;
}

/// Имя принтера «Печать в файл» в текущей локали, либо `None`, если файловый
/// бэкенд недоступен. Имя локализовано, поэтому подставлять его строкой нельзя.
fn file_printer_name() -> Option<String> {
    if let Ok(mut slot) = FILE_PRINTER.lock() {
        *slot = None;
    }
    unsafe {
        gtk_enumerate_printers(
            on_file_printer,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            1,
        );
    }
    FILE_PRINTER.lock().ok().and_then(|slot| slot.clone())
}

/// Состояние печати: результат завершения плюс живая операция, чтобы WebKit
/// не свернул задание раньше времени.
struct PrintJob {
    result: Option<Result<(), String>>,
    _operation: Option<webkit2gtk::PrintOperation>,
}

/// Печатает `html` (готовая страница из `mtx-export`) в `out` с параметрами
/// диалога (§7.7): размер листа, ориентация, поля.
///
/// Блокирует поток вложенным разбором главного контекста — как это делает
/// `dialog.run()` — пока страница не загрузится и печать не завершится.
pub fn html_to_pdf(html: &str, out: &Path, options: &PdfOptions) -> Result<(), String> {
    let html_path = std::env::temp_dir().join(format!("mtx-print-{}.html", std::process::id()));
    std::fs::write(&html_path, html).map_err(|error| error.to_string())?;

    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    let (viewport_w, viewport_h) = options.viewport_px();
    window.set_default_size(viewport_w, viewport_h);
    let webview = WebView::new();
    window.add(&webview);

    let job: Rc<RefCell<PrintJob>> = Rc::new(RefCell::new(PrintJob {
        result: None,
        _operation: None,
    }));
    let out_uri = format!("file://{}", out.display());

    let webview_for_signal = webview.clone();

    let setup = {
        let setup = gtk::PageSetup::new();
        setup.set_orientation(options.orientation);
        let (name, paper_w, paper_h) = options.page_size.paper_mm();
        setup.set_paper_size(&gtk::PaperSize::new_custom(
            name,
            name,
            paper_w,
            paper_h,
            gtk::Unit::Mm,
        ));
        match options.margin_mm {
            Some(margin) => {
                setup.set_top_margin(margin, gtk::Unit::Mm);
                setup.set_bottom_margin(margin, gtk::Unit::Mm);
                setup.set_left_margin(margin, gtk::Unit::Mm);
                setup.set_right_margin(margin, gtk::Unit::Mm);
            }
            None => {
                setup.set_top_margin(10.0, gtk::Unit::Mm);
                setup.set_bottom_margin(10.0, gtk::Unit::Mm);
                setup.set_left_margin(12.0, gtk::Unit::Mm);
                setup.set_right_margin(12.0, gtk::Unit::Mm);
            }
        }
        setup
    };

    let job_for_load = Rc::clone(&job);
    webview_for_signal.connect_load_changed(move |wv, event| {
        if !matches!(event, LoadEvent::Finished) {
            return;
        }
        let operation = webkit2gtk::PrintOperation::new(wv);
        let settings = operation.print_settings().unwrap_or_default();
        if let Some(printer) = file_printer_name() {
            settings.set("printer", Some(&printer));
        }
        settings.set("format", Some("pdf"));
        settings.set("output-file-format", Some("pdf"));
        settings.set("output-uri", Some(&out_uri));
        settings.set_bool("print-backgrounds", true);
        operation.set_print_settings(&settings);
        operation.set_page_setup(&setup);
        let job_for_finish = Rc::clone(&job_for_load);
        operation.connect_finished(move |_| {
            job_for_finish.borrow_mut().result = Some(Ok(()));
        });
        let job_for_fail = Rc::clone(&job_for_load);
        operation.connect_failed(move |_, error| {
            job_for_fail.borrow_mut().result = Some(Err(error.to_string()));
        });
        // Опустим заём ДО print(): печать может завершиться синхронно и
        // сигналы finished/failed придут реентрантно изнутри print().
        {
            let mut slot = job_for_load.borrow_mut();
            slot._operation = Some(operation.clone());
        }
        operation.print();
    });

    let job_for_err = Rc::clone(&job);
    let error_view = webview.clone();
    error_view.connect_load_failed(move |_, _, _, error| {
        let mut slot = job_for_err.borrow_mut();
        if slot.result.is_none() {
            slot.result = Some(Err(error.to_string()));
        }
        false
    });

    let uri = format!("file://{}", html_path.display());
    webview.load_uri(&uri);
    window.show_all();

    let deadline = Instant::now() + TIMEOUT;
    while job.borrow().result.is_none() && Instant::now() < deadline {
        gtk::glib::MainContext::default().iteration(false);
    }

    let _ = std::fs::remove_file(&html_path);
    let finished = job.borrow().result.clone();
    finished.unwrap_or_else(|| Err("печать не завершилась за отведённое время".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_printer_name_is_found_on_this_machine() {
        // На машине без CUPS файловый бэкенд — единственный «настоящий»
        // принтер; печатаем через него. Ожидаем, что имя не пустое.
        if gtk::init().is_err() {
            return;
        }
        let name = file_printer_name();
        assert!(name.is_some(), "файловый принтер должен быть у GTK");
        assert!(!name.unwrap().is_empty());
    }
}
