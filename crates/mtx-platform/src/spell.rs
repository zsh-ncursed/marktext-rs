//! Проверка орфографии (§4.12): словарь языка, пользовательские слова и разбор
//! текста на слова.
//!
//! Своего словаря в дистрибутиве нет: используются системные словари hunspell
//! (`/usr/share/hunspell`, `/usr/share/myspell`, `~/Library/Spelling` и т.п.).
//! Файл `.dic` — это список основ слов; регулярные формы проверяются простыми
//! окончаниями (`-s`, `-ed`, `-ing`, `-ly` и т.п.). Аффиксные правила `.aff`
//! не разбираются: слово, которое не удалось объяснить окончанием, отмечается —
//! это заметная ошибка, а не пропущенная.
//!
//! Если словаря языка нет, проверка молчит: `dictionary: false` в ответе
//! говорит интерфейсу, что подсвечивать нечего.
//!
//! Код (` ``` `, `` ` ``, `<html>`), ссылки и числа из проверки исключаются:
//! это не слова естественного языка.

use std::collections::{BTreeSet, HashSet};
use std::fs;
use std::path::PathBuf;

use serde_json::{json, Value};

/// Язык → возможные имена файлов словаря в порядке предпочтения.
fn file_names(language: &str) -> Vec<String> {
    match language {
        "en" => vec!["en_US".into(), "en_GB".into(), "en".into()],
        "ru" => vec!["ru_RU".into(), "ru".into()],
        "de" => vec!["de_DE".into(), "de".into()],
        "es" => vec!["es_ES".into(), "es".into()],
        "fr" => vec!["fr_FR".into(), "fr".into()],
        "it" => vec!["it_IT".into(), "it".into()],
        "pt" => vec!["pt_PT".into(), "pt_BR".into(), "pt".into()],
        "pl" => vec!["pl_PL".into(), "pl".into()],
        "nl" => vec!["nl_NL".into(), "nl".into()],
        "tr" => vec!["tr_TR".into(), "tr".into()],
        "zh-CN" => vec!["zh_CN".into(), "zh".into()],
        "zh-TW" => vec!["zh_TW".into(), "zh".into()],
        "ja" => vec!["ja_JP".into(), "ja".into()],
        "ko" => vec!["ko_KR".into(), "ko".into()],
        other => vec![other.to_owned()],
    }
}

/// Каталоги словарей: переменная окружения, затем системные пути.
pub fn dictionary_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(dir) = std::env::var_os("MTX_DICT_DIR") {
        dirs.push(PathBuf::from(dir));
    }
    #[cfg(target_os = "macos")]
    dirs.push(PathBuf::from("/Library/Spelling"));
    #[cfg(not(target_os = "macos"))]
    {
        dirs.push(PathBuf::from("/usr/share/hunspell"));
        dirs.push(PathBuf::from("/usr/share/myspell"));
        dirs.push(PathBuf::from("/usr/share/myspell/dicts"));
        dirs.push(PathBuf::from("/usr/local/share/hunspell"));
        if let Some(home) = std::env::var_os("HOME") {
            dirs.push(PathBuf::from(&home).join(".local/share/hunspell"));
            dirs.push(PathBuf::from(home).join(".hunspell"));
        }
    }
    dirs
}

/// Первый найденный словарь языка.
pub fn find_dictionary(language: &str) -> Option<PathBuf> {
    for dir in dictionary_dirs() {
        for name in file_names(language) {
            let path = dir.join(format!("{name}.dic"));
            if path.is_file() {
                return Some(path);
            }
        }
    }
    None
}

/// Разбирает `.dic`: первая строка — число слов, дальше `основа/ФЛАГИ`.
pub fn parse_dic(text: &str) -> HashSet<String> {
    let mut words = HashSet::new();
    for (index, line) in text.lines().enumerate() {
        let line = line.trim();
        if index == 0 && line.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let base = line.split('/').next().unwrap_or(line).trim();
        if base.is_empty() {
            continue;
        }
        words.insert(base.to_lowercase());
    }
    words
}

/// Окончания, которые считаются формой известной основы.
const SUFFIXES: &[&str] = &[
    "s", "es", "ed", "d", "ing", "er", "est", "ly", "'s", "ies", "ied", "ier", "iest", "ment",
    "ness", "tion", "able",
];

impl Default for Spell {
    fn default() -> Self {
        Self {
            language: "en".to_owned(),
            words: HashSet::new(),
            user: HashSet::new(),
        }
    }
}

/// Словарь языка и пользовательские слова.
#[derive(Debug)]
pub struct Spell {
    pub language: String,
    words: HashSet<String>,
    user: HashSet<String>,
}

impl Spell {
    /// Загружает системный словарь языка и пользовательские слова.
    pub fn load(language: &str) -> Self {
        let words = find_dictionary(language)
            .and_then(|path| fs::read_to_string(path).ok())
            .map(|text| parse_dic(&text))
            .unwrap_or_default();
        let user = user_dictionary(language);
        Self {
            language: language.to_owned(),
            words,
            user,
        }
    }

