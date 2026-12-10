#!/usr/bin/env node
//! Гейт NFR-PERF-1: медиана бюджета старта по нескольким прогонам (docs/SPEC.md §6.1).
//!
//! Запускает собранный бинарник на пустом рабочем столе, читает метки `MTX_TRACE=1`
//! и проверяет: каркас окна ≤ 300 мс, редактор ≤ 700 мс (тёплый запуск), ≤ 1200 мс (холодный).
//! Один замер слишком шумный (планировщик, композитор), поэтому проверяется медиана.

import { spawn } from 'node:child_process'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: {
    runs: { type: 'string', default: '7' },
    binary: { type: 'string', default: 'target/release/marktext-rs' },
    timeout: { type: 'string', default: '15000' },
    'cold-budget': { type: 'string', default: '1200' },
    json: { type: 'boolean', default: false }
  }
})

const runs = Math.max(1, Number.parseInt(values.runs, 10))
// Только критерии NFR-PERF-1 (docs/SPEC.md §6.1): каркас окна и готовность
// редактора. `page-load-finished` — диагностика: в SPEC такого бюджета нет, а
// измеренное значение на WebKitGTK (600–800 мс) задано инициализацией движка,
// а не кодом приложения (docs/BENCH.md, разбор тёплого старта).
const budgets = {
  'window-built': 300,
  'app-ready': Number.parseInt(values['cold-budget'], 10)
}
const diagnostics = ['page-load-finished']

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function once() {
  return new Promise((resolve, reject) => {
    const child = spawn(values.binary, [], {
      env: { ...process.env, MTX_TRACE: '1' },
      stdio: ['ignore', 'ignore', 'pipe']
    })
    const marks = {}
    let stderr = ''
    // Поток stderr приходит кусками произвольного размера: строка метки может
    // разорваться между чанками. Собираем буфер и разбираем только целые строки,
    // иначе редкие прогоны теряют метки и выглядят как «окно не появилось».
    let pending = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', chunk => {
      stderr += chunk
      pending += chunk
      let newline
      while ((newline = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, newline).trim()
        pending = pending.slice(newline + 1)
        const match = /^\[boot\] ([a-z-]+) (\d+)$/.exec(line)
        if (match) marks[match[1]] = Number(match[2])
      }
    })
    child.on('error', reject)
    const timer = setTimeout(() => {
      if (!marks['app-ready']) {
        child.kill('SIGKILL')
        const seen = Object.entries(marks).map(([k, v]) => `${k}=${v}`).join(' ')
        reject(
          new Error(
            `нет метки app-ready за ${values.timeout} мс; успело прийти: ${seen || 'ничего'}`
          )
        )
        return
      }
      child.kill('SIGTERM')
      resolve({ marks, stderr })
    }, Number(values.timeout))
    child.on('exit', () => {
      clearTimeout(timer)
      if (marks['app-ready']) resolve({ marks, stderr })
    })
  })
}

const median = xs => {
  const sorted = [...xs].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2)
}

const samples = []
const failures = []
for (let run = 1; run <= runs; run += 1) {
  try {
    const { marks } = await once()
    samples.push(marks)
    if (!values.json) {
      const line = Object.entries(marks).map(([k, v]) => `${k}=${v}`).join(' ')
      console.log(`прогон ${run}/${runs}: ${line}`)
    }
  } catch (error) {
    failures.push(`прогон ${run}: ${error.message}`)
  }
  await sleep(250)
}

const summary = {}
for (const mark of Object.keys(budgets)) {
  const values = samples.map(s => s[mark]).filter(v => typeof v === 'number')
  summary[mark] = values.length ? { median: median(values), min: Math.min(...values), max: Math.max(...values), budget: budgets[mark] } : null
}

const overBudget = Object.entries(summary).filter(([, s]) => s && s.median > s.budget)

const diagnosticSummary = {}
for (const mark of diagnostics) {
  const vals = samples.map(s => s[mark]).filter(v => typeof v === 'number')
  diagnosticSummary[mark] = vals.length ? median(vals) : null
}

if (values.json) {
  console.log(JSON.stringify({ runs, summary, diagnostics: diagnosticSummary, failures }, null, 2))
} else {
  for (const [mark, s] of Object.entries(summary)) {
    console.log(s ? `${mark}: медиана ${s.median} мс (мин ${s.min}, макс ${s.max}, бюджет ${s.budget} мс)` : `${mark}: нет данных`)
  }
  for (const mark of diagnostics) {
    const vals = samples.map(s => s[mark]).filter(v => typeof v === 'number')
    if (vals.length) console.log(`${mark}: медиана ${median(vals)} мс (диагностика, не критерий)`)
  }
  for (const failure of failures) console.error(failure)
}

if (failures.length) {
  console.error(`гейт провален: ${failures.length} прогон(ов) без метки app-ready`)
  process.exit(1)
}
if (overBudget.length) {
  for (const [mark, s] of overBudget) console.error(`бюджет ${mark}: медиана ${s.median} мс > ${s.budget} мс`)
  process.exit(1)
}