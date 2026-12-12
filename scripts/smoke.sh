#!/usr/bin/env bash
# Смоук-проверка спайка: собрать UI и ядро, запустить окно, проверить метки старта
# и штатное закрытие по запросу оконного менеджера.
# Метки печатаются только при MTX_TRACE=1 (см. crates/mtx-platform/src/main.rs).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

pnpm --dir ui build >/dev/null
cargo build --release --quiet

log="$(mktemp)"
trap 'kill "${app:-}" 2>/dev/null || true; rm -f "$log"' EXIT

MTX_TRACE=1 ./target/release/marktext-rs >"$log" 2>&1 &
app=$!

# Ждём готовности интерфейса: обычно меньше секунды, запас — 20 с.
for _ in $(seq 1 80); do
  grep -q '^\[boot\] renderer-ready' "$log" && break
  sleep 0.25
done
grep -E '^\[boot\]|^\[ipc\]' "$log" || { echo 'метки старта не найдены:' >&2; cat "$log" >&2; exit 1; }

# Страница обязана дойти до состояния «редактор готов»: без app-ready спайк бесполезен.
grep -q '^\[boot\] app-ready' "$log" || { echo 'нет отметки app-ready — страница не загрузилась' >&2; exit 1; }
grep -q '^\[boot\] renderer-ready' "$log" || { echo 'нет отметки renderer-ready — редактор не инициализировался' >&2; exit 1; }

# Окно обязано закрываться по запросу WM: иначе помогает только kill.
wid=$(wmctrl -l 2>/dev/null | grep -F ' — marktext-rs' | awk '{print $1}' | head -1)
if [ -n "$wid" ]; then
  wmctrl -i -c "$wid" 2>/dev/null
  closed=no
  for _ in $(seq 1 40); do
    if ! kill -0 "$app" 2>/dev/null; then closed=yes; break; fi
    sleep 0.25
  done
  [ "$closed" = yes ] || { echo 'окно не закрылось по запросу WM' >&2; exit 1; }
  echo 'закрытие: окно вышло штатно'
else
  echo 'окно не найдено в wmctrl — проверка закрытия пропущена' >&2
fi
