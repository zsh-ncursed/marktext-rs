/**
 * Замеры критериев спайка §9.2 в реальном WebView.
 *
 * Подключается динамическим импортом только при `?bench=1`, чтобы код замеров
 * не попадал в стартовый чанк (бюджет NFR-PERF-1).
 *
 * Что измеряется и как — см. docs/BENCH.md. Коротко: задержка ввода считается
 * от вызова `dispatch` до следующего кадра, то есть покрывает работу CM6 и
 * отрисовку, но не доставку события клавиши от ОС.
 */
import { redo, undo } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { createEditor } from './editor'
import { buildDecorations, buildViewportDecorations, type DecorationMode } from './wysiwyg'

type Report = (payload: Record<string, unknown>) => void

const now = (): number => performance.now()

function nextFrame(): Promise<number> {
  return new Promise(resolve => {
    requestAnimationFrame(() => resolve(performance.now()))
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => window.setTimeout(resolve, ms))
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const rank = Math.ceil((p / 100) * sorted.length) - 1
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))]
}

function stats(values: number[]): Record<string, number> {
  return {
    count: values.length,
    p50: Number(percentile(values, 50).toFixed(2)),
    p95: Number(percentile(values, 95).toFixed(2)),
    p99: Number(percentile(values, 99).toFixed(2)),
    max: Number(Math.max(...values).toFixed(2))
  }
}

/** Документ на `lines` строк со смешанной разметкой: заголовки, списки, ссылки, код. */
function makeDoc(lines: number): string {
  const out: string[] = []
  for (let i = 1; i <= lines; i++) {
    if (i % 97 === 0) out.push(`## Раздел ${i}`)
    else if (i % 89 === 0) out.push('')
    else if (i % 53 === 0) out.push('```rust\nfn main() { println!("x"); }\n```')
    else if (i % 13 === 0) out.push(`- пункт **${i}** со *смешанной* разметкой и \`кодом\``)
    else out.push(`Строка ${i}: обычный текст с **жирным**, *курсивом* и [ссылкой](https://example.com/${i}).`)
  }
  return out.join('\n')
}

/** Задержка ввода: dispatch → следующий кадр. */
async function measureInput(
  view: ReturnType<typeof createEditor>['view'],
  samples: number
): Promise<{ toFrame: number[]; sync: number[] }> {
  const toFrame: number[] = []
  const sync: number[] = []
  let pos = view.state.doc.length
  view.dispatch({ selection: { anchor: pos } })
  view.focus()

  for (let i = 0; i < samples; i++) {
    const started = now()
    view.dispatch({
      changes: { from: pos, insert: 'a' },
      selection: { anchor: pos + 1 },
      userEvent: 'input.type'
    })
    // Синхронная часть: работа CM6 (разбор, декорации, раскладка) без ожидания кадра.
    sync.push(now() - started)
    pos += 1
    await nextFrame()
    toFrame.push(now() - started)
  }
  return { toFrame, sync }
}

/** Базовая стоимость пустого кадра: без неё «до кадра» не интерпретируется. */
async function measureFrameBaseline(samples: number): Promise<number[]> {
  const times: number[] = []
  for (let i = 0; i < samples; i++) {
    const started = now()
    await nextFrame()
    times.push(now() - started)
  }
  return times
}

/**
 * Диагностика: та же задержка ввода, но без WYSIWYG-декораций.
 * Разница с `measureInput` показывает, сколько стоит полная перестройка
 * набора декораций на каждый keystroke (критерий §9.2 п.7).
 */
async function measureInputBare(
  parent: HTMLElement,
  doc: string,
  samples: number
): Promise<{ toFrame: number[]; sync: number[] }> {
  const view = createEditor({ parent, doc, deferLanguage: false, decorations: false }).view
  await nextFrame()
  const times = await measureInput(view, samples)
  view.destroy()
  return times
}

/**
 * Задержка ввода в заданном режиме декораций. Сравнение режимов показывает,
 * какая часть разметки оплачивает раскладку: заголовки (`line`-декорации меняют
 * высоту строк) или скрытие маркеров (`replace` меняет ширину).
 */