    /// Есть ли словарь для проверки: без него ошибки не определяются.
    pub fn has_dictionary(&self) -> bool {
        !self.words.is_empty()
    }

    /// Слово известно словарю (с простыми формами и пользовательским списком).
    pub fn known(&self, word: &str) -> bool {
        let lower = word.to_lowercase();
        if self.user.contains(&lower) || self.words.contains(&lower) {
            return true;
        }
        // Формы: `-ies` → `y`, `-ied` → `y`, остальные — отсечение окончания.
        for suffix in SUFFIXES {
            if let Some(stem) = lower.strip_suffix(suffix) {
                if !stem.is_empty() && self.words.contains(stem) {
                    return true;
                }
                if *suffix == "ies" || *suffix == "ied" {
                    let stem = format!("{stem}y");
                    if self.words.contains(&stem) {
                        return true;
                    }
                }
            }
        }
        // Удвоенная согласная перед окончанием: `running` → `run`.
        if let Some(stem) = lower.strip_suffix("ing") {
            let chars: Vec<char> = stem.chars().collect();
            if chars.len() > 2 {
                let last = chars[chars.len() - 1];
                let before = chars[chars.len() - 2];
                if last == before && self.words.contains(&stem[..stem.len() - last.len_utf8()]) {
                    return true;
                }
            }
        }
        false
    }

    /// Неизвестные слова текста: без повторов, в нижнем регистре, по алфавиту.
    pub fn unknown_in(&self, text: &str) -> Vec<String> {
        if !self.has_dictionary() {
            return Vec::new();
        }
        let mut unknown = BTreeSet::new();
        for word in words_of(text) {
            if !self.known(&word) {
                unknown.insert(word.to_lowercase());
            }
        }
        unknown.into_iter().collect()
    }

    /// Добавляет слово в пользовательский словарь и сохраняет его.
    pub fn add_word(&mut self, word: &str) {
        let word = word.trim().to_lowercase();
        if word.is_empty() {
            return;
        }
        self.user.insert(word);
        save_user_dictionary(&self.language, &self.user);
    }

    /// Все пользовательские слова языка.
    pub fn user_words(&self) -> Vec<String> {
        self.user.iter().cloned().collect()
    }
}

/// Путь пользовательского словаря: `<config>/marktext-rs/dictionary.json`.
pub fn user_dictionary_path() -> Option<PathBuf> {
    crate::geometry::path().map(|path| path.with_file_name("dictionary.json"))
}

/// Пользовательские слова языка из файла `{язык: [слова]}`.
pub fn user_dictionary(language: &str) -> HashSet<String> {
    let Some(path) = user_dictionary_path() else {
        return HashSet::new();
    };
    let Ok(text) = fs::read_to_string(path) else {
        return HashSet::new();
    };
    let Ok(Value::Object(object)) = serde_json::from_str::<Value>(&text) else {
        return HashSet::new();
    };
    object
        .get(language)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_lowercase)
                .collect()
        })
        .unwrap_or_default()
}

/// Перезаписывает словарь языка, сохраняя остальные языки.
fn save_user_dictionary(language: &str, words: &HashSet<String>) {
    let Some(path) = user_dictionary_path() else {
        return;
    };
    let mut object = fs::read_to_string(&path)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|value| value.as_object().cloned())
        .unwrap_or_default();
    let mut list: Vec<String> = words.iter().cloned().collect();
    list.sort();
    object.insert(language.to_owned(), json!(list));
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Err(error) = crate::files::write_atomic(&path, &Value::Object(object).to_string()) {
        eprintln!("[spell] словарь не сохранён: {}", error.message);
    }
}

/// Слова естественного языка из текста: без кода, ссылок, HTML и чисел.
pub fn words_of(text: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut fence = false;
    let mut code = false;
    let mut word = String::new();
    let chars: Vec<char> = text.chars().collect();
    let mut index = 0;
    while index < chars.len() {
        let char = chars[index];
        // Ссылка пропускается целиком: адрес — не слово естественного языка.
        if let Some(next) = skip_url(&chars, index) {
            push_word(&mut word, &mut words);
            index = next;
            continue;
        }
        // Блок кода целиком пропускается: это не текст для проверки.
        // Три обратные кавычки открывают и закрывают блок, одна — строку кода.
        if char == '`' {
            let run = chars[index..].iter().take_while(|c| **c == '`').count();
            if run >= 3 {
                fence = !fence;
            } else if !fence {
                code = !code;
            }
            index += run;
            continue;
        }
        if fence || code {
            index += 1;
            continue;
        }
        if char == '<' {
            // HTML-тег: до закрывающей скобки.
            if let Some(end) = chars[index..].iter().position(|c| *c == '>') {
                index += end + 1;
                continue;
            }
        }
        if char.is_alphabetic() {
            word.push(char);
        } else if char == '\'' || char == '-' {
            // Апостроф и дефис внутри слова: `don't`, `well-known`.
            if !word.is_empty() {
                word.push(char);
            }
        } else {
            push_word(&mut word, &mut words);
        }
        index += 1;
    }
    push_word(&mut word, &mut words);
    words
}

