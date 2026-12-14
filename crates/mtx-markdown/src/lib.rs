//! Авторитетный разбор и сериализация Markdown (этап 1 ТЗ, §5.2).
//!
//! В редакторе работает `@lezer/markdown` — инкрементально и только для
//! декораций. Здесь тот же текст разбирает `comrak`: его результат считается
//! истинным для экспорта, outline и конформанса CommonMark/GFM.

pub mod conformance;
pub mod extensions;

pub use extensions::{
    highlight_css, parse_document, to_commonmark_document, to_html_document, to_xml_document,
    CodeBlock, Document, Extensions, FrontMatter, Heading, ParseOptions, DIAGRAM_LANGUAGES,
};

use comrak::{format_commonmark, parse_document as comrak_parse, Arena, Options};

/// Набор расширений: базовый CommonMark 0.31 или GFM.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Profile {
    CommonMark,
    Gfm,
}

impl Profile {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::CommonMark => "commonmark",
            Self::Gfm => "gfm",
        }
    }
}

fn options(profile: Profile, allow_raw_html: bool) -> Options<'static> {
    let mut options = Options::default();
    options.render.r#unsafe = allow_raw_html;
    if profile == Profile::Gfm {
        options.extension.table = true;
        options.extension.strikethrough = true;
        options.extension.tasklist = true;
        options.extension.autolink = true;
        options.extension.footnotes = true;
    }
    options
}

/// HTML по авторскому тексту. Сырой HTML из документа экранируется.
pub fn to_html(markdown: &str, profile: Profile) -> String {
    to_html_with_options(markdown, profile, false)
}

/// HTML с опционально разрешённым сырым HTML — для конформанс-набора, где
/// спецификация требует сохранить HTML-блоки как есть.
pub fn to_html_with_options(markdown: &str, profile: Profile, allow_raw_html: bool) -> String {
    comrak::markdown_to_html(markdown, &options(profile, allow_raw_html))
}

/// Каноническая сериализация AST обратно в Markdown.
pub fn to_commonmark(markdown: &str, profile: Profile) -> String {
    let arena = Arena::new();
    let options = options(profile, false);
    let root = comrak_parse(&arena, markdown, &options);
    let mut text = String::new();
    format_commonmark(root, &options, &mut text).expect("String всегда доступна для записи");
    text
}

/// XML-представление AST: используется, чтобы проверить сохранность структуры
/// при round-trip даже там, где сериализация нормализует пробелы и маркеры.
pub fn to_xml(markdown: &str, profile: Profile) -> String {
    let arena = Arena::new();
    let options = options(profile, false);
    let root = comrak_parse(&arena, markdown, &options);
    let mut xml = String::new();
    comrak::format_xml(root, &options, &mut xml).expect("String всегда доступна для записи");
    xml
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_commonmark_heading() {
        assert_eq!(
            to_html("# Заголовок\n", Profile::CommonMark),
            "<h1>Заголовок</h1>\n"
        );
    }

    #[test]
    fn gfm_extensions_are_enabled_only_in_gfm() {
        let source = "| a | b |\n| - | - |\n| 1 | 2 |\n";
        assert!(to_html(source, Profile::Gfm).contains("<table>"));
        assert!(!to_html(source, Profile::CommonMark).contains("<table>"));
    }

    #[test]
    fn roundtrip_keeps_simple_document() {
        let source = "# Заголовок\n\nТекст с **жирным**.\n";
        assert_eq!(to_commonmark(source, Profile::CommonMark), source);
    }
}
