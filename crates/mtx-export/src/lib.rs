//! Экспорт документа в самостоятельные форматы (§4.8, приложение C).
//!
//! HTML: страница со встроенными стилями и локальными картинками как
//! data:URI — без внешних файлов такой файл открывается в браузере с диска
//! и печатается как есть. PDF и pandoc-форматы добавляются сюда же.

use std::path::{Path, PathBuf};

use base64::Engine;

/// Тема экспортируемой страницы.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Theme {
    /// Светлая или тёмная — по настройке системы читателя.
    Auto,
    Light,
    Dark,
}

impl Theme {
    /// Тема из сохранённых предпочтений: `dark`/`light`, остальное — `Auto`.
    pub fn from_preference(theme: Option<&str>) -> Self {
        match theme {
            Some("dark") => Self::Dark,
            Some("light") => Self::Light,
            _ => Self::Auto,
        }
    }
}

const LIGHT: &str =
    "--bg:#fbfbfa;--fg:#1f2328;--muted:#5c6370;--line:#d8d8d4;--bar:#f0f0ee;--accent:#2f6feb;";
const DARK: &str =
    "--bg:#1e1f22;--fg:#e6e6e6;--muted:#9aa0a6;--line:#35363b;--bar:#26272b;--accent:#6ea8fe;";

/// CSS страницы: типографика документа, а не интерфейса редактора.
fn styles(theme: Theme) -> String {
    let light_code = mtx_markdown::highlight_css(false);
    let dark_code = mtx_markdown::highlight_css(true);
    let (root, dark_media, code) = match theme {
        Theme::Light => (
            format!("color-scheme:light;{LIGHT}"),
            String::new(),
            light_code,
        ),
        Theme::Dark => (
            format!("color-scheme:dark;{DARK}"),
            String::new(),
            dark_code,
        ),
        Theme::Auto => (
            format!("color-scheme:light dark;{LIGHT}"),
            format!("@media (prefers-color-scheme:dark){{:root{{{DARK}}}}}"),
            // Классы подсветки одни и те же, меняются только цвета.
            format!("{light_code}@media (prefers-color-scheme:dark){{{dark_code}}}"),
        ),
    };
    format!(
        ":root{{{root}}}\
*{{box-sizing:border-box}}\
body{{margin:0;padding:48px 24px 64px;background:var(--bg);color:var(--fg);\
font:16px/1.65 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}}\
main{{max-width:46rem;margin:0 auto}}\
h1,h2,h3,h4,h5,h6{{line-height:1.25;margin:1.6em 0 0.6em;font-weight:650}}\
h1{{font-size:2em;margin-top:0}}\
h2{{font-size:1.55em;border-bottom:1px solid var(--line);padding-bottom:0.25em}}\
h3{{font-size:1.3em}}h4{{font-size:1.1em}}\
h5,h6{{font-size:1em;text-transform:uppercase;letter-spacing:0.03em;color:var(--muted)}}\
p,ul,ol,blockquote,pre,table{{margin:0 0 1em}}\
a{{color:var(--accent);text-decoration:none}}a:hover{{text-decoration:underline}}\
img{{max-width:100%;height:auto;border-radius:6px}}\
code,kbd,samp{{font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,monospace;\
font-size:0.9em;background:var(--bar);border-radius:4px;padding:0.15em 0.35em}}\
pre{{background:var(--bar);border:1px solid var(--line);border-radius:8px;padding:12px 14px;\
overflow-x:auto}}pre code{{background:none;padding:0;font-size:0.875em;line-height:1.55}}\
blockquote{{margin-left:0;padding:0.1em 0 0.1em 14px;border-left:3px solid var(--line);color:var(--muted)}}\
table{{border-collapse:collapse;width:100%;font-size:0.95em}}\
th,td{{border:1px solid var(--line);padding:6px 10px;text-align:left}}\
th{{background:var(--bar);font-weight:650}}\
hr{{border:0;border-top:1px solid var(--line);margin:2em 0}}\
del{{color:var(--muted)}}mark{{background:rgba(210,153,34,0.35);color:inherit;border-radius:3px;padding:0 2px}}\
ul.contains-task-list,ul:has(>li>input[type=checkbox]){{list-style:none;padding-left:1.2em}}\
{code}\
{media}\
@media print{{\
:root{{color-scheme:light;{LIGHT}}}\
body{{padding:0;background:#fff;color:#1f2328}}\
a{{color:inherit;text-decoration:underline}}\
pre,blockquote,table{{page-break-inside:avoid}}\
h1,h2,h3{{page-break-after:avoid}}\
}}",
        media = dark_media,
        code = code
    )
}

