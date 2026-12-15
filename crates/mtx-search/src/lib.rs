//! Дерево проекта, поиск по папке и список файлов для quick open (§4.6, §4.7).
//!
//! Крейт ничего не знает ни об окне, ни о протоколе: на вход пути и параметры,
//! на выход записи и найденные строки. Обход каталогов — потоковый: поиск
//! отдаёт результат по файлу через `sink`, поэтому интерфейс получает первые
//! совпадения, не дожидаясь конца обхода (FR-SEARCH-2).
//!
//! Отмена — `AtomicBool`: фоновая нить проверяет его перед каждым файлом.

use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

/// Запись дерева: имя, путь относительно корня проекта и признак каталога.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    /// Время изменения, мс с эпохи: нужно сортировке `modified` (§4.6).
    pub modified: Option<u64>,
    /// Время создания, мс с эпохи: нужно сортировке `created` (§4.6).
    pub created: Option<u64>,
}

/// Порядок сортировки дерева (§4.6).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum SortBy {
    /// По имени без учёта регистра.
    #[default]
    Title,
    /// По времени изменения.
    Modified,
    /// По времени создания.
    Created,
}

impl SortBy {
    /// Разбор значения из интерфейса; неизвестное даёт порядок по имени.
    pub fn parse(text: &str) -> Self {
        match text {
            "modified" => Self::Modified,
            "created" => Self::Created,
            _ => Self::Title,
        }
    }
}

/// Что показывать в дереве.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TreeOptions {
    pub show_hidden: bool,
    pub sort_by: SortBy,
    pub sort_desc: bool,
    /// Glob-шаблоны исключений (`treePathExcludePatterns`).
    pub exclusions: Vec<String>,
}

/// Каталоги, которые не обходим при поиске и не показываем в дереве по
/// умолчанию: служебные данные систем контроля версий и сборки.
const IGNORED_DIRS: [&str; 5] = [".git", ".hg", ".svn", "node_modules", "target"];

/// Проверяет, что относительный путь не пытается выйти из корня.
fn safe_relative(path: &str) -> bool {
    Path::new(path)
        .components()
        .all(|component| matches!(component, Component::Normal(_) | Component::CurDir))
}

/// Список одного каталога: каталоги первыми, затем файлы, по алфавиту без
/// учёта регистра. `rel` — путь относительно корня, пустая строка — сам корень.
pub fn list_dir(root: &Path, rel: &str, options: &TreeOptions) -> io::Result<Vec<Entry>> {
    if !safe_relative(rel) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "путь выходит за пределы проекта",
        ));
    }
    let dir = if rel.is_empty() {
        root.to_path_buf()
    } else {
        root.join(rel)
    };
    let mut entries: Vec<Entry> = Vec::new();
    for item in fs::read_dir(&dir)? {
        let item = item?;
        let name = item.file_name().to_string_lossy().into_owned();
        if !options.show_hidden && name.starts_with('.') {
            continue;
        }
        // Каталоги сборки и репозиториев показываем только при явном запросе:
        // иначе дерево проекта начинается с `node_modules`.
        if !options.show_hidden && IGNORED_DIRS.contains(&name.as_str()) {
            continue;
        }
        let file_type = match item.file_type() {
            Ok(file_type) => file_type,
            Err(_) => continue,
        };
        // Симлинки показываем как файлы: переход по ним — отдельное действие.
        let is_dir = file_type.is_dir();
        let path = if rel.is_empty() {
            name.clone()
        } else {
            format!("{rel}/{name}")
        };
        if excluded(&path, &options.exclusions) {
            continue;
        }
        let metadata = item.metadata().ok();
        let modified = metadata
            .as_ref()
            .and_then(|meta| meta.modified().ok())
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as u64);
        let created = metadata
            .as_ref()
            .and_then(|meta| meta.created().ok())
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as u64);
        entries.push(Entry {
            name,
            path,
            is_dir,
            modified,
            created,
        });
    }
    sort_entries(&mut entries, options);
    Ok(entries)
}

