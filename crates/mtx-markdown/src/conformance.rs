//! Прогон примеров из `spec.txt` через comrak.
//!
//! Формат файла спецификации: блоки между 32 обратными кавычками contain
//! Markdown, точку `.` и ожидаемый HTML. Символ `→` обозначает табуляцию.

use serde::{Deserialize, Serialize};

use crate::{to_html_with_options, Profile};

const OPEN: &str = "```````````````````````````````` example";
const CLOSE: &str = "````````````````````````````````";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Example {
    pub number: usize,
    pub line: usize,
    pub markdown: String,
    pub expected: String,
}

/// Разбирает `spec.txt` CommonMark/GFM на отдельные примеры.
pub fn parse_examples(text: &str) -> Vec<Example> {
    let mut examples = Vec::new();
    let mut lines = text.lines().enumerate().peekable();
    while let Some((_, line)) = lines.next() {
        if !line.starts_with(OPEN) {
            continue;
        }
        let mut markdown = String::new();
        let mut expected = String::new();
        let mut in_html = false;
        let mut number = 0;
        let mut start = 0;
        for (index, line) in lines.by_ref() {
            if line.starts_with(CLOSE) && !line.contains("example") {
                break;
            }
            if number == 0 {
                number = index + 1;
                start = index + 1;
            }
            if !in_html && line == "." {
                in_html = true;
                continue;
            }
            let line = line.replace('→', "\t");
            if in_html {
                expected.push_str(&line);
                expected.push('\n');
            } else {
                markdown.push_str(&line);
                markdown.push('\n');
            }
        }
        if !markdown.is_empty() || !expected.is_empty() {
            examples.push(Example {
                number: examples.len() + 1,
                line: start,
                markdown,
                expected,
            });
        }
    }
    examples
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Failure {
    pub example: usize,
    pub line: usize,
    pub markdown: String,
    pub expected: String,
    pub actual: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Report {
    pub profile: &'static str,
    pub source: String,
    pub total: usize,
    pub passed: usize,
    pub failed: usize,
    pub percent: f64,
    pub failures: Vec<Failure>,
}

/// Прогоняет набор примеров и собирает отчёт с расхождениями.
pub fn check(examples: &[Example], profile: Profile, source: &str) -> Report {
    let failures: Vec<Failure> = examples
        .iter()
        .filter_map(|example| {
            let actual = to_html_with_options(&example.markdown, profile, true);
            if actual == example.expected {
                return None;
            }
            Some(Failure {
                example: example.number,
                line: example.line,
                markdown: example.markdown.clone(),
                expected: example.expected.clone(),
                actual,
            })
        })
        .collect();
    let total = examples.len();
    let passed = total - failures.len();
    Report {
        profile: profile.as_str(),
        source: source.to_owned(),
        total,
        passed,
        failed: failures.len(),
        percent: if total == 0 {
            0.0
        } else {
            passed as f64 * 100.0 / total as f64
        },
        failures,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_spec_blocks() {
        let spec = format!(
            "{OPEN}\n# Заголовок\n.\n<h1>Заголовок</h1>\n{CLOSE}\n\n\
             {OPEN}\n→текст\n.\n<pre><code>текст\n</code></pre>\n{CLOSE}\n"
        );
        let examples = parse_examples(&spec);
        assert_eq!(examples.len(), 2);
        assert_eq!(examples[0].markdown, "# Заголовок\n");
        assert_eq!(examples[0].expected, "<h1>Заголовок</h1>\n");
        assert_eq!(examples[1].markdown, "\tтекст\n");
    }
}