/// Экранирование текста для HTML: заголовок документа не должен ломать разметку.
pub fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for char in text.chars() {
        match char {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            other => out.push(other),
        }
    }
    out
}

/// Самостоятельная HTML-страница: `<body>` приходит из `mtx-markdown`.
pub fn html_page(title: &str, body: &str, theme: Theme) -> String {
    let title = if title.trim().is_empty() {
        "Документ"
    } else {
        title.trim()
    };
    format!(
        "<!doctype html>\n<html lang=\"ru\">\n<head>\n<meta charset=\"utf-8\">\n\
<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n\
<title>{}</title>\n<style>\n{}\n</style>\n</head>\n<body>\n<main>\n{}\n</main>\n</body>\n</html>\n",
        escape(title),
        styles(theme),
        body.trim_end()
    )
}

/// Минимальная HTML-страница без стилизации (§4.8 «Plain/Light HTML»).
/// Открывается в браузере как есть; разметку задаёт только Markdown.
pub fn html_plain(title: &str, body: &str) -> String {
    let title = if title.trim().is_empty() {
        "Документ"
    } else {
        title.trim()
    };
    format!(
        "<!doctype html>\n<html lang=\"ru\">\n<head>\n<meta charset=\"utf-8\">\n\
<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n\
<title>{}</title>\n</head>\n<body>\n<main>\n{}\n</main>\n</body>\n</html>\n",
        escape(title),
        body.trim_end()
    )
}

/// Имя файла для экспорта: `note.md` → `note.html`, пустое — `untitled.html`.
pub fn html_file_name(source: Option<&str>) -> String {
    file_name_for(source, "html")
}

/// Имя PDF-файла: `note.md` → `note.pdf`, пустое — `untitled.pdf` (§4.8).
pub fn pdf_file_name(source: Option<&str>) -> String {
    file_name_for(source, "pdf")
}

/// Имя файла экспорта с нужным расширением: `note.md` → `note.<ext>` (§4.8).
pub fn file_name_for(source: Option<&str>, extension: &str) -> String {
    let stem = source
        .map(|name| name.rsplit(['/', '\\']).next().unwrap_or(name))
        .and_then(|name| name.rsplit_once('.').map(|(stem, _)| stem))
        .filter(|stem| !stem.is_empty());
    format!("{}.{extension}", stem.unwrap_or("untitled"))
}

/// Заголовок страницы: первый заголовок документа, иначе имя файла без расширения.
/// Пустая строка означает «в документе и имени нет ничего» — подпись подставит
/// шаблон страницы.
pub fn document_title(heading: Option<&str>, source: Option<&str>) -> String {
    if let Some(text) = heading.map(str::trim).filter(|text| !text.is_empty()) {
        return text.to_owned();
    }
    let Some(source) = source else {
        return String::new();
    };
    let name = html_file_name(Some(source));
    name.strip_suffix(".html").unwrap_or(&name).to_owned()
}

/// MIME картинки по расширению файла; неизвестное — октетный поток.
fn mime_for(extension: Option<&str>) -> &'static str {
    match extension {
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("svg") => "image/svg+xml",
        Some("webp") => "image/webp",
        Some("bmp") => "image/bmp",
        Some("ico") => "image/x-icon",
        Some("avif") => "image/avif",
        _ => "application/octet-stream",
    }
}

/// Локальную ссылку на картинку превращает в `data:`-URI поверх `base`.
/// Ссылки, которых нет на диске, и URL (http/https/data) не трогаем:
/// экспорт не падает из-за битой картинки — она остаётся как есть.
fn data_uri(base: &Path, src: &str) -> Option<String> {
    if src.starts_with("data:") || src.starts_with("http://") || src.starts_with("https://") {
        return None;
    }
    let path = if Path::new(src).is_absolute() {
        PathBuf::from(src)
    } else {
        base.join(src)
    };
    let bytes = std::fs::read(&path).ok()?;
    let mime = mime_for(path.extension().and_then(|extension| extension.to_str()));
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:{mime};base64,{encoded}"))
}

