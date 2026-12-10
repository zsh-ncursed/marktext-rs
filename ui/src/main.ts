import './styles.css'

import { createEditor, type EditorHandle } from './editor'
import { LatencyMeter } from './latency'

interface Reply {
  id: number
  ok?: Record<string, unknown>
  error?: { code: string; message: string }
}

interface EventMessage {
  event: string
  payload: Record<string, unknown>
}

declare global {
  interface Window {
    ipc?: { postMessage(message: string): void }
    __mtx_receive?: (message: unknown) => void
  }
}

const SAMPLE = [
  '# marktext-rs',
  '',
  'Спайк этапа 0: **Rust-ядро** и **TypeScript-интерфейс** в системном WebView.',
  '',
  '## Что уже работает',
  '',
  '- окно открывается до загрузки JS (каркас в HTML);',
  '- редактор CodeMirror 6 с *живой* разметкой;',
  '- IPC-конверт `{ id, method, params }` между UI и Rust;',
  '- `Ctrl+O` — открыть файл, `Ctrl+S` — сохранить, `Ctrl+Shift+S` — сохранить как.',
  '',
  '> Задержка ввода измеряется от нажатия клавиши до кадра.',
  '',
  '```rust',
  'fn main() { println!("hello from core"); }',
  '```',
  ''
].join('\n')

let nextId = 1
const pending = new Map<number, (reply: Reply) => void>()

function send(method: string, params: Record<string, unknown> = {}): Promise<Reply> {
  const id = nextId++
  return new Promise(resolve => {
    pending.set(id, resolve)
    window.ipc?.postMessage(JSON.stringify({ id, method, params }))
  })
}

function describe(reply: Reply): string {
  if (reply.error) return `${reply.error.code}: ${reply.error.message}`
  return ''
}

function boot(): void {
  const host = document.getElementById('editor')
  const status = document.getElementById('status')
  if (!host) return

  // Режим замеров: `?bench=1`. Модуль грузится динамически, чтобы его код
  // не попадал в стартовый чанк (бюджет NFR-PERF-1).
  if (new URLSearchParams(location.search).get('bench') === '1') {
    void import('./bench').then(({ runBench }) => {
      void runBench(host, payload => {
        void send('bench.report', payload)
      })
    })
    return
  }

  // Проверка IME-композиции: `?imecheck=1`.
  if (new URLSearchParams(location.search).get('imecheck') === '1') {
    void import('./imecheck')
      .then(({ runImeCheck }) => {
        void runImeCheck(host, payload => {
          void send('bench.report', payload)
        })
      })
      .catch((error: unknown) => {
        void send('bench.report', {
          error: error instanceof Error ? `${error.name}: ${error.message}` : String(error)
        })
      })
    return
  }

  // Проверка вставки в живом WebView: `?pastecheck=1`.
  if (new URLSearchParams(location.search).get('pastecheck') === '1') {
    void import('./pastecheck')
      .then(({ runPasteCheck }) => {
        void runPasteCheck(host, payload => {
          void send('bench.report', payload)
        })
      })
      .catch((error: unknown) => {
        // Без этого исключение в динамическом чанке теряется: отчёт просто не
        // приходит, и причина не видна.
        void send('bench.report', {
          error: error instanceof Error ? `${error.name}: ${error.message}` : String(error)
        })
      })
    return
  }

  let path: string | null = null
  let dirty = false

  const editor: EditorHandle = createEditor({ parent: host, doc: SAMPLE, deferLanguage: true })
  const meter = new LatencyMeter()

  const basename = (value: string): string => value.split('/').pop() ?? value

  const showStatus = (note: string): void => {
    if (!status) return
    const name = path ? basename(path) : 'без имени'
    const mark = dirty ? ' •' : ''
    const { p95, count } = meter.summary()
    const latency = count > 0 ? ` · ввод p95 ${p95.toFixed(1)} мс` : ''
    status.textContent = `${name}${mark} · ${note}${latency}`
  }

  const setDocument = (text: string, nextPath: string | null): void => {
    const view = editor.view
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })
    path = nextPath
    dirty = false
    showStatus('открыт')
  }

  const openDocument = async (): Promise<void> => {
    const reply = await send('doc.open')
    if (reply.error) {
      if (reply.error.code !== 'CANCELLED') showStatus(describe(reply))
      return
    }
    setDocument(String(reply.ok?.text ?? ''), String(reply.ok?.path ?? ''))
  }

  const saveDocument = async (saveAs: boolean): Promise<void> => {
    const text = editor.view.state.doc.toString()
    const reply = path && !saveAs
      ? await send('doc.save', { path, text })
      : await send('doc.saveAs', { text })
    if (reply.error) {
      if (reply.error.code !== 'CANCELLED') showStatus(describe(reply))
      return
    }
    path = String(reply.ok?.path ?? path ?? '')
    dirty = false
    showStatus('сохранён')
  }

  window.addEventListener(
    'keydown',
    event => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      const key = event.key.toLowerCase()
      if (key === 'o') {
        event.preventDefault()
        void openDocument()
      } else if (key === 's') {
        event.preventDefault()
        void saveDocument(event.shiftKey)
      }
    },
    { capture: true }
  )

  editor.view.dom.addEventListener('keydown', () => {
    if (!dirty) {
      dirty = true
      showStatus('изменён')
    }
  })

  window.addEventListener(
    'keydown',
    () => {
      const start = performance.now()
      requestAnimationFrame(() => {
        meter.record(performance.now() - start)
        if (!dirty) showStatus('ввод')
      })
    },
    { capture: true }
  )

  let startupDelivered = false
  let startupBuffer: EventMessage[] = []

  const onKernelEvent = (event: string, payload: Record<string, unknown>): void => {
    if (event !== 'doc.opened') return
    if (!startupDelivered) {
      // Ядро отдаёт открытый файл сразу после загрузки страницы — это может случиться
      // раньше, чем редактор закончит инициализацию, поэтому событие ждёт в буфере.
      startupBuffer.push({ event, payload })
      return
    }
    setDocument(String(payload.text ?? ''), String(payload.path ?? ''))
  }

  window.__mtx_receive = message => {
    const envelope = message as Reply & Partial<EventMessage>
    if ('event' in envelope && typeof envelope.event === 'string') {
      onKernelEvent(envelope.event, envelope.payload ?? {})
      return
    }
    const waiter = pending.get(envelope.id)
    if (waiter) {
      pending.delete(envelope.id)
      waiter(envelope as Reply)
    }
  }

  showStatus('готов')

  // Первый кадр подтверждает, что WebView действительно рисует. Если окно
  // перекрыто или свёрнуто, WebKit душит requestAnimationFrame, поэтому
  // сигнал готовности опирается ещё и на таймер.
  let signalled = false
  const signalReady = (): void => {
    if (signalled) return
    signalled = true
    const rendererMs = Math.round(performance.now())
    void send('app.ready', { rendererMs })
    void editor.languageReady.then(() => {
      void send('app.languageReady', { rendererMs: Math.round(performance.now()) })
    })
  }
  requestAnimationFrame(() => requestAnimationFrame(signalReady))
  window.setTimeout(signalReady, 250)

  startupDelivered = true
  for (const buffered of startupBuffer.splice(0)) onKernelEvent(buffered.event, buffered.payload)
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true })
} else {
  boot()
}