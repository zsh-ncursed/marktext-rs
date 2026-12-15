//! Кодировки и переводы строк (FR-FILE-4, FR-FILE-5).
//!
//! Документ читается как байты, определяется кодировка и переводы строк,
//! текст отдаётся в интерфейс как UTF-8. При сохранении текст кодируется
//! обратно в исходную кодировку и переводы строк, чтобы не переписывать файл
//! в другой кодировке без ведома пользователя.
//!
//! Поддерживаемые кодировки — те, что есть в `encoding_rs` (WHATWG Encoding
//! Standard), плюс UTF-16/32 с BOM. Автоопределение: BOM, затем строгий UTF-8,
//! затем эвристика по частоте байтов для однобайтовых кодировок.

use encoding_rs::{Encoding, BIG5, EUC_JP, EUC_KR, GB18030, GBK, SHIFT_JIS, WINDOWS_1251};

/// Перевод строки, которым записан файл.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LineEnding {
    Lf,
    Crlf,
    Cr,
}

impl LineEnding {
    pub fn as_str(self) -> &'static str {
        match self {
            LineEnding::Lf => "lf",
            LineEnding::Crlf => "crlf",
            LineEnding::Cr => "cr",
        }
    }

    pub fn from_str(value: &str) -> Option<Self> {
        match value {
            "lf" => Some(LineEnding::Lf),
            "crlf" => Some(LineEnding::Crlf),
            "cr" => Some(LineEnding::Cr),
            _ => None,
        }
    }
}

/// Кодировка документа: имя из WHATWG-стандарта или `utf-16le`/`utf-16be`/`utf-32le`/`utf-32be`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextEncoding {
    Utf8,
    Utf16Le,
    Utf16Be,
    Utf32Le,
    Utf32Be,
    /// Однобайтовая или многобайтовая кодировка из `encoding_rs`.
    Other(&'static Encoding),
}

impl TextEncoding {
    /// Имя кодировки для интерфейса и настроек.
    pub fn name(self) -> &'static str {
        match self {
            TextEncoding::Utf8 => "utf-8",
            TextEncoding::Utf16Le => "utf-16le",
            TextEncoding::Utf16Be => "utf-16be",
            TextEncoding::Utf32Le => "utf-32le",
            TextEncoding::Utf32Be => "utf-32be",
            TextEncoding::Other(encoding) => encoding.name(),
        }
    }

    /// Разбирает имя кодировки из настройки или запроса.
    pub fn from_name(name: &str) -> Option<Self> {
        let lower = name.trim().to_ascii_lowercase();
        match lower.as_str() {
            "utf-8" | "utf8" => Some(TextEncoding::Utf8),
            "utf-16le" => Some(TextEncoding::Utf16Le),
            "utf-16be" => Some(TextEncoding::Utf16Be),
            "utf-32le" => Some(TextEncoding::Utf32Le),
            "utf-32be" => Some(TextEncoding::Utf32Be),
            "latin1" | "latin-1" | "iso-8859-1" => {
                Some(TextEncoding::Other(encoding_rs::WINDOWS_1252))
            }
            "cp1251" | "windows-1251" => Some(TextEncoding::Other(WINDOWS_1251)),
            "gbk" => Some(TextEncoding::Other(GBK)),
            "gb18030" => Some(TextEncoding::Other(GB18030)),
            "big5" => Some(TextEncoding::Other(BIG5)),
            "shift_jis" | "shift-jis" | "sjis" => Some(TextEncoding::Other(SHIFT_JIS)),
            "euc-jp" => Some(TextEncoding::Other(EUC_JP)),
            "euc-kr" => Some(TextEncoding::Other(EUC_KR)),
            other => {
                let encoding = Encoding::for_label(other.as_bytes())?;
                Some(TextEncoding::Other(encoding))
            }
        }
    }
}

/// Результат чтения документа: текст, кодировка и переводы строк.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Decoded {
    pub text: String,
    pub encoding: TextEncoding,
    pub line_ending: LineEnding,
    /// Был ли BOM в начале файла.
    pub bom: bool,
}

