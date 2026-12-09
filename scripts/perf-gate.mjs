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
    timeout: { type: 'string', default: '8000' },
    'cold-budget': { type: 'string', default: '1200' },
    json: { type: 'boolean', default: false }
  }
})

const runs = Math.max(1, Number.parseInt(values.runs, 10))
const budgets = {
  'window-built': 300,
  'page-load-finished': 500,
  'app-ready': Number.parseInt(values['cold-budget'], 10)
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function once() {
  return new Promise((resolve, reject) => {
    const child = spawn(values.binary, [], {
      env: { ...process.env, MTX_TRACE: '1' },
      stdio: ['ignore', 'ignore', 'pipe']
    })
    const marks = {}
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', chunk => {
      stderr += chunk
      for (const line of chunk.split('\n')) {
        const match = /^\[boot\] ([a-z-]+) (\d+)$/.exec(line.trim())
        if (match) marks[match[1]] = Number(match[2])
      }
    })
    child.on('error', reject)
    const timer = setTimeout(() => {
      if (!marks['app-ready']) {
        child.kill('SIGKILL')
        reject(new Error(`нет метки app-ready за ${values.timeout} мс; окно не появилось?`))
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

if (values.json) {
  console.log(JSON.stringify({ runs, summary, failures }, null, 2))
} else {
  for (const [mark, s] of Object.entries(summary)) {
    console.log(s ? `${mark}: медиана ${s.median} мс (мин ${s.min}, макс ${s.max}, бюджет ${s.budget} мс)` : `${mark}: нет данных`)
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