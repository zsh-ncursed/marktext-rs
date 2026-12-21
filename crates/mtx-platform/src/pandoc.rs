//! Экспорт через внешний `pandoc` (§4.8, P1).
//!
//! Программа не входит в поставку: если `pandoc` не найден в `PATH`, форматы
//! остаются недоступны, а интерфейс получает код `NO_PANDOC` — понятную
//! причину вместо пустого файла. Markdown пишется во временный файл и
//! конвертируется одним вызовом; вывод `pandoc` в stderr возвращается как
//! текст ошибки.

use std::path::Path;
use std::process::Command;

/// Форматы pandoc из §4.8: идентификатор, расширение файла и подпись.
pub struct Format {
    pub id: &'static str,
    pub extension: &'static str,
    pub title: &'static str,
}

pub const FORMATS: &[Format] = &[
    Format {
        id: "docx",
        extension: "docx",
        title: "Word (docx)",
    },
    Format {
        id: "odt",
        extension: "odt",
        title: "OpenDocument (odt)",
    },
    Format {
        id: "rtf",
        extension: "rtf",
        title: "RTF",
    },
    Format {
        id: "epub",
        extension: "epub",
        title: "EPUB",
    },
    Format {
        id: "latex",
        extension: "tex",
        title: "LaTeX",
    },
    Format {
        id: "rst",
        extension: "rst",
        title: "reStructuredText",
    },
    Format {
        id: "org",
        extension: "org",
        title: "Org",
    },
    Format {
        id: "mediawiki",
        extension: "wiki",
        title: "MediaWiki",
    },
    Format {
        id: "textile",
        extension: "textile",
        title: "Textile",
    },
];

/// Формат по идентификатору из запроса.
pub fn find(id: &str) -> Option<&'static Format> {
    FORMATS.iter().find(|format| format.id == id)
}

/// Есть ли `pandoc` в PATH.
pub fn available() -> bool {
    Command::new("pandoc")
        .arg("--version")
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false)
}

/// Конвертирует Markdown в формат `id` и пишет результат в `out`.
pub fn convert(markdown: &str, id: &str, out: &Path) -> Result<(), String> {
    let Some(format) = find(id) else {
        return Err(format!("неизвестный формат pandoc: {id}"));
    };
    let temp = std::env::temp_dir().join(format!("mtx-pandoc-{}.md", std::process::id()));
    std::fs::write(&temp, markdown).map_err(|error| error.to_string())?;
    let output = Command::new("pandoc")
        .arg("--from=markdown")
        .arg(format!("--to={}", format.id))
        .arg("--output")
        .arg(out)
        .arg(&temp)
        .output();
    let _ = std::fs::remove_file(&temp);
    match output {
        Ok(output) if output.status.success() => Ok(()),
        Ok(output) => {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
            Err(if stderr.is_empty() {
                "pandoc завершился с ошибкой".to_owned()
            } else {
                stderr
            })
        }
        Err(error) => Err(format!("pandoc не запустился: {error}")),
    }
}

/// Список форматов для диалога экспорта (§7.7).
pub fn catalog() -> serde_json::Value {
    serde_json::json!({
        "available": available(),
        "formats": FORMATS
            .iter()
            .map(|format| serde_json::json!({
                "id": format.id,
                "extension": format.extension,
                "title": format.title,
            }))
            .collect::<Vec<_>>(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_are_unique_and_findable() {
        let mut ids: Vec<&str> = FORMATS.iter().map(|format| format.id).collect();
        let count = ids.len();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), count);
        assert!(find("docx").is_some());
        assert!(find("нет").is_none());
    }

    #[test]
    fn unknown_format_is_an_error() {
        let out = std::env::temp_dir().join("mtx-pandoc-test.out");
        assert!(convert("# привет", "нет-такого", &out).is_err());
    }
}