/// Заменяет относительные `src` в `<img>` на data:URI (styled HTML, §4.8):
/// страница несёт картинки с собой. Разбор простой — только теги, которые
/// генерирует ядро (двойные кавычки в `src`, без URL-кодирования пути).
fn embed_images(body: &str, base: &Path) -> String {
    let mut out = String::with_capacity(body.len());
    let mut rest = body;
    while let Some(img_at) = rest.find("<img") {
        let tag_end = rest[img_at..]
            .find('>')
            .map(|len| img_at + len)
            .unwrap_or(rest.len().saturating_sub(1));
        out.push_str(&rest[..img_at]);
        let tag = &rest[img_at..=tag_end];
        let mut replacement = None;
        if let Some(src_at) = tag.find("src=\"") {
            let value_start = src_at + "src=\"".len();
            if let Some(value_len) = tag[value_start..].find('"') {
                let src = tag[value_start..value_start + value_len].replace("&amp;", "&");
                if let Some(uri) = data_uri(base, &src) {
                    replacement = Some(format!(
                        "{}src=\"{}\"{}",
                        &tag[..src_at],
                        uri,
                        &tag[value_start + value_len..]
                    ));
                }
            }
        }
        out.push_str(replacement.as_deref().unwrap_or(tag));
        rest = &rest[tag_end.saturating_add(1)..];
    }
    // Хвост после последнего `<img>` (в т.ч. весь текст, если картинок нет).
    out.push_str(rest);
    out
}

/// Готовая страница по тексту документа: разбирает ядро (`mtx-markdown`),
/// оформляет этот модуль. `source` — путь к `.md`, из него берётся имя, если
/// в документе нет заголовка, и каталог для встраивания локальных картинок.
/// `plain` — вариант без стилей (картинки остаются путями).
pub fn export(markdown: &str, source: Option<&str>, theme: Theme, plain: bool) -> String {
    export_with_options(
        markdown,
        source,
        theme,
        plain,
        &mtx_markdown::ParseOptions::marktext(),
    )
}