/// Каталоги всегда выше файлов; внутри группы — выбранный порядок (§4.6).
/// При равенстве ключей (или отсутствии времени) порядок добирается по имени,
/// чтобы список не «прыгал» между запросами.
fn sort_entries(entries: &mut [Entry], options: &TreeOptions) {
    entries.sort_by(|a, b| {
        let key = match options.sort_by {
            SortBy::Title => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
            SortBy::Modified => a.modified.unwrap_or(0).cmp(&b.modified.unwrap_or(0)),
            SortBy::Created => a.created.unwrap_or(0).cmp(&b.created.unwrap_or(0)),
        };
        let key = if options.sort_desc {
            key.reverse()
        } else {
            key
        };
        b.is_dir
            .cmp(&a.is_dir)
            .then(key)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
}

/// Запрос поиска по папке.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchQuery {
    pub text: String,
    pub case_sensitive: bool,
    pub whole_word: bool,
}

/// Ограничения обхода.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchOptions {
    /// Файлы больше этого размера не читаем (`searchMaxFileSize`).
    pub max_file_size: u64,
    /// Показывать и искать в скрытых файлах и каталогах.
    pub include_hidden: bool,
    /// Уважать служебные каталоги (`.git`, `node_modules`, `target`).
    pub respect_ignore: bool,
    /// Переходить по симлинкам каталогов.
    pub follow_symlinks: bool,
    /// Glob-шаблоны исключений (`searchExclusions`).
    pub exclusions: Vec<String>,
}

impl Default for SearchOptions {
    fn default() -> Self {
        Self {
            max_file_size: 2 * 1024 * 1024,
            include_hidden: false,
            respect_ignore: true,
            follow_symlinks: false,
            exclusions: Vec::new(),
        }
    }
}

/// Одно совпадение: строка (с единицы), колонка (с единицы) и текст строки.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Hit {
    pub line: u32,
    pub column: u32,
    pub text: String,
}

/// Совпадения в одном файле — единица потоковой выдачи.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileHits {
    pub path: String,
    pub hits: Vec<Hit>,
}

/// Итог обхода.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Summary {
    pub scanned: u64,
    pub matched: u64,
    pub hits: u64,
    pub cancelled: bool,
}

/// Сколько совпадений отдаём на файл: дальше это уже не навигация, а шум.
const MAX_HITS_PER_FILE: usize = 200;
/// Сколько байт проверяем на двоичность.
const BINARY_PROBE: usize = 8192;
/// Длина строки результата в байтах: интерфейсу хватает окна вокруг совпадения.
const MAX_LINE_BYTES: usize = 400;

fn is_hidden(name: &str) -> bool {
    name.starts_with('.')
}

/// Простой glob: `*` — любые символы кроме `/`, `**` — любые, `?` — один символ.
/// Сравнение по всему пути относительно корня.
pub fn matches_glob(pattern: &str, path: &str) -> bool {
    fn walk(pattern: &[u8], text: &[u8]) -> bool {
        match pattern.first() {
            None => text.is_empty(),
            Some(b'*') => {
                if pattern.get(1) == Some(&b'*') {
                    // `**` перекрывает разделители: пробуем любую длину.
                    let rest = &pattern[2..];
                    (0..=text.len()).any(|skip| walk(rest, &text[skip..]))
                } else {
                    let rest = &pattern[1..];
                    let mut index = 0;
                    loop {
                        if walk(rest, &text[index..]) {
                            return true;
                        }
                        if index >= text.len() || text[index] == b'/' {
                            return false;
                        }
                        index += 1;
                    }
                }
            }
            Some(b'?') => match text.first() {
                Some(byte) if *byte != b'/' => walk(&pattern[1..], &text[1..]),
                _ => false,
            },
            Some(byte) => match text.first() {
                Some(other) if byte == other => walk(&pattern[1..], &text[1..]),
                _ => false,
            },
        }
    }
    walk(pattern.as_bytes(), path.as_bytes())
}

