//! Генерирует docs/conformance-report.json из фикстур CommonMark и GFM.

use std::fs;
use std::path::PathBuf;

use mtx_markdown::conformance::{check, parse_examples};
use mtx_markdown::Profile;

fn main() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let fixtures = root.join("tests/conformance");
    let mut reports = Vec::new();
    for (file, profile) in [
        ("commonmark-0.31-spec.txt", Profile::CommonMark),
        ("gfm-spec.txt", Profile::Gfm),
    ] {
        let text = fs::read_to_string(fixtures.join(file)).expect("фикстура спецификации");
        let report = check(&parse_examples(&text), profile, file);
        println!(
            "{}: {}/{} = {:.2}%",
            report.profile, report.passed, report.total, report.percent
        );
        reports.push(report);
    }
    let output = root.join("docs/conformance-report.json");
    let json = serde_json::to_string_pretty(&reports).expect("сериализация отчёта");
    fs::write(&output, format!("{json}\n")).expect("запись отчёта");
    println!("отчёт: {}", output.display());
}
