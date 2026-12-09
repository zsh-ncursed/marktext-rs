# Спайк этапа 0: оболочка на Rust + TypeScript-UI

Проверочная сборка к ТЗ `docs/SPEC.md` (шифр MT-RS-TZ-01), вариант A: ядро на Rust
(`tao` + `wry`), интерфейс на TypeScript (CodeMirror 6) в системном WebView (WebKitGTK).
Цель спайка — доказать, что связка работает и укладывается в бюджет запуска NFR-PERF-1.

## Что уже есть

| Крейт / каталог | Назначение |
| --- | --- |
| `crates/mtx-platform` | окно `tao`, WebView `wry`, схема `mtx://`, мост IPC |
| `crates/mtx-ipc` | конверт `{id, method, params}` → `{id, ok|error}`, события |
| `crates/mtx-assets` | встраивание `ui/dist` в бинарник (`include_dir!`) |
| `ui/` | CodeMirror 6, markdown-подсветка, HUD задержки ввода, Vite |

Ассеты отдаются по схеме `mtx://` из памяти процесса: HTTP-сервер не поднимается,
обращений к файловой системе на старте нет.

## Сборка и запуск

```bash
pnpm --dir ui install     # один раз
pnpm --dir ui build       # ui/dist, его встраивает build.rs
cargo build --release
MTX_TRACE=1 ./target/release/marktext-rs
```

`MTX_TRACE=1` печатает метки старта в stderr:

```
[boot] process-start 0
[boot] window-built 116
[boot] webview-built 255
[boot] page-load-started 591
[boot] page-load-finished 660
[ipc] <- {"id":1,"method":"app.ready","params":{"rendererMs":331}}
[boot] app-ready 850
[boot] renderer-ready 331
```

`app-ready` — момент, когда интерфейс прислал готовность через IPC; `renderer-ready` —
сколько миллисекунд на это потребовалось внутри страницы (`performance.now()`).
Разница между ними — стоимость доставки сообщения и планировщика.

Полная проверка одной командой: `scripts/smoke.sh` (собирает UI и ядро, гоняет окно
20 секунд и падает, если нет `app-ready` / `renderer-ready`).

## Замеры спайка (Linux, X11, release, прогретый кеш)

| Метка | Наблюдения, мс | Бюджет NFR-PERF-1 |
| --- | --- | --- |
| окно создано | 113–116 | — |
| WebView создан | 255–262 | — |
| страница загружена | 557–660 | — |
| интерфейс готов (`app-ready`) | 689–850 | ≤ 700 тёплый / ≤ 1200 холодный |

Тёплый запуск попадает в 700 мс не всегда: 689 и 850 — это разброс на одной машине,
поэтому гейт CI должен считать медиану нескольких прогонов, а не один.

Размеры бандла: `index-*.js` 4,00 кБ (gzip 2,11 кБ), `editor-*.js` 508,32 кБ
(gzip 175,76 кБ) — стартовый чанк 2,11 кБ при бюджете 300 кБ.

## Особенность Linux-сборки

WebView создаётся через `WebViewBuilderExtUnix::build_gtk` в контейнер окна `tao`,
а не через `WebViewBuilder::build(&window)`. Второй путь оборачивает X11-окно `tao`
во вложенный GTK-топлевел: страница исполняется, но WebKit перестаёт композить кадры —
окно остаётся пустым, а `requestAnimationFrame` останавливается после двух кадров.
Подробности — в комментарии у места вызова в `crates/mtx-platform/src/main.rs`.

## Что не сделано

- нет файловых операций, вкладок, меню и диалогов — только одна страница-заготовка;
- IPC знает два метода (`app.ping`, `app.ready`), гейт по бюджету старта не в CI;
- `comrak`, `syntect`, `muda`, `rfd`, `arboard` из ТЗ ещё не подключены.
