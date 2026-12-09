import './styles.css'

import { createEditor } from './editor'
import { LatencyMeter } from './latency'

declare global {
  interface Window {
    ipc?: { postMessage(message: string): void }
    __mtx_receive?: (reply: unknown) => void
  }
}

const SAMPLE = [
  '# maektext-rs',
  '',
  'Спайк этапа 0: **Rust-ядро** и **TypeScript-интерфейс** во системном WebView.',
  '',
  '## Что уже работает',
  '',
  '- окно открывается до загрузки JS (каркас в HTML);',
  '- редактор CodeMirror 6 с *живой* разметкой;',
  '- IPC-конверт `{ id, method, params }` между UI и Rust.',
  '',
  '> Задержка ввода измеряется от нажатия клавиши до кадра.',
  '',
  '```rust',
  'fn main() { println!("hello from core"); }',
  '```',
  ''
].join('\n')

let nextId = 1

function send(method: string, params: Record<string, unknown> = {}): void {
  window.ipc?.postMessage(JSON.stringify({ id: nextId++, method, params }))
}

function boot(): void {
  const host = document.getElementById('editor')
  const status = document.getElementById('status')
  if (!host) return

  createEditor({ parent: host, doc: SAMPLE })

  const meter = new LatencyMeter()
  window.addEventListener(
    'keydown',
    () => {
      const start = performance.now()
      requestAnimationFrame(() => {
        meter.record(performance.now() - start)
        if (status) {
          const { p50, p95, count } = meter.summary()
          status.textContent = `ввод p50 ${p50.toFixed(1)} мс · p95 ${p95.toFixed(1)} мс · n=${count}`
        }
      })
    },
    { capture: true }
  )

  window.__mtx_receive = reply => {
    if (status && typeof reply === 'object' && reply !== null && 'error' in reply) {
      status.textContent = 'ошибка IPC'
    }
  }

  // Первый кадр подтверждает, что WebView действительно рисует. Если окно
  // перекрыто или свёрнуто, WebKit душит requestAnimationFrame, поэтому
  // сигнал готовности опирается ещё и на таймер.
  let signalled = false
  const signalReady = (): void => {
    if (signalled) return
    signalled = true
    const rendererMs = Math.round(performance.now())
    if (status) status.textContent = `готово за ${rendererMs} мс · ввод p95 —`
    send('app.ready', { rendererMs })
  }
  requestAnimationFrame(() => requestAnimationFrame(signalReady))
  window.setTimeout(signalReady, 250)
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true })
} else {
  boot()
}