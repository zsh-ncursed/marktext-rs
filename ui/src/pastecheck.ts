/**
 * Проверка вставки в живом WebView: `?pastecheck=1`.
 *
 * jsdom-тесты доказывают, что конвертер работает. Здесь проверяется то, чего
 * jsdom не может: что обработчик `paste` действительно перехватывает событие в
 * WebKitGTK, что динамический чанк загружается по схеме `mtx://` и что в
 * документ попадает Markdown, а не HTML.
 */
import { createEditor } from './editor'

type Report = (payload: Record<string, unknown>) => void

const CASES = [
  {
    name: 'заголовок + жирный',
    html: '<h1>Заголовок</h1><p>текст <strong>жирный</strong></p>',
    text: 'Заголовок\nтекст жирный',
    expect: '# Заголовок\n\nтекст **жирный**'
  },
  {
    name: 'список',
    html: '<ul><li>один</li><li>два</li></ul>',
    text: 'один\nдва',
    expect: '-   один\n-   два'
  },
  {
    name: 'ссылка',
    html: '<p><a href="https://example.com">сайт</a></p>',
    text: 'сайт',
    expect: '[сайт](https://example.com)'
  },
  {
    name: 'таблица',
    html: '<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>',
    text: 'a b 1 2',
    expect: '| a'
  },
  {
    name: 'plain text без HTML',
    html: '',
    text: 'просто текст',
    expect: 'просто текст'
  }
]

/** Собирает событие paste с заданным содержимым буфера. */
function pasteEvent(html: string, text: string): ClipboardEvent {
  const data = {
    getData: (type: string) => (type === 'text/html' ? html : type === 'text/plain' ? text : ''),
    items: [] as unknown[],
    types: html ? ['text/html', 'text/plain'] : ['text/plain']
  }
  // WebKit не принимает `clipboardData` в конструкторе ClipboardEvent, поэтому
  // событие создаётся как обычное, а свойство подставляется вручную.
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: data, enumerable: true })
  return event as unknown as ClipboardEvent
}

const wait = (ms: number): Promise<void> => new Promise(resolve => window.setTimeout(resolve, ms))

export async function runPasteCheck(host: HTMLElement, report: Report): Promise<void> {
  const results: Record<string, unknown>[] = []

  try {
    for (const testCase of CASES) {
      const editor = createEditor({ parent: host, doc: '', deferLanguage: false })
      await editor.languageReady
      editor.view.focus()

      const event = pasteEvent(testCase.html, testCase.text)
      editor.view.contentDOM.dispatchEvent(event)
      // Динамический чанк с конвертером грузится асинхронно: ждём, пока вставка
      // доедет до документа.
      for (let i = 0; i < 40 && editor.view.state.doc.length === 0; i++) await wait(25)
      await wait(50)

      const actual = editor.view.state.doc.toString()
      results.push({
        name: testCase.name,
        expected: testCase.expect,
        actual,
        passed: actual.includes(testCase.expect),
        prevented: event.defaultPrevented
      })
      editor.view.destroy()
    }
  } catch (error) {
    const detail =
      error instanceof Error
        ? `${error.name}: ${error.message}\n${error.stack ?? ''}`
        : String(error)
    report({
      error: detail,
      cases: results,
      passed: results.filter(r => r.passed).length,
      total: results.length
    })
    return
  }

  report({
    cases: results,
    passed: results.filter(r => r.passed).length,
    total: results.length,
    userAgent: navigator.userAgent
  })
}
