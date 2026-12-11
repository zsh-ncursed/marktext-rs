/**
 * Проверка поведения при IME-композиции: `?imecheck=1`.
 *
 * ВАЖНО о границах проверки. Настоящий IME (ibus/fcitx с pinyin или hangul)
 * в этом окружении недоступен: ни один фреймворк не установлен, а установка
 * требует root. Поэтому здесь проверяется не «работает ли IME», а то, что
 * **наш слой не ломает композицию**: декорации не перестраивают DOM внутри
 * композиции, undo не рвёт её на части, а итоговый текст совпадает с
 * подтверждённым.
 *
 * Симуляция повторяет последовательность, которую даёт WebKit при вводе через
 * IME: `compositionstart` → серия `compositionupdate` с промежуточным текстом →
 * `compositionend` с подтверждённым. Промежуточные состояния пишутся в
 * contenteditable напрямую, как это делает движок.
 *
 * Что этот тест НЕ доказывает: что конкретный движок (ibus-pinyin, fcitx5-hangul)
 * корректно работает с WebKitGTK. Это проверяется только вручную, чек-лист —
 * в docs/IME.md.
 */
import { createEditor } from './editor'

type Report = (payload: Record<string, unknown>) => void

const wait = (ms: number): Promise<void> => new Promise(resolve => window.setTimeout(resolve, ms))

/** Ставит курсор в конец документа. */
function focusEnd(view: ReturnType<typeof createEditor>['view']): void {
  const end = view.state.doc.length
  view.dispatch({ selection: { anchor: end } })
  view.focus()
}

/**
 * Проигрывает одну композицию: промежуточные состояния → подтверждение.
 * Возвращает наблюдения за время композиции.
 */
async function compose(
  view: ReturnType<typeof createEditor>['view'],
  steps: string[],
  committed: string
): Promise<Record<string, unknown>> {
  const content = view.contentDOM
  // `composing` у CodeMirror — это «пришли изменения от движка» (>0), а факт
  // активной композиции — `compositionStarted` (>=0). Синтетические события
  // дают второе и не дают первого, поэтому фиксируем именно его.
  const observations: Record<string, unknown> = {
    compositionStartedSeen: false,
    markElementsDuringComposition: [] as number[],
    docLengthDuringComposition: [] as number[]
  }

  content.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))

  for (const step of steps) {
    // Движок пишет промежуточный текст в contenteditable напрямую, в ту строку,
    // где стоит курсор. Курсор всегда в конце документа, поэтому берём последнюю
    // отрисованную строку, а не первую (иначе текст уедет в заголовок).
    const lines = content.querySelectorAll('.cm-line')
    const textNode = lines.length > 0 ? lines[lines.length - 1].lastChild : null
    if (textNode && textNode.nodeType === Node.TEXT_NODE) {
      textNode.nodeValue = (textNode.nodeValue ?? '') + step
    }
    content.dispatchEvent(
      new CompositionEvent('compositionupdate', { bubbles: true, data: step })
    )
    await wait(16)

    if (view.compositionStarted) observations.compositionStartedSeen = true
    const marks = content.querySelectorAll('.cm-mark, .cm-mark-code, .cm-mark-strong').length
    ;(observations.markElementsDuringComposition as number[]).push(marks)
    ;(observations.docLengthDuringComposition as number[]).push(view.state.doc.length)
  }

  // Подтверждение: движок фиксирует итоговый текст.
  view.dispatch({
    changes: { from: view.state.doc.length, insert: committed },
    selection: { anchor: view.state.doc.length + committed.length },
    userEvent: 'input.type'
  })
  content.dispatchEvent(
    new CompositionEvent('compositionend', { bubbles: true, data: committed })
  )
  await wait(30)
  return observations
}