/// Определяет перевод строки по тексту: преобладающий вариант.
pub fn detect_line_ending(text: &str) -> LineEnding {
    let mut crlf = 0usize;
    let mut lf = 0usize;
    let mut cr = 0usize;
    let bytes = text.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'\r' => {
                if index + 1 < bytes.len() && bytes[index + 1] == b'\n' {
                    crlf += 1;
                    index += 2;
                    continue;
                }
                cr += 1;
            }
            b'\n' => lf += 1,
            _ => {}
        }
        index += 1;
    }
    if crlf >= lf && crlf >= cr && crlf > 0 {
        LineEnding::Crlf
    } else if cr > lf && cr > 0 {
        LineEnding::Cr
    } else {
        LineEnding::Lf
    }
}

/// Приводит переводы строк текста к указанному виду.
pub fn normalize_line_endings(text: &str, ending: LineEnding) -> String {
    let unified = text.replace("\r\n", "\n").replace('\r', "\n");
    match ending {
        LineEnding::Lf => unified,
        LineEnding::Crlf => unified.replace('\n', "\r\n"),
        LineEnding::Cr => unified.replace('\n', "\r"),
    }
}

/// Определяет кодировку по BOM. Возвращает кодировку и длину BOM.
fn encoding_from_bom(bytes: &[u8]) -> Option<(TextEncoding, usize)> {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return Some((TextEncoding::Utf8, 3));
    }
    if bytes.starts_with(&[0xFF, 0xFE, 0x00, 0x00]) {
        return Some((TextEncoding::Utf32Le, 4));
    }
    if bytes.starts_with(&[0x00, 0x00, 0xFE, 0xFF]) {
        return Some((TextEncoding::Utf32Be, 4));
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        return Some((TextEncoding::Utf16Le, 2));
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        return Some((TextEncoding::Utf16Be, 2));
    }
    None
}

/// Декодирует байты в UTF-8: BOM, строгий UTF-8, затем эвристика.
pub fn decode(bytes: &[u8]) -> Decoded {
    if let Some((encoding, bom_len)) = encoding_from_bom(bytes) {
        let body = &bytes[bom_len..];
        let text = match encoding {
            TextEncoding::Utf8 => String::from_utf8_lossy(body).into_owned(),
            TextEncoding::Utf16Le => decode_utf16(body, true),
            TextEncoding::Utf16Be => decode_utf16(body, false),
            TextEncoding::Utf32Le => decode_utf32(body, true),
            TextEncoding::Utf32Be => decode_utf32(body, false),
            TextEncoding::Other(_) => String::from_utf8_lossy(body).into_owned(),
        };
        let line_ending = detect_line_ending(&text);
        return Decoded {
            text,
            encoding,
            line_ending,
            bom: true,
        };
    }

    if let Ok(text) = std::str::from_utf8(bytes) {
        let line_ending = detect_line_ending(text);
        return Decoded {
            text: text.to_owned(),
            encoding: TextEncoding::Utf8,
            line_ending,
            bom: false,
        };
    }

    // Не UTF-8: пробуем однобайтовые кодировки по эвристике.
    let encoding = guess_legacy_encoding(bytes);
    let (text, _, _) = encoding.decode(bytes);
    let text = text.into_owned();
    let line_ending = detect_line_ending(&text);
    Decoded {
        text,
        encoding: TextEncoding::Other(encoding),
        line_ending,
        bom: false,
    }
}

fn decode_utf16(bytes: &[u8], little_endian: bool) -> String {
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|pair| {
            if little_endian {
                u16::from_le_bytes([pair[0], pair[1]])
            } else {
                u16::from_be_bytes([pair[0], pair[1]])
            }
        })
        .collect();
    String::from_utf16_lossy(&units)
}

fn decode_utf32(bytes: &[u8], little_endian: bool) -> String {
    let mut out = String::new();
    for chunk in bytes.chunks_exact(4) {
        let value = if little_endian {
            u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]])
        } else {
            u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]])
        };
        if let Some(ch) = char::from_u32(value) {
            out.push(ch);
        }
    }
    out
}

/// Эвристика для не-UTF-8: кириллица (cp1251) или западноевропейская (cp1252).
fn guess_legacy_encoding(bytes: &[u8]) -> &'static Encoding {
    // Байты 0xC0–0xFF в cp1251 — заглавная кириллица, в cp1252 — буквы с диакритикой.
    // Если их много и рядом есть 0xE0–0xFF (строчная кириллица), это cp1251.
    let cyrillic_high = bytes
        .iter()
        .filter(|&&b| (0xC0..=0xFF).contains(&b))
        .count();
    let total = bytes.len().max(1);
    if cyrillic_high * 100 / total > 10 {
        WINDOWS_1251
    } else {
        encoding_rs::WINDOWS_1252
    }
}

