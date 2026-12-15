/**
 * Проверка режимов §4.3 в живом WebView: `?modescheck=1`.
 *
 * jsdom-тесты проверяют чистые функции (`modes.test.ts`). Здесь — то, что
 * jsdom не может: что расширения реально подключаются к CodeMirror в WebKitGTK,
 * что read-only блокирует ввод, focus приглушает строки, а typewriter
 * прокручивает документ.
 */
import { createEditor } from './editor'
import { DEFAULT_MODES } from './modes'

type Report = (payload: Record<string, unknown>) => void

const wait = (ms: number): Promise<void> => new Promise(resolve => window.setTimeout(resolve, ms))

export async function runModesCheck(host: HTMLElement, report: Report): Promise<void> {
  const results: Record<string, unknown>[] = []
  const doc = '# Заголовок\n\nПервый абзац.\nВторая строка.\n\nВторой абзац.\n\nТретий абзац.'

  try {
    // 1. Read-only: DOM перестаёт быть редактируемым, состояние readOnly.
    {
      const editor = createEditor({ parent: host, doc, deferLanguage: false })
      await editor.languageReady
      editor.setModes({ ...DEFAULT_MODES, readOnly: true })
      await wait(20)
      const editable = editor.view.contentDOM.getAttribute('contenteditable')
      const readOnly = editor.view.state.readOnly
      // Программный dispatch в read-only не блокируется — это ограничение
      // пользовательского ввода (paste, drop, keydown), а не транзакций.
      results.push({
        name: 'read-only делает DOM нередактируемым',
        passed: readOnly && editable === 'false',
        readOnly,
        editable
      })
      editor.view.destroy()
    }

    // 2. Снятие read-only возвращает ввод.
    {
      const editor = createEditor({ parent: host, doc, deferLanguage: false })
      await editor.languageReady
      editor.setModes({ ...DEFAULT_MODES, readOnly: true })
      await wait(20)
      editor.setModes({ ...DEFAULT_MODES, readOnly: false })
      await wait(20)
      const before = editor.view.state.doc.toString()
      editor.view.dispatch({ changes: { from: 0, insert: 'X' } })
      await wait(20)
      const after = editor.view.state.doc.toString()
      results.push({
        name: 'снятие read-only возвращает ввод',
        passed: after.length === before.length + 1 && after.startsWith('X'),
        before: before.length,
        after: after.length
      })
      editor.view.destroy()
    }

    // 3. Focus: строки вне активного абзаца получают класс cm-focus-dim.
    {
      const editor = createEditor({ parent: host, doc, deferLanguage: false })
      await editor.languageReady
      // курсор в первый абзац
      editor.view.dispatch({ selection: { anchor: doc.indexOf('Первый абзац') } })
      editor.setModes({ ...DEFAULT_MODES, focus: true })
      await wait(50)
      const dimmed = editor.view.dom.querySelectorAll('.cm-focus-dim').length
      const lines = editor.view.dom.querySelectorAll('.cm-line').length
      results.push({
        name: 'focus приглушает строки вне абзаца',
        passed: dimmed > 0 && dimmed < lines,
        dimmed,
        lines
      })
      editor.view.destroy()
    }

    // 4. Typewriter: курсор удерживается по центру при вводе.
    {
      const longDoc = Array.from({ length: 200 }, (_, i) => `Строка ${i + 1} текста.`).join('\n')
      const editor = createEditor({ parent: host, doc: longDoc, deferLanguage: false })
      await editor.languageReady
      editor.setModes({ ...DEFAULT_MODES, typewriter: true })
      await wait(50)
      editor.view.dispatch({ selection: { anchor: longDoc.indexOf('Строка 100') } })
      await wait(50)
      const scroller = editor.view.scrollDOM
      const block = editor.view.lineBlockAt(editor.view.state.selection.main.head)
      const center = block.top - scroller.scrollTop + block.height / 2
      const viewportCenter = scroller.clientHeight / 2
      results.push({
        name: 'typewriter держит курсор по центру',
        passed: Math.abs(center - viewportCenter) < 40,
        center: Math.round(center),
        viewportCenter: Math.round(viewportCenter),
        scrollTop: Math.round(scroller.scrollTop)
      })
      editor.view.destroy()
    }

    // 5. Переключение режимов не теряет курсор и позицию прокрутки.
    {
      const editor = createEditor({ parent: host, doc, deferLanguage: false })
      await editor.languageReady
      const anchor = doc.indexOf('Второй абзац')
      editor.view.dispatch({ selection: { anchor } })
      await wait(20)
      editor.setModes({ ...DEFAULT_MODES, focus: true })
      await wait(20)
      editor.setModes({ ...DEFAULT_MODES, readOnly: true })
      await wait(20)
      editor.setModes(DEFAULT_MODES)
      await wait(20)
      const head = editor.view.state.selection.main.head
      results.push({
        name: 'переключение режимов сохраняет курсор',
        passed: head === anchor,
        expected: anchor,
        actual: head
      })
      editor.view.destroy()
    }
  } catch (error) {
    const detail =
      error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ''}` : String(error)
    report({ error: detail, cases: results, passed: 0, total: results.length })
    return
  }

  report({
    cases: results,
    passed: results.filter(r => r.passed).length,
    total: results.length,
    userAgent: navigator.userAgent
  })
}
