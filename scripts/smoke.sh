#!/usr/bin/env bash
# Смоук-проверка спайка: собрать UI и ядро, запустить окно на 20 с и показать метки старта.
# Метки печатаются только при MTX_TRACE=1 (см. crates/mtx-platform/src/main.rs).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

pnpm --dir ui build >/dev/null
cargo build --release --quiet

log="$(mktemp)"
trap 'rm -f "$log"' EXIT
MTX_TRACE=1 timeout 20 ./target/release/maektext-rs >"$log" 2>&1 || true
grep -E '^\[boot\]|^\[ipc\]' "$log" || { echo 'метки старта не найдены:' >&2; cat "$log" >&2; exit 1; }

# Страница обязана дойти до состояния «редактор готов»: без app-ready спайк бесполезен.
grep -q '^\[boot\] app-ready' "$log" || { echo 'нет отметки app-ready — страница не загрузилась' >&2; exit 1; }
grep -q '^\[boot\] renderer-ready' "$log" || { echo 'нет отметки renderer-ready — редактор не инициализировался' >&2; exit 1; }
