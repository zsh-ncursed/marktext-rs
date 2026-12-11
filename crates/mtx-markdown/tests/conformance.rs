use std::fs;

use mtx_markdown::conformance::{check, parse_examples};
use mtx_markdown::Profile;

fn run(file: &str, profile: Profile, threshold: f64) {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../tests/conformance/");
    let text = fs::read_to_string(format!("{path}{file}")).expect("фикстура спецификации");
    let examples = parse_examples(&text);
    assert!(!examples.is_empty(), "фикстура не содержит примеров");
    let report = check(&examples, profile, file);
    for failure in report.failures.iter().take(8) {
        eprintln!(
            "--- пример {} (строка {}):\n{}\nожидалось: {:?}\nполучено:  {:?}",
            failure.example, failure.line, failure.markdown, failure.expected, failure.actual
        );
    }
    assert!(
        report.percent >= threshold,
        "конформанс {}: {}/{} = {:.2}% при пороге {:.0}%",
        report.profile,
        report.passed,
        report.total,
        report.percent,
        threshold
    );
}

#[test]
fn commonmark_0_31() {
    run("commonmark-0.31-spec.txt", Profile::CommonMark, 97.0);
}

#[test]
fn gfm() {
    run("gfm-spec.txt", Profile::Gfm, 97.0);
}
