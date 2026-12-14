//! Расширения Mark Text поверх CommonMark/GFM (§4.1.3 ТЗ).
//!
//! Конформансные профили остаются строгими: `to_html` и друзья работают только
//! с CommonMark/GFM. Здесь описан отдельный профиль документа, в котором
//! включаются расширения и сохраняется исходный текст для round-trip.

use std::collections::HashMap;
use std::sync::LazyLock;

use comrak::plugins::syntect::SyntectAdapter;
use comrak::{
    format_commonmark, format_html, nodes::NodeValue, parse_document as comrak_parse, Arena,
    Options,
};
use serde::{Deserialize, Serialize};
use syntect::highlighting::ThemeSet;
use syntect::html::{css_for_theme_with_class_style, ClassStyle};

use crate::Profile;

/// Один адаптер подсветки на процесс: наборы синтаксисов и тем грузятся
/// заметное время, а нужны только при экспорте. `None` — классы вместо
/// встроенных стилей, чтобы тему страницы задавал CSS.
static HIGHLIGHTER: LazyLock<SyntectAdapter> = LazyLock::new(|| SyntectAdapter::new(None));

/// Тема подсветки по оформлению страницы.
fn highlight_theme(dark: bool) -> &'static str {
    if dark {
        "base16-ocean.dark"
    } else {
        "InspiredGitHub"
    }
}

/// CSS классов подсветки для светлой или тёмной страницы (§4.8).
/// Правила совпадают с тем, что пишет адаптер: `ClassStyle::Spaced`.
pub fn highlight_css(dark: bool) -> String {
    static THEMES: LazyLock<ThemeSet> = LazyLock::new(ThemeSet::load_defaults);
    let Some(theme) = THEMES.themes.get(highlight_theme(dark)) else {
        return String::new();
    };
    css_for_theme_with_class_style(theme, ClassStyle::Spaced).unwrap_or_default()
}

/// Языки огороженных блоков, которые Mark Text показывает как диаграммы.
pub const DIAGRAM_LANGUAGES: [&str; 5] = ["mermaid", "flowchart", "plantuml", "vega", "vega-lite"];

/// Расширения, включаемые настройками редактора.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Extensions {
    /// `$…$`, `$$…$$` и fenced-блоки `$$`.
    pub tex_math_dollars: bool,
    /// Математика в GFM-форме ``$`…`$`` и ```math.
    #[serde(rename = "texMathGFM")]
    pub tex_math_gfm: bool,
    /// Инлайн-математика `\(…\)`.
    pub tex_math_single_backslash: bool,
    /// Блочная математика `\[…\]`.
    pub tex_math_double_backslash: bool,
    /// Front matter с разделителями `---`, `+++`, `;;;` и `{ … }`.
    pub front_matter: bool,
    /// GitHub Alerts (`> [!NOTE]` и др.).
    pub github_alerts: bool,
    /// `A^sup^` и `B~sub~`.
    pub super_sub_script: bool,
    /// `==highlight==`.
    pub highlight: bool,
    /// `<u>underline</u>`.
    pub underline: bool,
    /// GitLab-диффы `{+new+}` / `[-old-]`.
    pub inline_diff: bool,
    /// Emoji-шорткоды `:smile:`.
    pub emoji: bool,
    /// Якоря заголовков `#slug` и список заголовков для TOC.
    pub heading_anchors: bool,
}

impl Default for Extensions {
    /// Строгий набор: расширения выключены.
    fn default() -> Self {
        Self::none()
    }
}

impl Extensions {
    /// Все расширения, включённые в документном профиле Mark Text.
    pub fn marktext() -> Self {
        Self {
            tex_math_dollars: true,
            tex_math_gfm: true,
            tex_math_single_backslash: true,
            tex_math_double_backslash: true,
            front_matter: true,
            github_alerts: true,
            super_sub_script: true,
            highlight: true,
            underline: true,
            inline_diff: true,
            emoji: true,
            heading_anchors: true,
        }
    }

    /// Все расширения выключены: получается строгий CommonMark/GFM.
    pub fn none() -> Self {
        Self {
            tex_math_dollars: false,
            tex_math_gfm: false,
            tex_math_single_backslash: false,
            tex_math_double_backslash: false,
            front_matter: false,
            github_alerts: false,
            super_sub_script: false,
            highlight: false,
            underline: false,
            inline_diff: false,
            emoji: false,
            heading_anchors: false,
        }
    }
}