/// Кодирует текст в указанную кодировку. Возвращает байты и флаг «были потери».
pub fn encode(
    text: &str,
    encoding: TextEncoding,
    line_ending: LineEnding,
    bom: bool,
) -> (Vec<u8>, bool) {
    let text = normalize_line_endings(text, line_ending);
    match encoding {
        TextEncoding::Utf8 => {
            let mut out = Vec::with_capacity(text.len() + 3);
            if bom {
                out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            }
            out.extend_from_slice(text.as_bytes());
            (out, false)
        }
        TextEncoding::Utf16Le => encode_utf16(&text, true, bom),
        TextEncoding::Utf16Be => encode_utf16(&text, false, bom),
        TextEncoding::Utf32Le => encode_utf32(&text, true, bom),
        TextEncoding::Utf32Be => encode_utf32(&text, false, bom),
        TextEncoding::Other(encoding) => {
            let (bytes, _, had_errors) = encoding.encode(&text);
            (bytes.into_owned(), had_errors)
        }
    }
}

fn encode_utf16(text: &str, little_endian: bool, bom: bool) -> (Vec<u8>, bool) {
    let mut out = Vec::with_capacity(text.len() * 2 + 2);
    if bom {
        out.extend_from_slice(if little_endian {
            &[0xFF, 0xFE]
        } else {
            &[0xFE, 0xFF]
        });
    }
    for unit in text.encode_utf16() {
        out.extend_from_slice(&if little_endian {
            unit.to_le_bytes()
        } else {
            unit.to_be_bytes()
        });
    }
    (out, false)
}

