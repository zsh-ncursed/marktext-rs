# ADR-007: расширения Mark Text в `mtx-markdown`

- Статус: принято
- Дата: 2026-12-11
- Связано: §4.1.3, §5.2, §5.5, §9.3 ТЗ (`docs/SPEC.md`)

## Контекст

Поддержка CommonMark/GFM не покрывает синтаксис Mark Text: математика,
front matter, подсветка, индексы, GitHub Alerts, GitLab-диффы, emoji, якоря
заголовков и диаграммы. При этом конформансные прогоны должны оставаться
строгими: включение расширений меняет результат на фикстурах CommonMark/GFM.

`comrak` 1.4 поддерживает часть расширений нативно, но не имеет собственных
AST-узлов для GitLab-диффов и не различает четыре разделителя front matter
Mark Text. Сериализатор `comrak` также экранирует `{+`/`[-`, что разрушает
исходный текст при round-trip.

## Решение

Введены два независимых уровня опций:

1. `Profile` (`CommonMark`, `Gfm`) — строгий конформанс. Он используется
   тестами `tests/conformance.rs` и не включает расширения Mark Text.
2. `ParseOptions` + `Extensions` — документный профиль. По умолчанию
   `ParseOptions::marktext()` включает GFM и все расширения §4.1.3; каждым
   расширением можно управлять отдельно.

Отображение синтаксиса:

| Синтаксис | Механизм |
| --- | --- |
| `$…$`, `$$…$$`, fenced `$$` | `extension.math_dollars`, `math_dollars_block` |
| ``$`…`$``, ```math | `extension.math_code` |
| `\(…\)`, `\[…\]` | `extension.math_latex` |
| Front matter `---`, `+++`, `;;;`, `{ … }` | отделение блока до парсинга, сохранение raw-текста и разделителя |
| GitHub Alerts | `extension.alerts` |
| `^sup^`, `~sub~`, `==mark==` | `extension.superscript`, `subscript`, `highlight` |
| `<u>…</u>` | перезапись в `__…__` с `extension.underline` |
| `{+new+}`, `[-old-]` | перезапись в `++…++` / `~~…~~` для HTML; обратимые токены для сериализации |
| `:smile:` | `extension.shortcodes` (feature `shortcodes`) |
| Якоря заголовков | `extension.header_id_prefix` плюс собственный список `Heading` с уникальными slug |
| `mermaid`, `flowchart`, `plantuml`, `vega`, `vega-lite` | метаданные `CodeBlock`/`Diagram`; рендер — отдельный этап в WebView |

HTML и метаданные строятся из одного разбора: `parse_document()` возвращает
`Document { html, front_matter, headings, code_blocks, diagrams }`. Это
исключает расхождение между outline, экспортом и подсветкой Language selector.

## Round-trip

Для документного профиля действуют те же два критерия, что и в ADR-006:
идемпотентность сериализации и равенство XML AST. Front matter и GitLab-диффы
сохраняются побайтово: первый — за счёт отдельного `raw`/`separator`, второй —
за счёт защитных токенов, которые комрак не экранирует.

## Последствия

- Конформанс CommonMark/GFM не зависит от расширений Mark Text.
- Ядро отдаёт UI готовые slug заголовков и язык каждой fence, не требуя
  второго парсера.
- Фактический рендер математики и диаграмм остаётся за frontend: ядро производит
  семантический HTML и метаданные, но не загружает KaTeX/Mermaid.
- Подсветка кода через `syntect` и рендер диаграмм будут подключены на этапе
  экспорта/Stage 4; текущий этап фиксирует корректный разбор и round-trip.