/// Настройки разбора рабочего документа. Конформанс использует только
/// `Profile`, а документ — полный `ParseOptions`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParseOptions {
    pub profile: Profile,
    pub extensions: Extensions,
    pub allow_raw_html: bool,
    /// Подсветка код-блоков через `syntect` в HTML (§4.8). Включается только
    /// экспортом: редактору и копированию в HTML классы подсветки не нужны.
    pub highlight_code: bool,
}

impl Default for ParseOptions {
    fn default() -> Self {
        Self::marktext()
    }
}

impl ParseOptions {
    /// Профиль документа Mark Text: GFM плюс расширения §4.1.3.
    pub fn marktext() -> Self {
        Self {
            profile: Profile::Gfm,
            extensions: Extensions::marktext(),
            allow_raw_html: false,
            highlight_code: false,
        }
    }

    /// Строгий профиль без расширений Mark Text.
    pub fn strict(profile: Profile) -> Self {
        Self {
            profile,
            extensions: Extensions::none(),
            allow_raw_html: false,
            highlight_code: false,
        }
    }
}

/// Front matter, отделённый от тела документа. `raw` сохраняется побайтно.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FrontMatter {
    pub delimiter: &'static str,
    pub raw: String,
    /// Пустые строки между закрывающим разделителем и телом документа.
    pub separator: String,
    pub body: String,
    /// Тело без ведущих пустых строк — то, что отдаётся парсеру.
    pub content: String,
}

impl FrontMatter {
    /// Поддерживает четыре разделителя Mark Text: `---`, `+++`, `;;;` и `{ … }`.
    pub fn split(source: &str, enabled: bool) -> Option<Self> {
        if !enabled {
            return None;
        }

        let mut lines = source.split_inclusive('\n');
        let first = lines.next()?;
        let (open, close) = match trim_line(first) {
            "---" => ("---", "---"),
            "+++" => ("+++", "+++"),
            ";;;" => (";;;", ";;;"),
            "{" => ("{", "}"),
            _ => return None,
        };

        let mut raw = first.to_owned();
        for line in lines {
            raw.push_str(line);
            if trim_line(line) == close {
                let body_start = raw.len();
                let body = source[body_start..].to_owned();
                let (separator, content) = split_leading_blank_lines(&body);
                return Some(Self {
                    delimiter: open,
                    raw,
                    separator: separator.to_owned(),
                    content: content.to_owned(),
                    body,
                });
            }
        }
        None
    }
}

/// Заголовок документа для outline и навигации по якорям.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Heading {
    pub level: u8,
    pub text: String,
    pub id: String,
    pub href: String,
}

/// Огороженный блок с языком и исходным содержимым.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodeBlock {
    pub language: Option<String>,
    pub info: String,
    pub source: String,
}

impl CodeBlock {
    /// Принадлежит ли блок к языкам диаграмм из §4.1.3.
    pub fn is_diagram(&self) -> bool {
        self.language
            .as_deref()
            .is_some_and(|lang| DIAGRAM_LANGUAGES.contains(&lang))
    }
}

/// Результат разбора документа: HTML и метаданные для UI/экспорта.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Document {
    pub html: String,
    pub front_matter: Option<FrontMatter>,
    pub headings: Vec<Heading>,
    pub code_blocks: Vec<CodeBlock>,
    pub diagrams: Vec<CodeBlock>,
}

impl Document {
    pub fn diagram_languages(&self) -> Vec<String> {
        self.diagrams
            .iter()
            .filter_map(|block| block.language.clone())
            .collect()
    }
}

/// HTML документа с включёнными расширениями.
pub fn to_html_document(markdown: &str, options: &ParseOptions) -> String {
    parse_document(markdown, options).html
}

/// Сериализация в Markdown: исходный текст расширений не меняется.
pub fn to_commonmark_document(markdown: &str, options: &ParseOptions) -> String {
    let front = FrontMatter::split(markdown, options.extensions.front_matter);
    let raw = front.as_ref().map(|item| item.raw.clone());
    let separator = front
        .as_ref()
        .map(|item| item.separator.clone())
        .unwrap_or_default();
    let body = front
        .as_ref()
        .map_or(markdown, |item| item.content.as_str());
    let (body, replacements) = protect_for_serialization(body, &options.extensions);
    let comrak_options = comrak_options(options);
    let mut body = format_commonmark_string(&body, &comrak_options);
    for (token, original) in replacements {
        body = body.replace(&token, &original);
    }
    format!("{}{separator}{body}", raw.unwrap_or_default())
}

