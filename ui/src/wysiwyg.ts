/**
 * Минимальный WYSIWYG-слой: маркеры разметки скрываются, когда курсор не на их строке,
 * а на текущей строке показываются приглушённо. Заголовки получают размер строки.
 *
 * Набор декораций строится только для видимой области с запасом в `VIEWPORT_MARGIN_LINES`
 * строк. Полный обход документа на каждый keystroke стоил 14 мс из 24 при бюджете
 * NFR-PERF-3 в 16 мс (docs/BENCH.md, §9.2 п.1): CodeMirror всё равно рисует только
 * видимые строки, поэтому декорации за пределами viewport не нужны.
 *
 * Ссылки и картинки обрабатываются как единое целое (`Link`, `Image`): их дочерние
 * `LinkMark` и `URL` скрываются одной парой диапазонов, а не по отдельности. Иначе
 * alt-текст склеивался с адресом — `![схема](./pic.png)` показывалось как
 * `схема./pic.png`, а `[сайт](url)` как `сайтurl`.
 */
import { syntaxTree } from '@codemirror/language'
import { type EditorState, type Range } from '@codemirror/state'
import {
  type DecorationSet,
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type ViewUpdate
} from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'

import { ImageWidget, resolveImageUrl } from './images'

const MAX_INLINE_MARK_LENGTH = 4

/** Запас строк сверх видимой области: прокрутка на строку-две не должна перестраивать набор. */
const VIEWPORT_MARGIN_LINES = 20

const MARK_CLASSES: Record<string, string> = {
  EmphasisMark: 'cm-mark-em',
  StrongEmphasisMark: 'cm-mark-strong',
  CodeMark: 'cm-mark-code',
  StrikethroughMark: 'cm-mark-strike',
  LinkMark: 'cm-mark-link',
  QuoteMark: 'cm-mark-quote',
  HeaderMark: 'cm-mark-header',
  ListMark: 'cm-mark-list',
  URL: 'cm-mark-url'
}

const HEADING_RE = /^(?:ATX|Setext)Heading([1-6])$/

class TaskCheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly from: number,
    readonly to: number
  ) {
    super()
  }

  override eq(other: TaskCheckboxWidget): boolean {
    return other.checked === this.checked && other.from === this.from && other.to === this.to
  }

  toDOM(): HTMLElement {
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    checkbox.className = 'cm-task-checkbox'
    checkbox.checked = this.checked
    checkbox.title = 'Переключить задачу'
    checkbox.dataset.taskFrom = String(this.from)
    checkbox.dataset.taskTo = String(this.to)
    return checkbox
  }

  override ignoreEvent(): boolean {
    return true
  }
}

/**
 * Режим построения декораций. `full` — рабочий. Остальные нужны только замерам:
 * они по одному убирают подозреваемых в стоимости раскладки, чтобы понять, что
 * именно даёт 6 мс сверх «голого» редактора (docs/BENCH.md, §9.2 п.1).
 */
export type DecorationMode = 'full' | 'no-headings' | 'no-replace' | 'none'

export interface DocRange {
  from: number
  to: number
}

/**
 * Диапазоны, которые надо скрыть у ссылки или картинки: префикс (`[` или `![`)
 * и суффикс (`](адрес)`). Текст между ними — alt картинки или подпись ссылки —
 * остаётся видимым.
 *
 * Возвращает `null`, если конструкция не разобрана (например, сноска или
 * автоссылка): тогда узел не трогаем и не спускаемся в его детей, чтобы не
 * получить ту же склейку другим способом.
 */
export function linkHideRanges(
  state: EditorState,
  node: SyntaxNode
): [number, number][] | null {
  const children: SyntaxNode[] = []
  for (let child = node.firstChild; child; child = child.nextSibling) children.push(child)
  if (children.length < 3) return null

  const first = children[0]
  if (first.name !== 'LinkMark') return null

  // Закрывающая скобка подписи: первый LinkMark после префикса с текстом `]`.
  const close = children.find(
    child => child !== first && child.name === 'LinkMark' && state.doc.sliceString(child.from, child.to) === ']'
  )
  if (!close) return null

  return [
    [first.from, first.to],
    [close.from, node.to]
  ]
}

/**
 * Разбирает `![alt](путь "подсказка")` на alt и локальный путь.
 * Возвращает `null`, если узел нетипичный: тогда обычное скрытие маркеров
 * всё равно оставляет документ читаемым.
 */