/// Подходит ли путь под исключения. Шаблон без `/` сравнивается и с именем
/// файла, и с любым его сегментом: `*.md` исключает Markdown на любой глубине.
fn excluded(path: &str, patterns: &[String]) -> bool {
    patterns.iter().any(|pattern| {
        if pattern.contains('/') {
            matches_glob(pattern, path)
        } else {
            path.split('/').any(|part| matches_glob(pattern, part))
        }
    })
}

/// Строка не должна обрываться посередине UTF-8-символа.
fn truncate_line(line: &str) -> String {
    if line.len() <= MAX_LINE_BYTES {
        return line.to_owned();
    }
    let mut end = MAX_LINE_BYTES;
    while end > 0 && !line.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &line[..end])
}

/// Границы слова: буквы, цифры и `_` считаются частью слова (кириллица тоже).
fn word_boundary(text: &str, from: usize, to: usize) -> bool {
    let before = text[..from].chars().next_back();
    let after = text[to..].chars().next();
    let is_word = |ch: Option<char>| ch.is_some_and(|ch| ch.is_alphanumeric() || ch == '_');
    !is_word(before) && !is_word(after)
}

/// Ищет совпадения в строке; возвращает байтовые позиции.
fn find_in_line(line: &str, query: &SearchQuery) -> Vec<usize> {
    let mut found = Vec::new();
    if query.text.is_empty() {
        return found;
    }
    if query.case_sensitive {
        let mut from = 0;
        while let Some(index) = line[from..].find(&query.text) {
            let start = from + index;
            let end = start + query.text.len();
            if !query.whole_word || word_boundary(line, start, end) {
                found.push(start);
            }
            from = end.max(start + 1);
            if from >= line.len() {
                break;
            }
        }
        return found;
    }
    // Без учёта регистра: сравниваем в нижнем регистре, но позиции берём из
    // исходной строки. `to_lowercase` может менять длину, поэтому идём по
    // символам и сверяем срез той же длины, что и запрос в нижнем регистре.
    let needle = query.text.to_lowercase();
    let needle_len = needle.chars().count();
    if needle_len == 0 {
        return found;
    }
    let chars: Vec<(usize, char)> = line.char_indices().collect();
    let mut index = 0;
    while index + needle_len <= chars.len() {
        let start = chars[index].0;
        let end = if index + needle_len < chars.len() {
            chars[index + needle_len].0
        } else {
            line.len()
        };
        let candidate = &line[start..end];
        if candidate.to_lowercase() == needle
            && (!query.whole_word || word_boundary(line, start, end))
        {
            found.push(start);
            index += needle_len;
            continue;
        }
        index += 1;
    }
    found
}

/// Совпадения в тексте файла.
pub fn search_text(text: &str, query: &SearchQuery) -> Vec<Hit> {
    let mut hits = Vec::new();
    for (number, line) in text.lines().enumerate() {
        if hits.len() >= MAX_HITS_PER_FILE {
            break;
        }
        for offset in find_in_line(line, query) {
            let column = line[..offset].chars().count() + 1;
            hits.push(Hit {
                line: number as u32 + 1,
                column: column as u32,
                text: truncate_line(line.trim_end()),
            });
            if hits.len() >= MAX_HITS_PER_FILE {
                break;
            }
        }
    }
    hits
}

/// Двоичный файл: NUL в начале содержимого.
fn looks_binary(bytes: &[u8]) -> bool {
    bytes.iter().take(BINARY_PROBE).any(|byte| *byte == 0)
}