/// XML AST документа для проверки round-trip с включёнными расширениями.
pub fn to_xml_document(markdown: &str, options: &ParseOptions) -> String {
    let front = FrontMatter::split(markdown, options.extensions.front_matter);
    let body = front
        .as_ref()
        .map_or(markdown, |item| item.content.as_str());
    let body = rewrite_for_html(body, &options.extensions);
    let comrak_options = comrak_options(options);
    let arena = Arena::new();
    let root = comrak_parse(&arena, &body, &comrak_options);
    let mut xml = String::new();
    comrak::format_xml(root, &comrak_options, &mut xml).expect("String всегда доступна для записи");
    xml
}

/// Разбор документа с метаданными для outline, TOC, языков кода и диаграмм.
pub fn parse_document(markdown: &str, options: &ParseOptions) -> Document {
    let front = FrontMatter::split(markdown, options.extensions.front_matter);
    let body = front
        .as_ref()
        .map_or(markdown, |item| item.content.as_str());
    let body = rewrite_for_html(body, &options.extensions);
    let comrak_options = comrak_options(options);
    let arena = Arena::new();
    let root = comrak_parse(&arena, &body, &comrak_options);

    let mut html = String::new();
    if options.highlight_code {
        let mut plugins = comrak::options::Plugins::default();
        plugins.render.codefence_syntax_highlighter = Some(&*HIGHLIGHTER);
        comrak::format_html_with_plugins(root, &comrak_options, &mut html, &plugins)
            .expect("String всегда доступна для записи");
    } else {
        format_html(root, &comrak_options, &mut html).expect("String всегда доступна для записи");
    }

    let (headings, code_blocks) = collect_metadata(root, options.extensions.heading_anchors);
    let diagrams = code_blocks
        .iter()
        .filter(|block| block.is_diagram())
        .cloned()
        .collect();

    Document {
        html,
        front_matter: front,
        headings,
        code_blocks,
        diagrams,
    }
}

fn comrak_options(options: &ParseOptions) -> Options<'static> {
    let mut result = Options::default();
    result.render.r#unsafe = options.allow_raw_html;

    if options.profile == Profile::Gfm {
        result.extension.table = true;
        result.extension.strikethrough = true;
        result.extension.tasklist = true;
        result.extension.autolink = true;
        result.extension.footnotes = true;
    }

    let ext = &options.extensions;
    result.extension.math_dollars = ext.tex_math_dollars;
    result.extension.math_dollars_block = ext.tex_math_dollars;
    result.extension.math_code = ext.tex_math_gfm;
    result.extension.math_latex = ext.tex_math_single_backslash || ext.tex_math_double_backslash;
    result.extension.alerts = ext.github_alerts;
    result.extension.superscript = ext.super_sub_script;
    result.extension.subscript = ext.super_sub_script;
    result.extension.highlight = ext.highlight;
    result.extension.underline = ext.underline;
    result.extension.insert = ext.inline_diff;
    result.extension.shortcodes = ext.emoji;
    result.extension.header_id_prefix = ext.heading_anchors.then(String::new);
    result
}

fn format_commonmark_string(markdown: &str, options: &Options<'_>) -> String {
    let arena = Arena::new();
    let root = comrak_parse(&arena, markdown, options);
    let mut text = String::new();
    format_commonmark(root, options, &mut text).expect("String всегда доступна для записи");
    text
}

fn collect_metadata<'a>(
    root: comrak::nodes::Node<'a>,
    heading_anchors: bool,
) -> (Vec<Heading>, Vec<CodeBlock>) {
    let mut headings = Vec::new();
    let mut code_blocks = Vec::new();
    let mut slugs: HashMap<String, usize> = HashMap::new();

    for node in root.descendants() {
        match &node.data().value {
            NodeValue::Heading(heading) => {
                let text = node_text(node);
                let base = slugify(&text);
                let id = if !heading_anchors || base.is_empty() {
                    base.clone()
                } else {
                    let count = slugs.entry(base.clone()).or_insert(0);
                    let id = if *count == 0 {
                        base.clone()
                    } else {
                        format!("{base}-{count}")
                    };
                    *count += 1;
                    id
                };
                headings.push(Heading {
                    level: heading.level,
                    text,
                    href: format!("#{id}"),
                    id,
                });
            }
            NodeValue::CodeBlock(block) if block.fenced => {
                let language = block.info.split_whitespace().next().map(str::to_owned);
                code_blocks.push(CodeBlock {
                    language,
                    info: block.info.clone(),
                    source: block.literal.clone(),
                });
            }
            _ => {}
        }
    }

    (headings, code_blocks)
}