function imageParts(state: EditorState, node: SyntaxNode): { alt: string; target: string } | null {
  const hide = linkHideRanges(state, node)
  if (!hide) return null
  const suffix = state.doc.sliceString(hide[1][0], hide[1][1])
  if (!suffix.startsWith('](') || !suffix.endsWith(')')) return null
  let target = suffix.slice(2, -1).trim()
  if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1)
  // Необязательный заголовок: `pic.png "подсказка"` или `pic.png 'подсказка'`.
  const title = target.search(/\s+["']/)
  if (title > 0) target = target.slice(0, title).trim()
  if (!target) return null
  return { alt: state.doc.sliceString(hide[0][1], hide[1][0]), target }
}

/**
 * Строит декорации для диапазона `range` (по умолчанию — весь документ).
 * Обход `syntaxTree` ограничен диапазоном, поэтому стоимость пропорциональна
 * числу видимых строк, а не размеру файла.
 */
export function buildDecorations(
  state: EditorState,
  range?: DocRange,
  mode: DecorationMode = 'full'
): DecorationSet {
  const cursorLine = state.doc.lineAt(state.selection.main.head).number
  const ranges: Range<Decoration>[] = []
  const from = range ? range.from : 0
  const to = range ? range.to : state.doc.length

  // `none` — контрольная точка: тот же редактор и та же разметка, но без декораций.
  if (mode === 'none') return Decoration.none

  syntaxTree(state).iterate({
    from,
    to,
    enter: node => {
      const heading = HEADING_RE.exec(node.name)
      if (heading) {
        if (mode === 'no-headings') return
        const level = heading[1]
        const line = state.doc.lineAt(node.from)
        ranges.push(Decoration.line({ class: `cm-heading cm-h${level}` }).range(line.from))
        return
      }

      const line = state.doc.lineAt(node.from)
      const active = line.number === cursorLine

      // Чекбокс task-list остаётся кликабельным и на строке с курсором:
      // это отдельный интерактивный элемент, а не маркер разметки.
      if (node.name === 'TaskMarker' && mode === 'full' && node.from >= from && node.to <= to) {
        const raw = state.doc.sliceString(node.from, node.to)
        ranges.push(
          Decoration.replace({
            widget: new TaskCheckboxWidget(raw !== '[ ]', node.from, node.to)
          }).range(node.from, node.to)
        )
        return false
      }

      // Локальную картинку показываем как <img>. На строке с курсором и в
      // режиме исходника остаётся обычная разметка — её можно править.
      if (node.name === 'Image' && !active && mode === 'full' && node.from >= from && node.to <= to) {
        const parts = imageParts(state, node.node)
        const url = parts ? resolveImageUrl(parts.target) : null
        if (parts && url) {
          ranges.push(
            Decoration.replace({ widget: new ImageWidget(url, parts.alt) }).range(node.from, node.to)
          )
          return false
        }
      }

      // Ссылка и картинка: скрываем префикс и суффикс одной парой диапазонов и
      // не спускаемся в детей, иначе их LinkMark/URL обработаются по отдельности
      // и подпись склеится с адресом.
      if (node.name === 'Link' || node.name === 'Image') {
        const hide = linkHideRanges(state, node.node)
        if (!hide) return false

        const className = node.name === 'Image' ? 'cm-mark-image' : 'cm-mark-link'

        for (const [rawFrom, rawTo] of hide) {
          const hideFrom = Math.max(from, rawFrom)
          const hideTo = Math.min(to, rawTo)
          if (hideTo <= hideFrom) continue
          if (active) {
            ranges.push(
              Decoration.mark({ class: `${className} cm-mark-active` }).range(hideFrom, hideTo)
            )
          } else if (mode === 'no-replace') {
            ranges.push(Decoration.mark({ class: className }).range(hideFrom, hideTo))
          } else {
            ranges.push(Decoration.replace({ class: className }).range(hideFrom, hideTo))
          }
        }
        return false
      }

      if (!node.name.endsWith('Mark')) return
      if (node.to - node.from > MAX_INLINE_MARK_LENGTH) return

      const className = MARK_CLASSES[node.name] ?? 'cm-mark'
      if (active) {
        ranges.push(Decoration.mark({ class: `${className} cm-mark-active` }).range(node.from, node.to))
      } else if (mode === 'no-replace') {
        // Маркер остаётся в раскладке: так видно, сколько стоит именно скрытие
        // через `replace`, а не сама разметка.
        ranges.push(Decoration.mark({ class: className }).range(node.from, node.to))
      } else {
        ranges.push(Decoration.replace({ class: className }).range(node.from, node.to))
      }
    }
  })

  ranges.sort((a, b) => a.from - b.from || a.value.startSide - b.value.startSide)
  return Decoration.set(ranges, true)
}

/** Видимый диапазон с запасом в `VIEWPORT_MARGIN_LINES` строк с каждой стороны. */
export function viewportRange(view: EditorView): DocRange {
  const doc = view.state.doc
  const firstLine = doc.lineAt(view.viewport.from).number
  const lastLine = doc.lineAt(view.viewport.to).number
  const startLine = Math.max(1, firstLine - VIEWPORT_MARGIN_LINES)
  const endLine = Math.min(doc.lines, lastLine + VIEWPORT_MARGIN_LINES)
  return { from: doc.line(startLine).from, to: doc.line(endLine).to }
}

/** Декорации для текущей видимой области — то, что реально рисуется. */
export function buildViewportDecorations(
  view: EditorView,
  mode: DecorationMode = 'full'
): DecorationSet {
  return buildDecorations(view.state, viewportRange(view), mode)
}

/** Плагин декораций для заданного режима. */
export function createLiveMarkdown(mode: DecorationMode = 'full') {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet

      constructor(view: EditorView) {
        this.decorations = buildViewportDecorations(view, mode)
      }

      update(update: ViewUpdate) {
        if (update.docChanged || update.selectionSet || update.viewportChanged) {
          this.decorations = buildViewportDecorations(update.view, mode)
        }
      }
    },
    { decorations: plugin => plugin.decorations }
  )
}

