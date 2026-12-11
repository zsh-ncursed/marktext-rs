//! Round-trip корпус из tests/roundtrip: сериализация идемпотентна и
//! сохраняет структуру AST. Побайтовое совпадение фиксируется отдельно как
//! диагностика: comrak нормализует отступы и маркеры списков.

use std::fs;

use mtx_markdown::{to_commonmark, to_xml, Profile};

const CORPUS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../tests/roundtrip/");

#[test]
fn corpus_roundtrips() {
    let mut byte_identical = 0;
    let mut total = 0;
    for entry in fs::read_dir(CORPUS).expect("каталог корпуса") {
        let path = entry.expect("запись каталога").path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("md") {
            continue;
        }
        let source = fs::read_to_string(&path).expect("файл корпуса");
        let profile = if path.file_name().and_then(|name| name.to_str()) == Some("tables-gfm.md") {
            Profile::Gfm
        } else {
            Profile::CommonMark
        };

        let once = to_commonmark(&source, profile);
        let twice = to_commonmark(&once, profile);
        assert_eq!(
            once,
            twice,
            "сериализация не идемпотентна: {}",
            path.display()
        );
        assert_eq!(
            to_xml(&source, profile),
            to_xml(&once, profile),
            "round-trip изменил структуру AST: {}",
            path.display()
        );

        total += 1;
        if source == once {
            byte_identical += 1;
        }
    }
    assert!(total > 0, "корпус пуст");
    eprintln!("round-trip: {total} фикстур, побайтово {byte_identical}");
}
