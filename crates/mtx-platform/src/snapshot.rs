//! Растровый снимок документа (§4.8, P1): WebKit рисует самодостаточную
//! HTML-страницу в отдельном окне и отдаёт cairo-поверхность.
//!
//! `webkit_web_view_get_snapshot` умеет снимать весь документ целиком
//! (`SnapshotRegion::FullDocument`), поэтому высота окна не важна: ширина окна
//! задаёт ширину колонки текста. PNG пишется cairo напрямую, JPEG — через
//! gdk-pixbuf (`jpeg` — стандартный загрузчик GTK), качество 90.
//!
//! Окно создаётся на время снимка и закрывается: в интерфейсе ничего не
//! мигает, а файл появляется после ответа ядра.

use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::{Duration, Instant};

use gtk::prelude::*;
use webkit2gtk::{LoadEvent, SnapshotOptions, SnapshotRegion, WebView, WebViewExt};

/// Предел ожидания: страница должна загрузиться и отрисоваться.
const TIMEOUT: Duration = Duration::from_secs(20);
/// Ширина снимка: колонка текста в экспортной странице рассчитана на ~880 px.
const WIDTH: i32 = 900;
const HEIGHT: i32 = 1200;

/// Формат растрового экспорта (§4.8).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageFormat {
    Png,
    Jpeg,
}

impl ImageFormat {
    /// Имя формата из запроса: всё, кроме `jpeg`/`jpg`, считается PNG.
    pub fn from_name(name: &str) -> Self {
        match name.to_ascii_lowercase().as_str() {
            "jpeg" | "jpg" => Self::Jpeg,
            _ => Self::Png,
        }
    }

    /// Расширение файла.
    pub fn extension(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpeg",
        }
    }

    /// Имя загрузчика gdk-pixbuf.
    fn pixbuf_format(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpeg",
        }
    }
}

/// Снимает `html` в файл `out`. Блокирует поток вложенным разбором главного
/// контекста — тем же способом, что и печать в PDF.
pub fn html_to_image(html: &str, out: &Path, format: ImageFormat) -> Result<(), String> {
    let html_path: PathBuf =
        std::env::temp_dir().join(format!("mtx-snapshot-{}.html", std::process::id()));
    std::fs::write(&html_path, html).map_err(|error| error.to_string())?;

    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    window.set_default_size(WIDTH, HEIGHT);
    let webview = WebView::new();
    window.add(&webview);

    let result: Rc<RefCell<Option<Result<(), String>>>> = Rc::new(RefCell::new(None));

    let snapshot_state = Rc::clone(&result);
    let out_path = out.to_path_buf();
    webview.connect_load_changed(move |view, event| {
        if !matches!(event, LoadEvent::Finished) {
            return;
        }
        let state = Rc::clone(&snapshot_state);
        let path = out_path.clone();
        view.snapshot(
            SnapshotRegion::FullDocument,
            SnapshotOptions::NONE,
            None::<&gtk::gio::Cancellable>,
            move |surface| {
                let outcome = surface
                    .map_err(|error| error.to_string())
                    .and_then(|surface| save(&surface, &path, format));
                *state.borrow_mut() = Some(outcome);
            },
        );
    });

    let failed_state = Rc::clone(&result);
    webview.connect_load_failed(move |_, _, _, error| {
        let mut slot = failed_state.borrow_mut();
        if slot.is_none() {
            *slot = Some(Err(error.to_string()));
        }
        false
    });

    webview.load_uri(&format!("file://{}", html_path.display()));
    window.show_all();

    let deadline = Instant::now() + TIMEOUT;
    while result.borrow().is_none() && Instant::now() < deadline {
        gtk::glib::MainContext::default().iteration(false);
    }

    window.close();
    let _ = std::fs::remove_file(&html_path);
    let finished = result.borrow().clone();
    finished.unwrap_or_else(|| Err("снимок не готов за отведённое время".into()))
}

/// Пишет поверхность в файл: PNG — байты cairo, JPEG — перекодировка в pixbuf.
fn save(surface: &gtk::cairo::Surface, out: &Path, format: ImageFormat) -> Result<(), String> {
    let mut png: Vec<u8> = Vec::new();
    surface
        .write_to_png(&mut png)
        .map_err(|error| error.to_string())?;
    if format == ImageFormat::Png {
        return std::fs::write(out, &png).map_err(|error| error.to_string());
    }
    let loader = gtk::gdk_pixbuf::PixbufLoader::new();
    loader.write(&png).map_err(|error| error.to_string())?;
    loader.close().map_err(|error| error.to_string())?;
    let pixbuf = loader
        .pixbuf()
        .ok_or_else(|| "WebKit не отдал снимок".to_owned())?;
    pixbuf
        .savev(out, format.pixbuf_format(), &[("quality", "90")])
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_names_and_extensions() {
        assert_eq!(ImageFormat::from_name("jpeg"), ImageFormat::Jpeg);
        assert_eq!(ImageFormat::from_name("JPG"), ImageFormat::Jpeg);
        assert_eq!(ImageFormat::from_name("png"), ImageFormat::Png);
        assert_eq!(ImageFormat::from_name("что-то"), ImageFormat::Png);
        assert_eq!(ImageFormat::Png.extension(), "png");
        assert_eq!(ImageFormat::Jpeg.extension(), "jpeg");
    }
}