/// Экспорт с явно заданными опциями разбора: настройки расширений (§4.1.3)
/// приходят от ядра платформы, чтобы экспорт совпадал с разбором в редакторе.
pub fn export_with_options(
    markdown: &str,
    source: Option<&str>,
    theme: Theme,
    plain: bool,
    parse_options: &mtx_markdown::ParseOptions,
) -> String {
    let mut options = parse_options.clone();
    // Подсветка нужна только странице: классы syntect плюс CSS из `styles`.
    options.highlight_code = !plain;
    let document = mtx_markdown::parse_document(markdown, &options);
    let heading = document
        .headings
        .first()
        .map(|heading| heading.text.as_str());
    // Локальные картинки встраиваем только в styled-вариант и когда известен
    // каталог документа; иначе (без `source`, plain) тело идёт как есть.
    let body = if plain {
        document.html.clone()
    } else {
        match source.and_then(|source| Path::new(source).parent()) {
            Some(parent) => embed_images(&document.html, parent),
            None => document.html.clone(),
        }
    };
    if plain {
        html_plain(&document_title(heading, source), &body)
    } else {
        html_page(&document_title(heading, source), &body, theme)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BODY: &str = "<h1 id=\"a\">Заголовок</h1>\n<p>текст</p>";

    #[test]
    fn page_is_standalone_html() {
        let page = html_page("Заметка", BODY, Theme::Auto);
        assert!(page.starts_with("<!doctype html>"));
        assert!(page.contains("<meta charset=\"utf-8\">"));
        assert!(page.contains("<title>Заметка</title>"));
        assert!(page.contains(BODY));
        // Никаких внешних файлов: стили внутри страницы.
        assert!(!page.contains("<link"));
        assert!(!page.contains("<script"));
        assert!(page.trim_end().ends_with("</html>"));
    }

    #[test]
    fn title_is_escaped() {
        let page = html_page("<b>a & b</b>", BODY, Theme::Light);
        assert!(page.contains("<title>&lt;b&gt;a &amp; b&lt;/b&gt;</title>"));
        assert!(!page.contains("<title><b>"));
    }

    #[test]
    fn empty_title_falls_back() {
        assert!(html_page("   ", BODY, Theme::Auto).contains("<title>Документ</title>"));
    }

    #[test]
    fn theme_controls_color_scheme() {
        let auto = html_page("a", BODY, Theme::Auto);
        assert!(auto.contains("color-scheme:light dark"));
        assert!(auto.contains("prefers-color-scheme:dark"));

        let light = html_page("a", BODY, Theme::Light);
        assert!(light.contains("color-scheme:light;"));
        assert!(!light.contains("prefers-color-scheme"));

        let dark = html_page("a", BODY, Theme::Dark);
        assert!(dark.contains("color-scheme:dark;"));
        assert!(!dark.contains("prefers-color-scheme"));
    }

    #[test]
    fn print_rules_force_light_page() {
        let page = html_page("a", BODY, Theme::Dark);
        assert!(page.contains("@media print"));
        assert!(page.contains("background:#fff"));
    }

    #[test]
    fn theme_follows_preference() {
        assert_eq!(Theme::from_preference(Some("dark")), Theme::Dark);
        assert_eq!(Theme::from_preference(Some("light")), Theme::Light);
        assert_eq!(Theme::from_preference(Some("system")), Theme::Auto);
        assert_eq!(Theme::from_preference(None), Theme::Auto);
    }

    #[test]
    fn file_name_uses_html_extension() {
        assert_eq!(html_file_name(Some("note.md")), "note.html");
        assert_eq!(html_file_name(Some("a.b.md")), "a.b.html");
        assert_eq!(html_file_name(Some("dir/note.md")), "note.html");
        assert_eq!(html_file_name(Some("note")), "untitled.html");
        assert_eq!(html_file_name(None), "untitled.html");
        assert_eq!(html_file_name(Some("")), "untitled.html");
    }

    #[test]
    fn pdf_file_name_uses_pdf_extension() {
        assert_eq!(pdf_file_name(Some("note.md")), "note.pdf");
        assert_eq!(pdf_file_name(Some("a.b.md")), "a.b.pdf");
        assert_eq!(pdf_file_name(Some("dir/note.md")), "note.pdf");
        assert_eq!(pdf_file_name(Some("note")), "untitled.pdf");
        assert_eq!(pdf_file_name(None), "untitled.pdf");
    }

    #[test]
    fn title_prefers_first_heading() {
        assert_eq!(
            document_title(Some(" Введение "), Some("note.md")),
            "Введение"
        );
        assert_eq!(document_title(None, Some("note.md")), "note");
        // Ни заголовка, ни имени файла — подпись остаётся шаблону.
        assert_eq!(document_title(Some("  "), None), "");
    }

    #[test]
    fn export_renders_markdown_into_standalone_page() {
        let page = export(
            "# Введение\n\nТекст с **жирным**.\n",
            Some("note.md"),
            Theme::Auto,
            false,
        );
        assert!(page.contains("<title>Введение</title>"));
        // Заголовок получает якорь: по нему работают ссылки на разделы.
        assert!(page.contains("<h1 id=\"введение\">"));
        assert!(page.contains("<strong>жирным</strong>"));
        assert!(!page.contains("**"));
        // Страница самодостаточна: ни ссылок на файлы, ни скриптов.
        assert!(!page.contains("<link"));
        assert!(!page.contains("<script"));
    }

    #[test]
    fn export_keeps_gfm_tables_and_task_lists() {
        let source = "| a | b |\n| - | - |\n| 1 | 2 |\n\n- [x] готово\n";
        let page = export(source, None, Theme::Light, false);
        assert!(page.contains("<table>"));
        assert!(page.contains("<td>1</td>"));
        assert!(page.contains("type=\"checkbox\""));
    }

    #[test]
    fn export_highlights_code_blocks() {
        let page = export("```rust\nfn main() {}\n```\n", None, Theme::Light, false);
        // Разметка подсветки и её CSS встроены в страницу (§4.8).
        assert!(page.contains("class=\"syntax-highlighting\""));
        assert!(page.contains("source rust"));
        assert!(page.contains(".keyword"));
    }

    #[test]
    fn export_without_heading_uses_file_name() {
        let page = export("просто текст\n", Some("dir/заметка.md"), Theme::Auto, false);
        assert!(page.contains("<title>заметка</title>"));
        assert!(page.contains("<p>просто текст</p>"));
    }

    #[test]
    fn export_of_empty_document_still_builds_page() {
        let page = export("", None, Theme::Auto, false);
        assert!(page.contains("<title>Документ</title>"));
        assert!(page.trim_end().ends_with("</html>"));
    }

    #[test]
    fn export_plain_has_no_styles() {
        let page = export("# А\n\nтекст\n", None, Theme::Light, true);
        assert!(page.contains("<title>А</title>"));
        assert!(page.contains("<h1"));
        // Ни стилей, ни подсветки, ни внешних файлов.
        assert!(!page.contains("<style>"));
        assert!(!page.contains("syntax-highlighting"));
        assert!(!page.contains("<link"));
        assert!(!page.contains("<script"));
    }

    /// Каталог для теста с картинками: уникальный, чтобы не конфликтовать
    /// с параллельными тестами; /tmp и так очищается при перезагрузке.
    fn img_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mtx-export-{tag}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("временный каталог картинок");
        dir
    }

    #[test]
    fn embed_images_inlines_local_files() {
        let dir = img_dir("images");
        std::fs::write(dir.join("pic.png"), [0x89, b'P', b'N', b'G', 1, 2, 3])
            .expect("миниатюрный png");
        let body = r#"<p><img src="pic.png" alt="a"></p>"#;
        let out = embed_images(body, &dir);
        assert!(
            out.starts_with(r#"<p><img src="data:image/png;base64,"#),
            "локальная картинка встраивается как data:URI: {out}"
        );
        assert!(!out.contains("pic.png"));
        assert!(
            out.ends_with(r#"" alt="a"></p>"#),
            "альт и хвост тега сохраняются"
        );
    }

    #[test]
    fn embed_images_leaves_urls_and_missing_alone() {
        let dir = img_dir("urls");
        let body = "<img src=\"https://x.test/a.png\"><img src=\"miss.png\"><p>текст<img src=\"pic.png\" width=\"10\"></p>";
        // На диске только pic.png.
        std::fs::write(dir.join("pic.png"), b"abc").expect("мини-картинка");
        let out = embed_images(body, &dir);
        assert!(
            out.contains("src=\"https://x.test/a.png\""),
            "http остаётся как есть"
        );
        assert!(
            out.contains("src=\"miss.png\""),
            "отсутствующий файл не ломает экспорт"
        );
        assert!(
            out.contains("data:image/png;base64,"),
            "существующий встраивается"
        );
        assert!(out.contains("width=\"10\""), "прочие атрибуты не теряются");
        assert!(
            !out.contains("pic.png\" width"),
            "встроенная ссылка заменена"
        );
    }

    #[test]
    fn export_embeds_images_next_to_document() {
        let dir = img_dir("doc");
        std::fs::write(dir.join("foto.jpg"), [0xff, 0xd8, 0xff, 1, 2, 3]).expect("mini jpeg");
        let source = dir.join("note.md");
        let markdown = "# Введение\n\n![снимок](foto.jpg)\n";
        let page = export(markdown, Some(source.to_str().unwrap()), Theme::Auto, false);
        assert!(page.contains("data:image/jpeg;base64,"), "jpg встроен");
        assert!(!page.contains("foto.jpg"), "относительный путь заменён");
        // Абсолютная ссылка на файл тоже встраивается.
        let markdown = format!("# Введение\n\n![абс]({})\n", dir.join("foto.jpg").display());
        let page = export(
            &markdown,
            Some(source.to_str().unwrap()),
            Theme::Auto,
            false,
        );
        assert!(page.contains("data:image/jpeg;base64,"));
    }

    #[test]
    fn export_plain_and_without_source_leave_images_as_is() {
        let dir = img_dir("plain");
        std::fs::write(dir.join("pic.png"), b"abc").expect("мини-картинка");
        let markdown = "![a](pic.png)\n";
        let source = dir.join("note.md");
        // Без `source` каталог неизвестен — ничего не встраиваем.
        let page = export(markdown, None, Theme::Auto, false);
        assert!(page.contains("pic.png"));
        assert!(!page.contains("data:image"));
        // Plain — картинки остаются путями.
        let page = export(markdown, Some(source.to_str().unwrap()), Theme::Auto, true);
        assert!(page.contains("pic.png"));
        assert!(!page.contains("data:image"));
    }
}
