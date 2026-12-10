import { history, historyKeymap } from '@codemirror/commands'
import { defaultKeymap } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, drawSelection, keymap } from '@codemirror/view'

import { createLiveMarkdown, type DecorationMode } from './wysiwyg'

export interface EditorOptions {
  parent: HTMLElement
  doc: string
  /**
   * Отложить разбор Markdown до простоя. Редактор принимает ввод сразу, подсветка
   * приходит следующим кадром: разбор 10 000 строк на старте — это ~150–250 мс,
   * которые иначе попадают в бюджет NFR-PERF-1.
   */
  deferLanguage?: boolean
  /**
   * Подключать WYSIWYG-декорации. Отключается только для диагностических
   * замеров: так видно, сколько задержки ввода даёт перестройка набора.
   */
  decorations?: boolean
  /**
   * Режим декораций для диагностики: `full` — рабочий, остальные убирают по
   * одному подозреваемому (заголовки, скрытие маркеров).
   */
  decorationMode?: DecorationMode
}

export interface EditorHandle {
  view: EditorView
  /** Когда подсветка подключилась (для меток спайка). */
  languageReady: Promise<void>
}

export function createEditor({
  parent,
  doc,
  deferLanguage = false,
  decorations = true,
  decorationMode = 'full'
}: EditorOptions): EditorHandle {
  const language = new Compartment()
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        language.of([]),
        history(),
        drawSelection(),
        EditorView.lineWrapping,
        keymap.of([...defaultKeymap, ...historyKeymap])
      ]
    })
  })

  let done: () => void = () => undefined
  const languageReady = new Promise<void>(resolve => {
    done = resolve
  })

  const enableLanguage = (): void => {
    const extensions = decorations ? [markdown(), createLiveMarkdown(decorationMode)] : [markdown()]
    view.dispatch({ effects: language.reconfigure(extensions) })
    done()
  }

  if (deferLanguage) {
    // requestIdleCallback есть не во всех WebView; таймер — достаточный запасной путь.
    const schedule = (globalThis as { requestIdleCallback?: (cb: () => void) => void })
      .requestIdleCallback
    if (typeof schedule === 'function') schedule(enableLanguage)
    else window.setTimeout(enableLanguage, 0)
  } else {
    enableLanguage()
  }

  return { view, languageReady }
}