fn walk(
    dir: &Path,
    rel: &str,
    options: &SearchOptions,
    cancel: &AtomicBool,
    on_file: &mut dyn FnMut(&Path, &str) -> bool,
) -> io::Result<()> {
    let mut children: Vec<(PathBuf, String, bool)> = Vec::new();
    for item in fs::read_dir(dir)? {
        let item = item?;
        let name = item.file_name().to_string_lossy().into_owned();
        if !options.include_hidden && is_hidden(&name) {
            continue;
        }
        if options.respect_ignore && IGNORED_DIRS.contains(&name.as_str()) {
            continue;
        }
        let path = if rel.is_empty() {
            name.clone()
        } else {
            format!("{rel}/{name}")
        };
        if excluded(&path, &options.exclusions) {
            continue;
        }
        let metadata = match fs::symlink_metadata(item.path()) {
            Ok(metadata) => metadata,
            Err(_) => continue,
        };
        let is_dir = if metadata.file_type().is_symlink() {
            // Симлинк: в каталог идём только по разрешению.
            options.follow_symlinks && item.path().is_dir()
        } else {
            metadata.is_dir()
        };
        children.push((item.path(), path, is_dir));
    }
    // Стабильный порядок обхода: результаты не «прыгают» между запусками.
    children.sort_by(|a, b| a.1.cmp(&b.1));

    for (path, rel_path, is_dir) in children {
        if cancel.load(Ordering::Relaxed) {
            return Ok(());
        }
        if is_dir {
            // Нечитаемый подкаталог (права, гонка) не должен обрывать обход.
            let _ = walk(&path, &rel_path, options, cancel, on_file);
        } else if !on_file(&path, &rel_path) {
            return Ok(());
        }
    }
    Ok(())
}

/// Поиск по папке. `sink` вызывается для каждого файла с совпадениями;
/// возвращает `false`, чтобы остановить обход (лимит или отмена).
pub fn search(
    root: &Path,
    query: &SearchQuery,
    options: &SearchOptions,
    cancel: &AtomicBool,
    mut sink: impl FnMut(FileHits) -> bool,
) -> Summary {
    let mut summary = Summary::default();
    if query.text.is_empty() {
        return summary;
    }
    let result = walk(root, "", options, cancel, &mut |path, rel| {
        if cancel.load(Ordering::Relaxed) {
            return false;
        }
        let metadata = match fs::metadata(path) {
            Ok(metadata) => metadata,
            Err(_) => return true,
        };
        if metadata.len() > options.max_file_size {
            return true;
        }
        let bytes = match fs::read(path) {
            Ok(bytes) => bytes,
            Err(_) => return true,
        };
        summary.scanned += 1;
        if looks_binary(&bytes) {
            return true;
        }
        let Ok(text) = String::from_utf8(bytes) else {
            return true;
        };
        let hits = search_text(&text, query);
        if hits.is_empty() {
            return true;
        }
        summary.matched += 1;
        summary.hits += hits.len() as u64;
        sink(FileHits {
            path: rel.to_owned(),
            hits,
        })
    });
    if result.is_err() {
        summary.cancelled = cancel.load(Ordering::Relaxed);
    }
    summary.cancelled = summary.cancelled || cancel.load(Ordering::Relaxed);
    summary
}