fn node_text<'a>(node: comrak::nodes::Node<'a>) -> String {
    node.descendants()
        .filter_map(|child| match &child.data().value {
            NodeValue::Text(text) => Some(text.to_string()),
            NodeValue::Code(code) => Some(code.literal.clone()),
            _ => None,
        })
        .fold(String::new(), |mut text, part| {
            text.push_str(&part);
            text
        })
}

fn slugify(text: &str) -> String {
    let mut slug = String::new();
    let mut separator = false;
    for ch in text.chars() {
        if ch.is_whitespace() {
            separator = true;
            continue;
        }
        if ch.is_alphanumeric() || ch == '_' || ch == '-' {
            if separator && !slug.is_empty() && !slug.ends_with('-') {
                slug.push('-');
            }
            separator = false;
            slug.extend(ch.to_lowercase());
        }
    }
    while slug.ends_with('-') {
        slug.pop();
    }
    slug
}

fn trim_line(line: &str) -> &str {
    line.trim_end_matches([' ', '\t', '\r', '\n'])
}

fn split_leading_blank_lines(body: &str) -> (&str, &str) {
    let mut end = 0;
    for line in body.split_inclusive('\n') {
        if !line.trim().is_empty() {
            break;
        }
        end += line.len();
    }
    (&body[..end], &body[end..])
}

/// Преобразует расширения без собственных AST-узлов в синтаксис comrak только
/// для HTML. Исходный Markdown при этом не изменяется.
fn rewrite_for_html(source: &str, extensions: &Extensions) -> String {
    let mut output = Vec::with_capacity(source.len());
    let mut fence: Option<(u8, usize)> = None;

    for line in source.split_inclusive('\n') {
        if let Some((marker, length)) = fence {
            output.extend_from_slice(line.as_bytes());
            let trimmed = line.trim_start_matches([' ', '\t']);
            let run = trimmed.bytes().take_while(|byte| *byte == marker).count();
            if run >= length {
                fence = None;
            }
            continue;
        }

        let trimmed = line.trim_start_matches([' ', '\t']);
        if let Some(marker) = trimmed
            .bytes()
            .next()
            .filter(|byte| *byte == b'`' || *byte == b'~')
        {
            let run = trimmed.bytes().take_while(|byte| *byte == marker).count();
            if run >= 3 {
                fence = Some((marker, run));
                output.extend_from_slice(line.as_bytes());
                continue;
            }
        }

        rewrite_inline_line(line.as_bytes(), extensions, &mut output);
    }

    String::from_utf8(output).expect("исходный текст остаётся UTF-8")
}

/// Заменяет расширения, неизвестные comrak, на обратимые токены перед
/// сериализацией. Иначе comrak экранирует `{+`/`[-` и меняет исходник.
fn protect_for_serialization(
    source: &str,
    extensions: &Extensions,
) -> (String, Vec<(String, String)>) {
    if !extensions.inline_diff {
        return (source.to_owned(), Vec::new());
    }

    let mut output = Vec::with_capacity(source.len());
    let mut replacements = Vec::new();
    let mut next_id = 0usize;
    let mut fence: Option<(u8, usize)> = None;

    for line in source.split_inclusive('\n') {
        if let Some((marker, length)) = fence {
            output.extend_from_slice(line.as_bytes());
            let trimmed = line.trim_start_matches([' ', '\t']);
            let run = trimmed.bytes().take_while(|byte| *byte == marker).count();
            if run >= length {
                fence = None;
            }
            continue;
        }

        let trimmed = line.trim_start_matches([' ', '\t']);
        if let Some(marker) = trimmed
            .bytes()
            .next()
            .filter(|byte| *byte == b'`' || *byte == b'~')
        {
            let run = trimmed.bytes().take_while(|byte| *byte == marker).count();
            if run >= 3 {
                fence = Some((marker, run));
                output.extend_from_slice(line.as_bytes());
                continue;
            }
        }

        protect_inline_line(
            line.as_bytes(),
            source,
            &mut next_id,
            &mut replacements,
            &mut output,
        );
    }

    (
        String::from_utf8(output).expect("исходный текст остаётся UTF-8"),
        replacements,
    )
}

fn protection_token(source: &str, id: usize) -> String {
    let mut token = format!("MTXPROTECTED{id}MTX");
    while source.contains(&token) {
        token.push('X');
    }
    token
}

