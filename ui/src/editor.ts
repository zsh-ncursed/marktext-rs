import { history, historyKeymap } from '@codemirror/commands'
import { defaultKeymap } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, drawSelection, keymap } from '@codemirror/view'

import { readPastePayload, resolvePaste } from './paste'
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
  /**
   * Преобразовывать HTML из буфера в Markdown (FR-EDIT-7). Отключается в замерах,
   * чтобы посторонняя работа не попадала в замеры ввода.
   */
  pasteAsMarkdown?: boolean
}

export interface EditorHandle {
  view: EditorView
  /** Когда подсветка подключилась (для меток спайка). */
  languageReady: Promise<void>
}

/**
 * Обработчик вставки: если в буфере есть HTML с форматированием, он превращается
 * в Markdown и вставляется вместо исходной разметки.
 *
 * Возвращает `true`, чтобы CodeMirror не вставил HTML как plain text. Асинхронная
 * часть (загрузка конвертера) не должна терять позицию курсора, поэтому вставка
 * идёт через `dispatch` уже после разрешения промиса, с проверкой, что документ
 * не изменился за это время.
 */
function pasteHandler(event: ClipboardEvent, view: EditorView): boolean {
  const payload = readPastePayload(event.clipboardData)
  if (!payload.html && !payload.text) return false

  const at = view.state.selection.main
  const docVersion = view.state.doc.length
  const selectionVersion = `${at.from}:${at.to}`

  void resolvePaste(payload).then(markdown => {
    if (markdown === null) return
    // Пока грузился конвертер, пользователь мог продолжить печатать: вставляем
    // только если выделение и длина документа не изменились.
    const current = view.state.selection.main
    if (view.state.doc.length !== docVersion) return
    if (`${current.from}:${current.to}` !== selectionVersion) return

    view.dispatch({
      changes: { from: at.from, to: at.to, insert: markdown },
      selection: { anchor: at.from + markdown.length },
      userEvent: 'input.paste',
      scrollIntoView: true
    })
  })

  event.preventDefault()
  return true
}

export function createEditor({
  parent,
  doc,
  deferLanguage = false,
  decorations = true,
  decorationMode = 'full',
  pasteAsMarkdown = true
}: EditorOptions): EditorHandle {
  const language = new Compartment()
  const extensions = [
    language.of([]),
    history(),
    drawSelection(),
    EditorView.lineWrapping,
    keymap.of([...defaultKeymap, ...historyKeymap])
  ]

  if (pasteAsMarkdown) {
    extensions.push(EditorView.domEventHandlers({ paste: pasteHandler }))
  }

  const view = new EditorView({
    parent,
    state: EditorState.create({ doc, extensions })
  })

  let done: () => void = () => undefined
  const languageReady = new Promise<void>(resolve => {
    done = resolve
  })

  const enableLanguage = (): void => {
    const next = decorations ? [markdown(), createLiveMarkdown(decorationMode)] : [markdown()]
    view.dispatch({ effects: language.reconfigure(next) })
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