/// Конец ссылки, если с `index` начинается адрес: до пробела или закрывающей скобки.
fn skip_url(chars: &[char], index: usize) -> Option<usize> {
    let prefix = ["https://", "http://", "ftp://", "mailto:", "www."]
        .into_iter()
        .find(|prefix| {
            prefix
                .chars()
                .enumerate()
                .all(|(offset, expected)| chars.get(index + offset) == Some(&expected))
        })?;
    let mut end = index + prefix.chars().count();
    while end < chars.len() {
        let char = chars[end];
        if char.is_whitespace() || matches!(char, ')' | '>' | '"' | ']' | '}' | ',' | ';') {
            break;
        }
        end += 1;
    }
    Some(end)
}

fn push_word(word: &mut String, words: &mut Vec<String>) {
    let value = word
        .trim_matches(|c: char| c == '\'' || c == '-')
        .to_owned();
    word.clear();
    if value.chars().count() < 3 {
        return;
    }
    // Числа и слова с цифрами не проверяются.
    if value.chars().any(|c| c.is_ascii_digit()) {
        return;
    }
    words.push(value);
}

/// Ответ `spell.check`: неизвестные слова и наличие словаря.
pub fn check(language: &str, text: &str) -> Value {
    let spell = Spell::load(language);
    json!({
        "words": spell.unknown_in(text),
        "dictionary": spell.has_dictionary(),
        "language": language,
    })
}

/// Ответ `spell.add`: слово принято, словарь языка сохранён.
pub fn add(language: &str, word: &str) -> Value {
    let mut spell = Spell::load(language);
    spell.add_word(word);
    json!({ "words": spell.user_words(), "language": language })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    /// Тот же `.dic`, но из указанного каталога: вход для тестов.
    fn dictionary_in_dir(dir: &Path, language: &str) -> Option<PathBuf> {
        file_names(language)
            .into_iter()
            .map(|name| dir.join(format!("{name}.dic")))
            .find(|path| path.is_file())
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mtx-spell-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("временный каталог");
        dir
    }

    #[test]
    fn parses_dic_words_and_flags() {
        let words = parse_dic("3\nhello/S!\nworld\n# комментарий\nrun/ABC\n");
        assert!(words.contains("hello"));
        assert!(words.contains("world"));
        assert!(words.contains("run"));
        assert_eq!(words.len(), 3, "число слов и комментарии пропускаются");
    }

    #[test]
    fn known_word_accepts_simple_forms() {
        let spell = Spell {
            language: "en".into(),
            words: ["run", "hello", "city"]
                .iter()
                .map(|word| word.to_string())
                .collect(),
            user: HashSet::new(),
        };
        assert!(spell.known("hello"));
        assert!(spell.known("Hello"));
        assert!(spell.known("running"), "удвоенная согласная");
        assert!(spell.known("runs"));
        assert!(spell.known("cities"), "-ies → y");
        assert!(!spell.known("hellosx"));
        assert!(!spell.known("спасибо"));
    }

    #[test]
    fn skips_code_urls_and_numbers() {
        let text = "Привет `code block words` и ```\nfenced words\n```\n\
                    ссылка https://example.org/page и <span class=\"marker\">hello</span> 12345";
        let words = words_of(text);
        assert!(words.contains(&"hello".to_owned()));
        assert!(
            !words.iter().any(|word| word.contains("example")),
            "URL пропущен"
        );
        assert!(
            !words.iter().any(|word| word == "fenced"),
            "блок кода пропущен"
        );
        assert!(!words.iter().any(|word| word == "12345"), "числа пропущены");
        assert!(
            !words.iter().any(|word| word == "marker"),
            "HTML-атрибут пропущен"
        );
        assert!(
            !words.iter().any(|word| word == "span"),
            "имя тега пропущено"
        );
    }

    #[test]
    fn hyphens_and_apostrophes_stay_inside_words() {
        let words = words_of("don't stop well-known");
        assert!(words.contains(&"don't".to_owned()));
        assert!(words.contains(&"well-known".to_owned()));
    }

    #[test]
    fn unknown_words_are_unique_and_sorted() {
        let spell = Spell {
            language: "en".into(),
            words: ["hello"].iter().map(|word| word.to_string()).collect(),
            user: HashSet::new(),
        };
        let unknown = spell.unknown_in("Hello zzz aaa zzz");
        assert_eq!(unknown, vec!["aaa".to_owned(), "zzz".to_owned()]);
    }

    #[test]
    fn without_dictionary_nothing_is_flagged() {
        let spell = Spell {
            language: "xx".into(),
            words: HashSet::new(),
            user: HashSet::new(),
        };
        assert!(!spell.has_dictionary());
        assert!(spell.unknown_in("любое слово").is_empty());
    }

    #[test]
    fn finds_dictionary_in_directory() {
        let dir = temp_dir("dic");
        fs::write(dir.join("en_US.dic"), "1\nhello\n").expect("словарь");
        assert!(dictionary_in_dir(&dir, "en").is_some());
        assert!(dictionary_in_dir(&dir, "ru").is_none());
        let _ = fs::remove_dir_all(dir);
    }
}