fn protect_inline_line(
    line: &[u8],
    source: &str,
    next_id: &mut usize,
    replacements: &mut Vec<(String, String)>,
    output: &mut Vec<u8>,
) {
    let mut code_ticks = 0usize;
    let mut index = 0usize;

    while index < line.len() {
        if line[index] == b'`' {
            let mut run = 0usize;
            while index + run < line.len() && line[index + run] == b'`' {
                run += 1;
            }
            output.extend(std::iter::repeat_n(b'`', run));
            if code_ticks == 0 {
                code_ticks = run;
            } else if run == code_ticks {
                code_ticks = 0;
            }
            index += run;
            continue;
        }

        if code_ticks == 0 {
            let delimiters = if line[index..].starts_with(b"{+") {
                Some((b"{+".as_slice(), b"+}".as_slice()))
            } else if line[index..].starts_with(b"[-") {
                Some((b"[-".as_slice(), b"-]".as_slice()))
            } else {
                None
            };
            if let Some((open, close)) = delimiters {
                if let Some(end) = find_bytes(line, close, index + open.len()) {
                    let original =
                        String::from_utf8_lossy(&line[index..end + close.len()]).to_string();
                    let token = protection_token(source, *next_id);
                    *next_id += 1;
                    output.extend_from_slice(token.as_bytes());
                    replacements.push((token, original));
                    index = end + close.len();
                    continue;
                }
            }
        }

        output.push(line[index]);
        index += 1;
    }
}

fn rewrite_inline_line(line: &[u8], extensions: &Extensions, output: &mut Vec<u8>) {
    let mut code_ticks = 0usize;
    let mut index = 0usize;

    while index < line.len() {
        if line[index] == b'`' {
            let mut run = 0usize;
            while index + run < line.len() && line[index + run] == b'`' {
                run += 1;
            }
            output.extend(std::iter::repeat_n(b'`', run));
            if code_ticks == 0 {
                code_ticks = run;
            } else if run == code_ticks {
                code_ticks = 0;
            }
            index += run;
            continue;
        }

        if code_ticks == 0 {
            if extensions.inline_diff {
                if line[index..].starts_with(b"{+") {
                    if let Some(end) = find_bytes(line, b"+}", index + 2) {
                        output.extend_from_slice(b"++");
                        output.extend_from_slice(&line[index + 2..end]);
                        output.extend_from_slice(b"++");
                        index = end + 2;
                        continue;
                    }
                }
                if line[index..].starts_with(b"[-") {
                    if let Some(end) = find_bytes(line, b"-]", index + 2) {
                        output.extend_from_slice(b"~~");
                        output.extend_from_slice(&line[index + 2..end]);
                        output.extend_from_slice(b"~~");
                        index = end + 2;
                        continue;
                    }
                }
            }
            if extensions.underline && line[index..].starts_with(b"</u>") {
                output.extend_from_slice(b"__");
                index += 4;
                continue;
            }
            if extensions.underline && line[index..].starts_with(b"<u>") {
                output.extend_from_slice(b"__");
                index += 3;
                continue;
            }
        }

        output.push(line[index]);
        index += 1;
    }
}

fn find_bytes(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() || from > haystack.len() {
        return None;
    }
    haystack[from..]
        .windows(needle.len())
        .position(|window| window == needle)
        .map(|offset| from + offset)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn front_matter_supports_all_delimiters() {
        for (open, close) in [("---", "---"), ("+++", "+++"), (";;;", ";;;"), ("{", "}")] {
            let source = format!("{open}\ntitle: Test\n{close}\n\n# Heading\n");
            let front = FrontMatter::split(&source, true).expect("front matter");
            assert_eq!(front.delimiter, open);
            assert_eq!(front.body, "\n# Heading\n");
        }
    }

    #[test]
    fn rewrite_ignores_code_span_and_fence() {
        let source = "`{+not diff+}` and {+diff+}\n\n```text\n[-not diff-]\n```\n";
        let rewritten = rewrite_for_html(source, &Extensions::marktext());
        assert!(rewritten.contains("`{+not diff+}` and ++diff++"));
        assert!(rewritten.contains("[-not diff-]"));
    }

    #[test]
    fn slugify_keeps_cyrillic_and_separators() {
        assert_eq!(slugify("Привет, Мир!"), "привет-мир");
        assert_eq!(slugify("One   Two"), "one-two");
    }
}