async function measureInputMode(
  parent: HTMLElement,
  doc: string,
  samples: number,
  mode: DecorationMode
): Promise<{ toFrame: number[]; sync: number[] }> {
  const view = createEditor({ parent, doc, deferLanguage: false, decorationMode: mode }).view
  await nextFrame()
  const times = await measureInput(view, samples)
  view.destroy()
  return times
}

/**
 * Чистая синхронная работа CM6 на keystroke, без ожидания кадра.
 *
 * Предыдущая методика (`measureInput`) ждала `requestAnimationFrame` после каждой
 * правки, и в результат попадал период кадра (16,7 мс на 60 Гц) плюс джиттер
 * композитора. Разброс между прогонами доходил до 10 мс — больше, чем эффект,
 * который надо измерить. Здесь кадры не ждутся: меряется только то, что делает
 * сам редактор, а это единственная часть, которой мы управляем.
 */
function measureInputSyncOnly(
  view: ReturnType<typeof createEditor>['view'],
  samples: number
): number[] {
  const times: number[] = []
  let pos = view.state.doc.length
  view.dispatch({ selection: { anchor: pos } })

  for (let i = 0; i < samples; i++) {
    const started = now()
    view.dispatch({
      changes: { from: pos, insert: 'a' },
      selection: { anchor: pos + 1 },
      userEvent: 'input.type'
    })
    times.push(now() - started)
    pos += 1
  }
  return times
}

/** То же в заданном режиме декораций, на свежем редакторе. */
async function measureSyncMode(
  parent: HTMLElement,
  doc: string,
  samples: number,
  mode: DecorationMode
): Promise<number[]> {
  const view = createEditor({ parent, doc, deferLanguage: false, decorationMode: mode }).view
  await nextFrame()
  const times = measureInputSyncOnly(view, samples)
  view.destroy()
  return times
}

/**
 * Undo/redo на `steps` шагах. Между правками выдерживается пауза больше
 * `newGroupDelay` (500 мс), иначе CodeMirror склеит их в одну группу и
 * «20 шагов» превратятся в один.
 */
async function measureUndo(
  view: ReturnType<typeof createEditor>['view'],
  steps: number
): Promise<Record<string, unknown>> {
  const baseline = view.state.doc.toString()
  const start = view.state.doc.length
  const inserted: string[] = []

  for (let i = 0; i < steps; i++) {
    const marker = String.fromCharCode(97 + (i % 26))
    inserted.push(marker)
    view.dispatch({
      changes: { from: start + i, insert: marker },
      selection: { anchor: start + i + 1 },
      userEvent: 'input.type'
    })
    await sleep(560)
  }

  const afterEdits = view.state.doc.toString()
  const undoDurations: number[] = []
  for (let i = 0; i < steps; i++) {
    const started = now()
    undo(view)
    await nextFrame()
    undoDurations.push(now() - started)
  }

  const afterUndo = view.state.doc.toString()
  const redoDurations: number[] = []
  for (let i = 0; i < steps; i++) {
    const started = now()
    redo(view)
    await nextFrame()
    redoDurations.push(now() - started)
  }
  const afterRedo = view.state.doc.toString()

  return {
    steps,
    editsApplied: afterEdits.length - baseline.length,
    undoRestoredBaseline: afterUndo === baseline,
    redoRestoredEdits: afterRedo === afterEdits,
    undoMs: stats(undoDurations),
    redoMs: stats(redoDurations),
    baselineLength: baseline.length,
    afterUndoLength: afterUndo.length
  }
}

/** Открытие документа ~5 МБ: создание состояния + монтирование + первый кадр. */
async function measureOpen5mb(parent: HTMLElement, source: string): Promise<Record<string, unknown>> {
  const target = 5 * 1024 * 1024
  let big = source
  while (big.length < target) big += '\n' + source
  big = big.slice(0, target)

  const stateStarted = now()
  const state = EditorState.create({ doc: big })
  const stateMs = now() - stateStarted

  const mountStarted = now()
  const handle = createEditor({ parent, doc: big, deferLanguage: true })
  await nextFrame()
  const mountMs = now() - mountStarted

  const chars = handle.view.state.doc.length
  const lines = handle.view.state.doc.lines
  handle.view.destroy()
  void state

  return {
    bytes: big.length,
    chars,
    lines,
    stateMs: Number(stateMs.toFixed(2)),
    mountMs: Number(mountMs.toFixed(2)),
    totalMs: Number((stateMs + mountMs).toFixed(2))
  }
}

