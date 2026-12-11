# Конформанс `mtx-markdown`

Отчёт генерируется командой:

```bash
cargo run -p mtx-markdown --bin conformance-report
```

Результат — `docs/conformance-report.json` с полным списком расхождений.
Фикстуры: `tests/conformance/commonmark-0.31-spec.txt` (CommonMark 0.31.2,
652 примера) и `tests/conformance/gfm-spec.txt` (GFM, 672 примера).
Тесты `crates/mtx-markdown/tests/conformance.rs` проверяют порог §9.3 —
не ниже 97 % для каждого профиля.

| Профиль | Совпало | Всего | Процент | Порог |
| --- | ---: | ---: | ---: | ---: |
| CommonMark 0.31.2 | 652 | 652 | **100 %** | 97 % |
| GFM | 656 | 672 | **97,62 %** | 97 % |

## Природа расхождений GFM

16 расхождений — это различия HTML-рендерера, а не разбора. В отчёте
сохранены исходный пример, ожидаемый и фактический HTML:

- task-list: `<input disabled="" type="checkbox">` против
  `<input type="checkbox" disabled="" />` — порядок атрибутов и self-closing;
- восемь примеров вложенного акцента (`__foo, __bar__, baz__`) — comrak
  строит более глубокую вложенность `<strong>`;
- autolink extension: `http://example.com` и `foo@bar.example.com` —
  GitHub в этих примерах оставляет текст, comrak превращает его в ссылку;
- raw HTML tag filter (`<title>`, `<style>`, `<xmp>`) — comrak 1.4 не
  фильтрует эти теги в рендерере.

Структура документа во всех случаях разбирается корректно; при экспорте
эти различия следует учитывать отдельно. Повышение процента потребует либо
нормализации HTML перед сравнением (по образцу `test/normalize.py` из
commonmark-spec), либо изменения настроек рендерера.

## Расширения Mark Text

Расширения §4.1.3 проверяются отдельно от конформансных профилей:
`crates/mtx-markdown/tests/extensions.rs`. Документный профиль
`ParseOptions::marktext()` включает GFM и расширения, а строгий
`ParseOptions::strict(Profile)` оставляет фикстуры CommonMark/GFM неизменными.

Покрыты:

- математика (`$…$`, `$$…$$`, `\(…\)`, `\[…\]`, ``$`…`$`` и ```math);
- front matter с разделителями `---`, `+++`, `;;;` и `{ … }`;
- GitHub Alerts;
- `^sup^`, `~sub~`, `==highlight==`, `<u>…</u>`;
- GitLab-диффы `{+new+}` / `[-old-]`;
- emoji-шорткоды;
- якоря и список заголовков для TOC;
- метаданные языков code fence и диаграммных блоков.

Рендер математики и диаграмм выполняется во frontend на этапе 2/4; ядро
гарантирует корректный HTML, метаданные и round-trip исходного текста.
Подробности — [ADR-007](ADR/ADR-007-markdown-extensions.md).