/** Подготовка переключения `[ ]` ↔ `[x]` по ranges чекбокса. */
export function taskToggleSpec(
  state: EditorState,
  from: number,
  to: number
): { changes: { from: number; to: number; insert: string }[] } | null {
  const raw = state.doc.sliceString(from, to)
  if (raw !== '[ ]' && raw !== '[x]' && raw !== '[X]') return null
  return { changes: [{ from, to, insert: raw === '[ ]' ? '[x]' : '[ ]' }] }
}

/** Переключает задачу под курсором мыши, сохраняя исходный Markdown. */
export function toggleTask(view: EditorView, from: number, to: number): boolean {
  const spec = taskToggleSpec(view.state, from, to)
  if (!spec) return false
  view.dispatch({ ...spec, userEvent: 'input.task', scrollIntoView: true })
  return true
}

/** Клик по виджету чекбокса не должен двигать текстовый курсор. */
export function taskClickHandler() {
  return EditorView.domEventHandlers({
    mousedown(event, view) {
      const target = event.target
      if (!(target instanceof HTMLElement)) return false
      const checkbox = target.closest<HTMLInputElement>('input[data-task-from]')
      if (!checkbox) return false
      const from = Number(checkbox.dataset.taskFrom)
      const to = Number(checkbox.dataset.taskTo)
      if (!Number.isFinite(from) || !Number.isFinite(to)) return false
      event.preventDefault()
      view.focus()
      return toggleTask(view, from, to)
    }
  })
}

/** URL ссылки в позиции `pos`, если там есть `Link` или автоссылка. */
export function linkUrlAt(state: EditorState, pos: number): string | null {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1)
  while (node && node.name !== 'Link' && node.name !== 'Autolink') node = node.parent
  if (!node) return null

  let url: string | null = null
  syntaxTree(state).iterate({
    from: node.from,
    to: node.to,
    enter(child) {
      if (child.name === 'URL') url = state.doc.sliceString(child.from, child.to)
    }
  })
  if (url) return url

  const raw = state.doc.sliceString(node.from, node.to)
  const autolink = /^<?https?:\/\/[^>\s]+>?$/i.exec(raw)
  return autolink ? autolink[0].replace(/^<|>$/g, '') : null
}

/** Ctrl+Click по ссылке открывает её в браузере (FR-EDIT-12). */
export function linkClickHandler() {
  return EditorView.domEventHandlers({
    click(event, view) {
      if (!(event.ctrlKey || event.metaKey) || event.button !== 0) return false
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
      if (pos === null) return false
      const url = linkUrlAt(view.state, pos)
      if (!url) return false
      event.preventDefault()
      window.dispatchEvent(new CustomEvent<string>('marktext:open-url', { detail: url }))
      return true
    }
  })
}

/** Метаданные картинки под курсором: диапазон пути и сам путь. */
export interface ImageTarget {
  from: number
  to: number
  alt: string
  target: string
}

/** Находит картинку в позиции `pos` и возвращает диапазон её пути. */
export function imageAt(state: EditorState, pos: number): ImageTarget | null {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1)
  while (node && node.name !== 'Image') node = node.parent
  if (!node) return null

  const parts = imageParts(state, node)
  const hide = linkHideRanges(state, node)
  if (!parts || !hide) return null
  const suffix = state.doc.sliceString(hide[1][0], hide[1][1])
  if (!suffix.startsWith('](') || !suffix.endsWith(')')) return null
  return { from: hide[1][0] + 2, to: hide[1][1] - 1, alt: parts.alt, target: parts.target }
}

/** Клик по отрендеренной картинке открывает диалог правки пути (FR-EDIT-10). */
export function imageClickHandler() {
  return EditorView.domEventHandlers({
    click(event, view) {
      if (event.ctrlKey || event.metaKey || event.button !== 0) return false
      const target = event.target
      if (!(target instanceof HTMLElement) || !target.closest('.cm-image')) return false
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
      if (pos === null) return false
      const info = imageAt(view.state, pos)
      if (!info) return false
      event.preventDefault()
      window.dispatchEvent(new CustomEvent<ImageTarget>('marktext:image', { detail: info }))
      return true
    }
  })
}

/** Рабочий режим: то, что подключается в приложении. */
export const liveMarkdown = createLiveMarkdown('full')
