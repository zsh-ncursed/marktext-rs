#!/usr/bin/env bash
# Замеры критериев спайка §9.2 в реальном WebView.
#
# Собирает UI и ядро, гоняет `--bench` несколько раз, печатает сводку по медианам
# и складывает сырые отчёты в docs/bench/<timestamp>/.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

runs="${1:-3}"
out="docs/bench/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$out"

pnpm --dir ui build >/dev/null
cargo build --release --quiet

for i in $(seq 1 "$runs"); do
  echo "прогон $i/$runs…" >&2
  timeout 200 ./target/release/marktext-rs --bench 2>/dev/null \
    | grep '^\[bench\]' | cut -c9- > "$out/run-$i.json"
done

python3 - "$out" <<'PY'
import json, sys, pathlib

out = pathlib.Path(sys.argv[1])
runs = [json.loads(p.read_text()) for p in sorted(out.glob('run-*.json'))]
if not runs:
    sys.exit('нет отчётов')

def med(path, field='p95'):
    vals = []
    for r in runs:
        node = r
        for part in path.split('.'):
            node = node.get(part, {}) if isinstance(node, dict) else {}
        if isinstance(node, dict) and field in node:
            vals.append(node[field])
    vals.sort()
    return vals[len(vals) // 2] if vals else None

def show(label, value, budget=None, unit='мс'):
    mark = ''
    if budget is not None and value is not None:
        mark = '  OK' if value <= budget else f'  ПРОВАЛ (бюджет {budget})'
    print(f'{label:<34} {value}{unit}{mark}')

print(f'\nпрогонов: {len(runs)}  ({out})')
print('-' * 62)
show('ввод, синхронная часть p95', med('input.sync'), 16)
show('  без декораций p95', med('inputBare.sync'))
show('  базовый пустой кадр p95', med('frameBaseline'))
show('декорации, полный обход p95', med('decorations.full.ms'))
show('декорации, viewport p95', med('decorations.viewport.ms'))
show('прокрутка, fps', med('scroll', 'fps'), 60, ' fps')
print(f'{"открытие 5 МБ, всего":<34} {med("open5mb", "totalMs")}мс  (бюджет 3000)')
u = runs[0]['undo']
print(f'{"undo/redo 20 шагов":<34} baseline={u["undoRestoredBaseline"]} redo={u["redoRestoredEdits"]} p95={u["undoMs"]["p95"]}мс')
PY
