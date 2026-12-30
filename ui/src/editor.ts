import { history, historyKeymap } from '@codemirror/commands'
import { defaultKeymap } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { foldGutter, foldKeymap } from '@codemirror/language'
import { Emoji, GFM, Subscript, Superscript } from '@lezer/markdown'

/** Расширения Mark Text (§4.1.3): над-/подстрочные и emoji распознаются
 *  синтаксическим деревом, чтобы декорации видели границы узлов. */
const MARKTEXT_INLINE = [GFM, Subscript, Superscript, Emoji]
import { Compartment, EditorState, type Extension } from '@codemirror/state'
import { EditorView, drawSelection, keymap } from '@codemirror/view'

import { readPastePayload, resolvePaste } from './paste'
import { mathRendering } from './math'
import { modesExtension, DEFAULT_MODES, type ViewModes } from './modes'
import { searchHighlighting } from './search'
import { smartTyping } from './smart'
import { spellHighlighter } from './spell'
import { formatToolbar } from './toolbar'
import {
  createLiveMarkdown,
  imageClickHandler,
  imageResizeHandler,
  linkClickHandler,
  taskClickHandler,
  type DecorationMode
} from './wysiwyg'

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
  /** Документ изменился: интерфейс отмечает вкладку несохранённой. */
  onChange?: () => void
  /** Любое изменение, выделение или прокрутка: интерфейс обновляет outline. */
  onUpdate?: (view: EditorView) => void
}

export interface EditorHandle {
  view: EditorView
  /** Когда подсветка подключилась (для меток спайка). */
  languageReady: Promise<void>
  /** Включить или выключить WYSIWYG-декорации для текущего состояния. */
  setDecorations(enabled: boolean, mode: DecorationMode, compartment?: Compartment): void
  /** Переключить режимы §4.3 (read-only, focus, typewriter). */
  setModes(next: ViewModes, compartment?: Compartment): void
}

export interface TabStateOptions {
  decorations?: boolean
  decorationMode?: DecorationMode
  pasteAsMarkdown?: boolean
  onChange?: () => void
}

export interface TabDocument {
  state: EditorState
  /** Отдельный Compartment на вкладку: режим исходника переключается по вкладке. */
  decorations: Compartment
  /** Compartment режимов §4.3: read-only, focus, typewriter. */
  modes: Compartment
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
  // Ctrl+Shift+V — вставить как plain text, минуя конвертацию HTML.
  const modifiers = event as unknown as { ctrlKey?: boolean; shiftKey?: boolean }
  const mode: 'auto' | 'plain' = modifiers.ctrlKey && modifiers.shiftKey ? 'plain' : 'auto'

  void resolvePaste(payload, mode).then(markdown => {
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

function baseExtensions(
  pasteAsMarkdown: boolean,
  onChange?: () => void,
  onUpdate?: (view: EditorView) => void
): Extension[] {
  const extensions = [
    EditorState.allowMultipleSelections.of(true),
    history({ minDepth: 1000, newGroupDelay: 500 }),
    drawSelection(),
    EditorView.lineWrapping,
    foldGutter(),
    keymap.of(foldKeymap),
    ...smartTyping(),
    taskClickHandler(),
    linkClickHandler(),
    imageClickHandler(),
    imageResizeHandler(),
    formatToolbar(),
    mathRendering(),
    searchHighlighting,
    spellHighlighter(),
    keymap.of([...defaultKeymap, ...historyKeymap])
  ]
  if (pasteAsMarkdown) {
    extensions.push(EditorView.domEventHandlers({ paste: pasteHandler }))
  }
  if (onChange) {
    extensions.push(
      EditorView.updateListener.of(update => {
        if (update.docChanged) onChange()
      })
    )
  }
  if (onUpdate) {
    extensions.push(
      EditorView.updateListener.of(update => {
        if (update.docChanged || update.selectionSet || update.viewportChanged) onUpdate(update.view)
      })
    )
  }
  return extensions
}

function decorationExtensions(enabled: boolean, mode: DecorationMode): Extension[] {
  return enabled ? [createLiveMarkdown(mode)] : []
}

/**
 * Состояние новой вкладки. Подсветка подключается сразу: чанк редактора к этому
 * моменту уже загружен, а бюджет новой вкладки (150 мс) не ждёт простоя.
 */
export function createTabState(doc: string, options: TabStateOptions = {}): TabDocument {
  const decorations = new Compartment()
  const modes = new Compartment()
  const mode = options.decorationMode ?? 'full'
  const extensions = [
    markdown({ extensions: MARKTEXT_INLINE }),
    decorations.of(decorationExtensions(options.decorations ?? true, mode)),
    modes.of(modesExtension(DEFAULT_MODES)),
    ...baseExtensions(options.pasteAsMarkdown ?? true, options.onChange)
  ]
  return {
    state: EditorState.create({ doc, extensions }),
    decorations,
    modes
  }
}

export function createEditor({
  parent,
  doc,
  deferLanguage = false,
  decorations = true,
  decorationMode = 'full',
  pasteAsMarkdown = true,
  onChange,
  onUpdate
}: EditorOptions): EditorHandle {
  const language = new Compartment()
  const mode = new Compartment()
  const modes = new Compartment()
  const extensions = [
    language.of([]),
    mode.of([]),
    modes.of(modesExtension(DEFAULT_MODES)),
    ...baseExtensions(pasteAsMarkdown, onChange, onUpdate)
  ]

  const view = new EditorView({
    parent,
    state: EditorState.create({ doc, extensions })
  })

  let done: () => void = () => undefined
  const languageReady = new Promise<void>(resolve => {
    done = resolve
  })

  const setDecorations = (enabled: boolean, decoration: DecorationMode, compartment?: Compartment): void => {
    view.dispatch({
      effects: (compartment ?? mode).reconfigure(
        decorationExtensions(enabled, decoration)
      )
    })
  }

  /** Переключает режимы §4.3 для указанной вкладки (или текущей). */
  const setModes = (next: ViewModes, compartment?: Compartment): void => {
    view.dispatch({
      effects: (compartment ?? modes).reconfigure(modesExtension(next))
    })
  }

  const enableLanguage = (): void => {
    view.dispatch({ effects: language.reconfigure([markdown({ extensions: MARKTEXT_INLINE })]) })
    setDecorations(decorations, decorationMode)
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

  return { view, languageReady, setDecorations, setModes }
}