export async function runImeCheck(host: HTMLElement, report: Report): Promise<void> {
  const results: Record<string, unknown>[] = []

  try {
    // 1. Китайский: пиньинь → иероглифы.
    {
      const editor = createEditor({ parent: host, doc: '', deferLanguage: false })
      await editor.languageReady
      focusEnd(editor.view)
      const obs = await compose(editor.view, ['n', 'ni', 'nih', 'niha', 'nihao'], '你好')
      const text = editor.view.state.doc.toString()
      results.push({
        name: 'пиньинь → 你好',
        expected: '你好',
        actual: text,
        passed: text === '你好',
        ...obs
      })
      editor.view.destroy()
    }

    // 2. Японский: кана → иероглифы (kana → kanji).
    {
      const editor = createEditor({ parent: host, doc: '', deferLanguage: false })
      await editor.languageReady
      focusEnd(editor.view)
      const obs = await compose(editor.view, ['k', 'ka', 'kan', 'kanj', 'kanji'], '漢字')
      const text = editor.view.state.doc.toString()
      results.push({
        name: 'кана → 漢字',
        expected: '漢字',
        actual: text,
        passed: text === '漢字',
        ...obs
      })
      editor.view.destroy()
    }

    // 3. Корейский: латиница → хангыль (jamo собирается в слог).
    {
      const editor = createEditor({ parent: host, doc: '', deferLanguage: false })
      await editor.languageReady
      focusEnd(editor.view)
      const obs = await compose(editor.view, ['h', 'ha', 'han', 'hang', 'hangu', 'hangul'], '한글')
      const text = editor.view.state.doc.toString()
      results.push({
        name: 'латиница → 한글',
        expected: '한글',
        actual: text,
        passed: text === '한글',
        ...obs
      })
      editor.view.destroy()
    }

    // 4. Композиция внутри размеченной строки: декорации не должны её рвать.
    {
      const doc = '# Заголовок\n\nтекст **жирный** и *курсив*\n'
      const editor = createEditor({ parent: host, doc, deferLanguage: false })
      await editor.languageReady
      focusEnd(editor.view)
      const before = editor.view.state.doc.toString()
      const obs = await compose(editor.view, ['n', 'ni', 'nih', 'niha', 'nihao'], '你好')
      const after = editor.view.state.doc.toString()
      results.push({
        name: 'композиция в документе с разметкой',
        expected: before + '你好',
        actual: after,
        passed: after === before + '你好',
        ...obs
      })
      editor.view.destroy()
    }

    // 5. Undo после композиции: композиция не должна распасться на куски.
    {
      const editor = createEditor({ parent: host, doc: '', deferLanguage: false })
      await editor.languageReady
      focusEnd(editor.view)
      await compose(editor.view, ['n', 'ni', 'nih', 'niha', 'nihao'], '你好')
      const afterCompose = editor.view.state.doc.toString()

      const { undo } = await import('@codemirror/commands')
      undo(editor.view)
      await wait(20)
      const afterUndo = editor.view.state.doc.toString()

      results.push({
        name: 'undo после композиции',
        expected: 'пусто (композиция — один шаг)',
        actual: JSON.stringify(afterUndo),
        passed: afterCompose === '你好' && afterUndo === '',
        afterCompose,
        afterUndo
      })
      editor.view.destroy()
    }

    // 6. Enter во время композиции не должен продолжать список или рвать её.
    {
      const doc = '- пункт'
      const editor = createEditor({ parent: host, doc, deferLanguage: false })
      await editor.languageReady
      focusEnd(editor.view)
      const content = editor.view.contentDOM
      content.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
      const lines = content.querySelectorAll('.cm-line')
      const textNode = lines.length > 0 ? lines[lines.length - 1].lastChild : null
      if (textNode && textNode.nodeType === Node.TEXT_NODE) {
        textNode.nodeValue = (textNode.nodeValue ?? '') + 'nihao'
      }
      content.dispatchEvent(
        new CompositionEvent('compositionupdate', { bubbles: true, data: 'nihao' })
      )
      await wait(16)

      content.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      )
      await wait(16)
      const duringComposition = editor.view.state.doc.toString()

      editor.view.dispatch({
        changes: { from: editor.view.state.doc.length, insert: '你好' },
        selection: { anchor: editor.view.state.doc.length + 2 },
        userEvent: 'input.type'
      })
      content.dispatchEvent(
        new CompositionEvent('compositionend', { bubbles: true, data: '你好' })
      )
      await wait(30)
      const final = editor.view.state.doc.toString()
      results.push({
        name: 'Enter во время композиции не продолжает список',
        expected: '- пункт你好 (без новой строки списка)',
        actual: final,
        duringComposition,
        passed: duringComposition === '- пункт' && final === '- пункт你好'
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
    userAgent: navigator.userAgent,
    note: 'Симуляция DOM-событий композиции; настоящий IME не проверялся'
  })
}
