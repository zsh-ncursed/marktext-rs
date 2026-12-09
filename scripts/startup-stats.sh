#!/usr/bin/env bash
# Медиана тёплого старта и установившаяся память (NFR-PERF-1, NFR-PERF-4).
# Запускает бинарник N раз, снимает метки и пиковый RSS процесса с потомками.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

runs="${1:-10}"
durations="${2:-6}"

printf '%-4s %-10s %-10s %-10s %-10s %-10s\n' run window webview load app-ready rss-MB
declare -a app=()
declare -a rss=()

for i in $(seq 1 "$runs"); do
  log=$(mktemp)
  MTX_TRACE=1 ./target/release/marktext-rs >"$log" 2>&1 &
  pid=$!

  peak=0
  deadline=$(( $(date +%s) + durations ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    # PSS, а не RSS: разделяемые страницы WebKit считаются один раз, иначе
    # сумма по процессам завышает потребление почти вдвое (docs/BENCH.md).
    total=0
    for p in $(ps -eo pid,comm | grep -E 'marktext-rs|WebKit' | awk '{print $1}'); do
      if [ -r "/proc/$p/smaps_rollup" ]; then
        pss=$(awk '/^Pss:/ {print $2}' "/proc/$p/smaps_rollup" 2>/dev/null)
        total=$(( total + ${pss:-0} ))
      fi
    done
    [ "$total" -gt "$peak" ] && peak=$total
    sleep 0.2
  done

  kill "$pid" 2>/dev/null
  wait "$pid" 2>/dev/null

  w=$(grep -oP '(?<=window-built )\d+' "$log" | head -1)
  v=$(grep -oP '(?<=webview-built )\d+' "$log" | head -1)
  l=$(grep -oP '(?<=page-load-finished )\d+' "$log" | head -1)
  a=$(grep -oP '(?<=app-ready )\d+' "$log" | head -1)
  mb=$(( peak / 1024 ))
  printf '%-4s %-10s %-10s %-10s %-10s %-10s\n' "$i" "${w:--}" "${v:--}" "${l:--}" "${a:--}" "$mb"
  [ -n "${a:-}" ] && app+=("$a")
  rss+=("$mb")
  rm -f "$log"
done

median() { printf '%s\n' "$@" | sort -n | awk '{a[NR]=$1} END {print a[int((NR+1)/2)]}'; }
echo "---"
echo "медиана app-ready: $(median "${app[@]}") мс (n=${#app[@]})"
echo "медиана RSS:       $(median "${rss[@]}") МБ (пик за ${durations}с)"