/// Список файлов проекта для quick open (FR-SEARCH-3). Каталоги обходятся без
/// содержимого файлов; `limit` ограничивает выдачу, чтобы не строить индекс
/// на сотни тысяч путей.
pub fn collect_files(root: &Path, options: &SearchOptions, limit: usize) -> Vec<String> {
    let mut files = Vec::new();
    let cancel = AtomicBool::new(false);
    let _ = walk(root, "", options, &cancel, &mut |_path, rel| {
        files.push(rel.to_owned());
        files.len() < limit
    });
    files
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "mtx-search-{}-{label}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|time| time.as_nanos())
                    .unwrap_or_default()
            ));
            fs::create_dir_all(&path).expect("временный каталог");
            Self(path)
        }

        fn write(&self, name: &str, text: &str) {
            let path = self.0.join(name);
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).expect("каталог файла");
            }
            fs::write(path, text).expect("файл");
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn query(text: &str) -> SearchQuery {
        SearchQuery {
            text: text.to_owned(),
            case_sensitive: false,
            whole_word: false,
        }
    }

    #[test]
    fn list_dir_sorts_directories_first() {
        let dir = TempDir::new("list");
        dir.write("b.md", "");
        dir.write("a.md", "");
        fs::create_dir(dir.0.join("z")).expect("каталог");
        let entries = list_dir(&dir.0, "", &TreeOptions::default()).expect("список");
        let names: Vec<&str> = entries.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(names, ["z", "a.md", "b.md"]);
        assert!(entries[0].is_dir);
    }

    #[test]
    fn list_dir_hides_dot_files_and_ignored_dirs() {
        let dir = TempDir::new("hidden");
        dir.write(".secret", "");
        dir.write("note.md", "");
        fs::create_dir(dir.0.join(".git")).expect("git");
        fs::create_dir(dir.0.join("node_modules")).expect("modules");
        let visible = list_dir(&dir.0, "", &TreeOptions::default()).expect("список");
        assert_eq!(visible.len(), 1);
        assert_eq!(visible[0].name, "note.md");

        let all = list_dir(
            &dir.0,
            "",
            &TreeOptions {
                show_hidden: true,
                ..TreeOptions::default()
            },
        )
        .expect("список");
        let names: Vec<&str> = all.iter().map(|entry| entry.name.as_str()).collect();
        assert!(names.contains(&".secret"));
        assert!(names.contains(&".git"));
    }

    #[test]
    fn list_dir_sorts_by_modified_and_created() {
        let dir = TempDir::new("sort");
        dir.write("old.md", "a");
        dir.write("new.md", "b");
        let options = TreeOptions {
            sort_by: SortBy::Modified,
            ..TreeOptions::default()
        };
        let entries = list_dir(&dir.0, "", &options).expect("список");
        assert_eq!(entries.len(), 2);
        assert!(entries.iter().all(|entry| entry.modified.is_some()));
        assert!(entries.iter().all(|entry| entry.created.is_some()));

        let desc = TreeOptions {
            sort_by: SortBy::Modified,
            sort_desc: true,
            ..TreeOptions::default()
        };
        let entries = list_dir(&dir.0, "", &desc).expect("список");
        assert_eq!(entries.len(), 2);
    }

    #[test]
    fn list_dir_applies_exclusion_patterns() {
        let dir = TempDir::new("exclude");
        dir.write("keep.md", "");
        dir.write("skip.log", "");
        dir.write("docs/drop.md", "");
        let options = TreeOptions {
            exclusions: vec!["*.log".into(), "docs".into()],
            ..TreeOptions::default()
        };
        let entries = list_dir(&dir.0, "", &options).expect("список");
        let names: Vec<&str> = entries.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(names, ["keep.md"]);
    }

    #[test]
    fn sort_by_parses_known_values() {
        assert_eq!(SortBy::parse("modified"), SortBy::Modified);
        assert_eq!(SortBy::parse("created"), SortBy::Created);
        assert_eq!(SortBy::parse("title"), SortBy::Title);
        assert_eq!(SortBy::parse("что-то"), SortBy::Title);
    }

    #[test]
    fn list_dir_rejects_parent_traversal() {
        let dir = TempDir::new("traversal");
        assert!(list_dir(&dir.0, "../..", &TreeOptions::default()).is_err());
    }

    #[test]
    fn finds_case_insensitive_matches_with_line_and_column() {
        let hits = search_text("Первая строка\nвторая Строка тут\n", &query("строка"));
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].line, 1);
        assert_eq!(hits[0].column, 8);
        assert_eq!(hits[1].line, 2);
    }

    #[test]
    fn case_sensitive_search_skips_other_case() {
        let mut query = query("Строка");
        query.case_sensitive = true;
        let hits = search_text("Строка\nстрока\n", &query);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].line, 1);
    }

    #[test]
    fn whole_word_respects_cyrillic_boundaries() {
        let mut query = query("кот");
        query.whole_word = true;
        let hits = search_text("кот и котик, кот.\n", &query);
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].column, 1);
        assert_eq!(hits[1].column, 14);
    }

    #[test]
    fn search_walks_nested_directories_and_reports_relative_paths() {
        let dir = TempDir::new("walk");
        dir.write("a.md", "нет\n");
        dir.write("sub/b.md", "иголка тут\n");
        dir.write("sub/deep/c.md", "иголка и снова иголка\n");
        let cancel = AtomicBool::new(false);
        let mut files = Vec::new();
        let summary = search(
            &dir.0,
            &query("иголка"),
            &SearchOptions::default(),
            &cancel,
            |file| {
                files.push(file);
                true
            },
        );
        assert_eq!(summary.scanned, 3);
        assert_eq!(summary.matched, 2);
        assert_eq!(summary.hits, 3);
        assert_eq!(files[0].path, "sub/b.md");
        assert_eq!(files[1].path, "sub/deep/c.md");
    }

    #[test]
    fn search_skips_binary_large_and_hidden_files() {
        let dir = TempDir::new("filters");
        dir.write("text.md", "иголка\n");
        dir.write(".hidden.md", "иголка\n");
        dir.write("binary.md", "иголка\0\n");
        let cancel = AtomicBool::new(false);
        let options = SearchOptions {
            max_file_size: 4,
            ..SearchOptions::default()
        };
        let mut paths = Vec::new();
        let summary = search(&dir.0, &query("иголка"), &options, &cancel, |file| {
            paths.push(file.path);
            true
        });
        // `text.md` больше лимита в 4 байта — тоже пропущен.
        assert!(paths.is_empty(), "{paths:?}");
        assert_eq!(summary.scanned, 0);

        let options = SearchOptions::default();
        let summary = search(&dir.0, &query("иголка"), &options, &cancel, |file| {
            paths.push(file.path);
            true
        });
        assert_eq!(paths, ["text.md"]);
        assert_eq!(summary.scanned, 2);
    }

    #[test]
    fn exclusions_glob_skips_files_and_directories() {
        let dir = TempDir::new("exclusions");
        dir.write("keep.md", "иголка\n");
        dir.write("skip.md", "иголка\n");
        dir.write("vendor/lib.md", "иголка\n");
        let cancel = AtomicBool::new(false);
        let options = SearchOptions {
            exclusions: vec!["skip.md".into(), "vendor/**".into()],
            ..SearchOptions::default()
        };
        let mut paths = Vec::new();
        search(&dir.0, &query("иголка"), &options, &cancel, |file| {
            paths.push(file.path);
            true
        });
        assert_eq!(paths, ["keep.md"]);
    }

    #[test]
    fn cancellation_stops_the_walk() {
        let dir = TempDir::new("cancel");
        for index in 0..5 {
            dir.write(&format!("file{index}.md"), "иголка\n");
        }
        let cancel = AtomicBool::new(false);
        let mut seen = 0;
        let summary = search(
            &dir.0,
            &query("иголка"),
            &SearchOptions::default(),
            &cancel,
            |_| {
                seen += 1;
                false // sink сам просит остановиться
            },
        );
        assert_eq!(seen, 1);
        assert!(!summary.cancelled);
    }

    #[test]
    fn collect_files_respects_limit_and_ignores() {
        let dir = TempDir::new("collect");
        dir.write("a.md", "");
        dir.write("b.md", "");
        dir.write(".git/config", "");
        let files = collect_files(&dir.0, &SearchOptions::default(), 10);
        assert_eq!(files, ["a.md", "b.md"]);
        let limited = collect_files(&dir.0, &SearchOptions::default(), 1);
        assert_eq!(limited.len(), 1);
    }

    #[test]
    fn glob_matches_double_star_and_question_mark() {
        assert!(matches_glob("*.md", "note.md"));
        assert!(!matches_glob("*.md", "dir/note.md"));
        assert!(matches_glob("**/*.md", "dir/note.md"));
        assert!(matches_glob("dir/**", "dir/a/b.md"));
        assert!(matches_glob("note?.md", "note1.md"));
        assert!(!matches_glob("note?.md", "note.md"));
    }
}