fn encode_utf32(text: &str, little_endian: bool, bom: bool) -> (Vec<u8>, bool) {
    let mut out = Vec::with_capacity(text.len() * 4 + 4);
    if bom {
        out.extend_from_slice(if little_endian {
            &[0xFF, 0xFE, 0x00, 0x00]
        } else {
            &[0x00, 0x00, 0xFE, 0xFF]
        });
    }
    for ch in text.chars() {
        let value = ch as u32;
        out.extend_from_slice(&if little_endian {
            value.to_le_bytes()
        } else {
            value.to_be_bytes()
        });
    }
    (out, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_line_endings() {
        assert_eq!(detect_line_ending("a\nb\n"), LineEnding::Lf);
        assert_eq!(detect_line_ending("a\r\nb\r\n"), LineEnding::Crlf);
        assert_eq!(detect_line_ending("a\rb\r"), LineEnding::Cr);
        assert_eq!(detect_line_ending("без переводов"), LineEnding::Lf);
        // Смешанный: преобладает CRLF.
        assert_eq!(detect_line_ending("a\r\nb\r\nc\n"), LineEnding::Crlf);
    }

    #[test]
    fn normalizes_line_endings() {
        assert_eq!(normalize_line_endings("a\nb", LineEnding::Crlf), "a\r\nb");
        assert_eq!(normalize_line_endings("a\r\nb", LineEnding::Lf), "a\nb");
        assert_eq!(normalize_line_endings("a\r\nb", LineEnding::Cr), "a\rb");
    }

    #[test]
    fn decodes_utf8_without_bom() {
        let decoded = decode("привет\n".as_bytes());
        assert_eq!(decoded.text, "привет\n");
        assert_eq!(decoded.encoding, TextEncoding::Utf8);
        assert!(!decoded.bom);
    }

    #[test]
    fn strips_utf8_bom_and_remembers_it() {
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend_from_slice("текст".as_bytes());
        let decoded = decode(&bytes);
        assert_eq!(decoded.text, "текст");
        assert_eq!(decoded.encoding, TextEncoding::Utf8);
        assert!(decoded.bom);
    }

    #[test]
    fn decodes_utf16le_with_bom() {
        let mut bytes = vec![0xFF, 0xFE];
        for unit in "привет".encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        let decoded = decode(&bytes);
        assert_eq!(decoded.text, "привет");
        assert_eq!(decoded.encoding, TextEncoding::Utf16Le);
        assert!(decoded.bom);
    }

    #[test]
    fn decodes_utf16be_with_bom() {
        let mut bytes = vec![0xFE, 0xFF];
        for unit in "мир".encode_utf16() {
            bytes.extend_from_slice(&unit.to_be_bytes());
        }
        let decoded = decode(&bytes);
        assert_eq!(decoded.text, "мир");
        assert_eq!(decoded.encoding, TextEncoding::Utf16Be);
    }

    #[test]
    fn decodes_utf32le_with_bom() {
        let mut bytes = vec![0xFF, 0xFE, 0x00, 0x00];
        for ch in "abc".chars() {
            bytes.extend_from_slice(&(ch as u32).to_le_bytes());
        }
        let decoded = decode(&bytes);
        assert_eq!(decoded.text, "abc");
        assert_eq!(decoded.encoding, TextEncoding::Utf32Le);
    }

    #[test]
    fn decodes_cp1251_cyrillic() {
        // "Привет" в cp1251: CF F0 E8 E2 E5 F2
        let bytes = [0xCF, 0xF0, 0xE8, 0xE2, 0xE5, 0xF2];
        let decoded = decode(&bytes);
        assert_eq!(decoded.text, "Привет");
        assert_eq!(decoded.encoding.name(), "windows-1251");
    }

    #[test]
    fn roundtrip_utf8_with_crlf() {
        let source = "строка\r\nвторая\r\n";
        let (bytes, lost) = encode(source, TextEncoding::Utf8, LineEnding::Crlf, false);
        assert!(!lost);
        let decoded = decode(&bytes);
        assert_eq!(decoded.text, source);
        assert_eq!(decoded.line_ending, LineEnding::Crlf);
    }

    #[test]
    fn roundtrip_utf16le() {
        let source = "текст\n";
        let (bytes, lost) = encode(source, TextEncoding::Utf16Le, LineEnding::Lf, true);
        assert!(!lost);
        let decoded = decode(&bytes);
        assert_eq!(decoded.text, source);
        assert_eq!(decoded.encoding, TextEncoding::Utf16Le);
    }

    #[test]
    fn encode_reports_loss_for_unrepresentable_chars() {
        // Эмодзи нет в cp1251: кодирование должно сообщить о потере.
        let (_, lost) = encode(
            "😀",
            TextEncoding::Other(WINDOWS_1251),
            LineEnding::Lf,
            false,
        );
        assert!(lost);
    }

    #[test]
    fn encoding_names_parse() {
        assert_eq!(TextEncoding::from_name("utf-8"), Some(TextEncoding::Utf8));
        assert_eq!(TextEncoding::from_name("UTF-8"), Some(TextEncoding::Utf8));
        assert_eq!(
            TextEncoding::from_name("cp1251"),
            Some(TextEncoding::Other(WINDOWS_1251))
        );
        assert_eq!(
            TextEncoding::from_name("windows-1251"),
            Some(TextEncoding::Other(WINDOWS_1251))
        );
        assert_eq!(
            TextEncoding::from_name("gbk"),
            Some(TextEncoding::Other(GBK))
        );
        assert_eq!(
            TextEncoding::from_name("shift_jis"),
            Some(TextEncoding::Other(SHIFT_JIS))
        );
        assert_eq!(
            TextEncoding::from_name("euc-jp"),
            Some(TextEncoding::Other(EUC_JP))
        );
        assert_eq!(
            TextEncoding::from_name("euc-kr"),
            Some(TextEncoding::Other(EUC_KR))
        );
        assert_eq!(
            TextEncoding::from_name("big5"),
            Some(TextEncoding::Other(BIG5))
        );
        assert_eq!(
            TextEncoding::from_name("gb18030"),
            Some(TextEncoding::Other(GB18030))
        );
        assert_eq!(TextEncoding::from_name("nonsense"), None);
    }

    #[test]
    fn line_ending_names() {
        assert_eq!(LineEnding::from_str("lf"), Some(LineEnding::Lf));
        assert_eq!(LineEnding::from_str("crlf"), Some(LineEnding::Crlf));
        assert_eq!(LineEnding::from_str("cr"), Some(LineEnding::Cr));
        assert_eq!(LineEnding::from_str("x"), None);
    }
}