/** Плавность прокрутки: кадры за окно наблюдения. */
async function measureScroll(
  view: ReturnType<typeof createEditor>['view'],
  windowMs: number
): Promise<Record<string, unknown>> {
  const scroller = view.scrollDOM
  scroller.scrollTop = 0
  await nextFrame()

  const frameTimes: number[] = []
  const started = now()
  let last = started

  await new Promise<void>(resolve => {
    const step = (): void => {
      const current = now()
      frameTimes.push(current - last)
      last = current
      scroller.scrollTop += 48
      if (current - started < windowMs) requestAnimationFrame(step)
      else resolve()
    }
    requestAnimationFrame(step)
  })

  const elapsed = now() - started
  const fps = (frameTimes.length / elapsed) * 1000
  return {
    windowMs: Number(elapsed.toFixed(0)),
    frames: frameTimes.length,
    fps: Number(fps.toFixed(1)),
    frameMs: stats(frameTimes),
    scrolledTo: Math.round(scroller.scrollTop)
  }
}

/** Декорации WYSIWYG на большом документе: полный обход и видимая область. */
function measureDecorations(
  view: ReturnType<typeof createEditor>['view'],
  repeats: number
): Record<string, unknown> {
  const countRanges = (set: ReturnType<typeof buildDecorations>): number => {
    let count = 0
    const iter = set.iter()
    while (iter.value) {
      count += 1
      iter.next()
    }
    return count
  }

  const fullDurations: number[] = []
  let fullRanges = 0
  for (let i = 0; i < repeats; i++) {
    const started = now()
    const set = buildDecorations(view.state)
    fullDurations.push(now() - started)
    fullRanges = countRanges(set)
  }

  const viewportDurations: number[] = []
  let viewportRanges = 0
  for (let i = 0; i < repeats; i++) {
    const started = now()
    const set = buildViewportDecorations(view)
    viewportDurations.push(now() - started)
    viewportRanges = countRanges(set)
  }

  return {
    repeats,
    docLines: view.state.doc.lines,
    full: { ranges: fullRanges, ms: stats(fullDurations) },
    viewport: { ranges: viewportRanges, ms: stats(viewportDurations) }
  }
}

export async function runBench(host: HTMLElement, report: Report): Promise<void> {
  const result: Record<string, unknown> = {
    startedAt: new Date().toISOString(),
    userAgent: navigator.userAgent,
    method: 'dispatch→frame; undo через Ctrl+Z на contentDOM'
  }

  try {
    const doc = makeDoc(10_000)
    result.docLines = 10_000
    result.docChars = doc.length

    const editor = createEditor({ parent: host, doc, deferLanguage: false })
    await editor.languageReady
    await nextFrame()

    const withDeco = await measureInput(editor.view, 600)
    const bare = await measureInputBare(host, doc, 600)
    const noHeadings = await measureInputMode(host, doc, 600, 'no-headings')
    const noReplace = await measureInputMode(host, doc, 600, 'no-replace')
    const frameBase = await measureFrameBaseline(200)

    result.frameBaseline = stats(frameBase)
    result.input = {
      toFrame: stats(withDeco.toFrame),
      sync: stats(withDeco.sync)
    }
    result.inputBare = {
      toFrame: stats(bare.toFrame),
      sync: stats(bare.sync)
    }
    result.inputNoHeadings = { sync: stats(noHeadings.sync) }
    result.inputNoReplace = { sync: stats(noReplace.sync) }

    // Чистая синхронная работа: без ожидания кадров, поэтому без их джиттера.
    result.syncOnly = {
      full: stats(measureInputSyncOnly(editor.view, 2000)),
      bare: stats(await measureSyncMode(host, doc, 2000, 'none')),
      noHeadings: stats(await measureSyncMode(host, doc, 2000, 'no-headings')),
      noReplace: stats(await measureSyncMode(host, doc, 2000, 'no-replace'))
    }
    result.decorations = measureDecorations(editor.view, 5)
    result.scroll = await measureScroll(editor.view, 3000)
    result.undo = await measureUndo(editor.view, 20)

    editor.view.destroy()
    result.open5mb = await measureOpen5mb(host, doc)
  } catch (error) {
    result.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  }

  result.finishedAt = new Date().toISOString()
  report(result)
}
