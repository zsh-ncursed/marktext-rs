//! Проверки расширений Mark Text поверх CommonMark/GFM (§4.1.3).

use mtx_markdown::{
    highlight_css, parse_document, to_commonmark_document, to_html_document, to_xml_document,
    Extensions, ParseOptions, Profile,
};

#[test]
fn math_extensions_render_dollars_latex_and_code() {
    let source = "Inline $x^2$ and \\[y\\].\n\n$$\nz = x + y\n$$\n";
    let html = to_html_document(source, &ParseOptions::marktext());
    assert!(html.contains("data-math-style=\"inline\""), "{html}");
    assert!(html.contains("data-math-style=\"display\""), "{html}");
}

#[test]
fn front_matter_is_excluded_from_html_but_preserved_on_roundtrip() {
    for (open, close) in [("---", "---"), ("+++", "+++"), (";;;", ";;;"), ("{", "}")] {
        let source = format!("{open}\ntitle: Test\n{close}\n\n# Heading\n");
        let document = parse_document(&source, &ParseOptions::marktext());
        assert_eq!(
            document.front_matter.as_ref().map(|item| item.delimiter),
            Some(open)
        );
        assert!(!document.html.contains("title: Test"), "{}", document.html);
        assert!(document.html.contains("<h1"), "{}", document.html);

        let serialized = to_commonmark_document(&source, &ParseOptions::marktext());
        assert_eq!(serialized, source);
    }
}

#[test]
fn github_alerts_render_and_survive_serialization() {
    let source = "> [!NOTE]\n> Remember this.\n";
    let html = to_html_document(source, &ParseOptions::marktext());
    assert!(html.contains("markdown-alert-note"), "{html}");

    let serialized = to_commonmark_document(source, &ParseOptions::marktext());
    assert_eq!(serialized, source);
}

#[test]
fn inline_markdown_extensions_render() {
    let source = "H~2~O, x^2^, ==mark==, <u>under</u>, {+add+} and [-del-].\n";
    let html = to_html_document(source, &ParseOptions::marktext());
    for expected in [
        "<sub>2</sub>",
        "<sup>2</sup>",
        "<mark>mark</mark>",
        "<u>under</u>",
        "<ins>add</ins>",
        "<del>del</del>",
    ] {
        assert!(html.contains(expected), "expected {expected} in {html}");
    }
}

#[test]
fn emoji_shortcodes_render() {
    let html = to_html_document("Hello :smile:\n", &ParseOptions::marktext());
    assert!(html.contains("😄"), "{html}");
}

#[test]
fn headings_get_stable_anchors_for_toc() {
    let source = "# Привет Мир\n\n## Привет Мир\n";
    let document = parse_document(source, &ParseOptions::marktext());
    assert_eq!(document.headings.len(), 2);
    assert_eq!(document.headings[0].id, "привет-мир");
    assert_eq!(document.headings[1].id, "привет-мир-1");
    assert_eq!(document.headings[0].href, "#привет-мир");
    assert!(
        document.html.contains("id=\"привет-мир\""),
        "{}",
        document.html
    );
}

#[test]
fn diagram_fences_and_code_languages_are_exposed() {
    let source = "```mermaid\ngraph TD\n  A-->B\n```\n\n```rust\nfn main() {}\n```\n";
    let document = parse_document(source, &ParseOptions::marktext());
    assert_eq!(document.code_blocks.len(), 2);
    assert_eq!(document.code_blocks[0].language.as_deref(), Some("mermaid"));
    assert_eq!(document.code_blocks[1].language.as_deref(), Some("rust"));
    assert_eq!(document.diagrams.len(), 1);
    assert_eq!(document.diagram_languages(), vec!["mermaid".to_owned()]);
}

#[test]
fn strict_profile_keeps_marktext_extensions_inert() {
    let source = "{+add+} :smile: ==mark==\n";
    let html = to_html_document(source, &ParseOptions::strict(Profile::Gfm));
    assert!(!html.contains("<ins>"), "{html}");
    assert!(!html.contains("😄"), "{html}");
    assert!(!html.contains("<mark>"), "{html}");
}

#[test]
fn extension_corpus_roundtrips_by_idempotence_and_ast() {
    let source = concat!(
        "{",
        "\n\"title\": \"Test\"\n}\n\n",
        "# Заголовок\n\n",
        "Текст $x^2$, H~2~O, ==важно==, <u>подчёркнуто</u>.\n\n",
        "> [!NOTE]\n> {+добавлено+} и [-удалено-]\n\n",
        "```mermaid\ngraph TD\n  A-->B\n```\n",
    );
    let options = ParseOptions::marktext();
    let once = to_commonmark_document(source, &options);
    let twice = to_commonmark_document(&once, &options);
    assert_eq!(once, twice);
    assert_eq!(
        to_xml_document(source, &options),
        to_xml_document(&once, &options)
    );
}

#[test]
fn extensions_are_configurable() {
    let mut extensions = Extensions::marktext();
    extensions.emoji = false;
    let options = ParseOptions {
        extensions,
        ..ParseOptions::marktext()
    };
    let html = to_html_document(":smile:\n", &options);
    assert!(!html.contains("😄"), "{html}");
}

#[test]
fn code_highlighting_is_opt_in() {
    let source = "```rust\nfn main() {}\n```\n";
    let plain = to_html_document(source, &ParseOptions::marktext());
    assert!(!plain.contains("syntax-highlighting"), "{plain}");

    let mut options = ParseOptions::marktext();
    options.highlight_code = true;
    let highlighted = to_html_document(source, &options);
    assert!(highlighted.contains("syntax-highlighting"), "{highlighted}");
    assert!(highlighted.contains("source rust"), "{highlighted}");
}

#[test]
fn highlight_css_covers_both_themes() {
    for dark in [false, true] {
        let css = highlight_css(dark);
        assert!(css.contains(".keyword"), "тёмная={dark}: {css}");
    }
}
