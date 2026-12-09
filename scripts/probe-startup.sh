#!/usr/bin/env bash
# Диагностика тёплого старта: когда именно WebKit спавнит процессы относительно
# меток загрузки. Запускается вручную, в CI не нужен.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

# Убиваем только чужие процессы WebKit, не задевая собственную командную строку.
for pid in $(pgrep -x WebKitWebProcess 2>/dev/null); do kill "$pid" 2>/dev/null; done
for pid in $(pgrep -x WebKitNetworkProcess 2>/dev/null); do kill "$pid" 2>/dev/null; done
sleep 1

MTX_TRACE=1 ./target/release/marktext-rs 2>/tmp/trace-probe.log &
app=$!
start=$(date +%s%3N)

for _ in $(seq 1 100); do
  n=$(ps -eo comm= 2>/dev/null | grep -c '^WebKitWebProces' || true)
  printf '%s web=%s\n' "$(( $(date +%s%3N) - start ))" "${n:-0}"
  sleep 0.02
done > /tmp/procs-probe.log

kill "$app" 2>/dev/null
wait "$app" 2>/dev/null

echo "=== первый непустой WebKitWebProcess ==="
grep -m3 'web=[1-9]' /tmp/procs-probe.log
echo "=== метки загрузки ==="
grep -E 'webview-built|page-load-started|app-ready' /tmp/trace-probe.log
