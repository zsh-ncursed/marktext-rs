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
import { EditorSelection, type EditorState, type Range } from '@codemirror/state'
import {
  type DecorationSet,
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type ViewUpdate
} from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'

import { DiagramWidget, isRenderableDiagram, setDiagramTheme } from './diagrams'
import { ImageWidget, resolveImageUrl } from './images'

const MAX_INLINE_MARK_LENGTH = 4

/** Тема диаграмм: 'dark'/'default' по активной теме документа. */
let diagramTheme = 'default'

/** Переключает тему mermaid (§5.4 п.7: кэш привязан к теме). */
export function setWysiwygDiagramTheme(theme: string): void {
  diagramTheme = theme === 'dark' ? 'dark' : 'default'
  setDiagramTheme(diagramTheme)
}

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

/** Типы GitHub Alerts (§4.1.3): `> [!NOTE]`, `> [!TIP]` и т.д. */
const ALERT_TYPES = ['note', 'tip', 'important', 'warning', 'caution'] as const
export type AlertType = (typeof ALERT_TYPES)[number]

/** Тип алерта blockquote, начинающегося строкой `[!TYPE]`; `null` — не алерт. */
export function alertTypeOf(text: string): AlertType | null {
  const found = /(?:^|\>)\s*\[!(\w+)\]/.exec(text)
  const type = found?.[1]?.toLowerCase()
  return type && (ALERT_TYPES as readonly string[]).includes(type)
    ? (type as AlertType)
    : null
}

/** Стиль текста inline-разметки: контейнеры `Emphasis`, `StrongEmphasis` и
 *  `Strikethrough` оборачивают текст маркерами (`*`, `**`, `~~`), которые
 *  ниже прячутся `replace`-ом. Сам текст должен стать жирным/курсивным/
 *  зачёркнутым — раньше декорировались только маркеры, и контент оставался
 *  обычным (§4.10). */
const TEXT_STYLE_CLASS: Record<string, string> = {
  Emphasis: 'cm-mark-em',
  StrongEmphasis: 'cm-mark-strong',
  Strikethrough: 'cm-mark-strike',
  InlineCode: 'cm-mark-code',
  // Расширения Mark Text (§4.1.3): парсер MARKTEXT_INLINE даёт узлы
  // Superscript/Subscript с теми же парами `*Mark`-границ.
  Superscript: 'cm-mark-sup',
  Subscript: 'cm-mark-sub'
}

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
 * Режим построения декораций. `full` — рабочий. `view` — просмотр (§4.3):
 * маркеры прячутся даже на строке курсора, чтобы не осталось ни одного
 * символа разметки. Остальные нужны только замерам: они по одному убирают
 * подозреваемых в стоимости раскладки, чтобы понять, что именно даёт 6 мс
 * сверх «голого» редактора (docs/BENCH.md, §9.2 п.1).
 */
export type DecorationMode = 'full' | 'view' | 'no-headings' | 'no-replace' | 'none'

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

interface ImageParts {
  alt: string
  target: string
  title?: string
  angle?: boolean
  width?: number
  height?: number
}

/** Разбирает содержимое `(...)`: путь, подсказку и суффикс размера. */
function parseImageDestination(rawInput: string): Omit<ImageParts, 'alt'> | null {
  let raw = rawInput.trim()

  // Размер может стоять и после подсказки: `pic.png "титл" =300x200`.
  let width: number | undefined
  let height: number | undefined
  const size = /\s*=\s*(\d+)x(\d+)\s*$/.exec(raw)
  if (size) {
    raw = raw.slice(0, size.index).trim()
    width = Number(size[1])
    height = Number(size[2])
  }

  // Необязательный заголовок: `pic.png "подсказка"` или `pic.png 'подсказка'`.
  let title: string | undefined
  const quoted = /^(.*?)\s+(["'])([\s\S]*)\2$/.exec(raw)
  if (quoted) {
    raw = quoted[1].trim()
    title = `${quoted[2]}${quoted[3]}${quoted[2]}`
  }

  const angle = raw.startsWith('<') && raw.endsWith('>')
  if (angle) raw = raw.slice(1, -1)
  if (!raw) return null
  return { target: raw, title, angle, width, height }
}

/** Разбирает обычную картинку, распознанную синтаксическим деревом. */
function imageParts(state: EditorState, node: SyntaxNode): ImageParts | null {
  const hide = linkHideRanges(state, node)
  if (!hide) return null
  const suffix = state.doc.sliceString(hide[1][0], hide[1][1])
  if (!suffix.startsWith('](') || !suffix.endsWith(')')) return null
  const parsed = parseImageDestination(suffix.slice(2, -1))
  if (!parsed) return null
  return { alt: state.doc.sliceString(hide[0][1], hide[1][0]), ...parsed }
}

interface SizedImage {
  from: number
  to: number
  parts: ImageParts
}

/**
 * GFM-парсер обрывает `Image` на `![...]`, если в адресе есть пробел перед
 * `=ШxВ`. такие картинки разбираем отдельно и рисуем целиком.
 * Сканируем с запасом до начала видимой области, чтобы картинка, начавшаяся
 * выше viewport, не терялась.
 */
function sizedImages(state: EditorState, range: DocRange): SizedImage[] {
  const scanFrom = Math.max(0, range.from - 512)
  const text = state.doc.sliceString(scanFrom, range.to)
  const found: SizedImage[] = []
  const re = /!\[([^\]]*)\]\(([^)]*)\)/g
  for (let match = re.exec(text); match; match = re.exec(text)) {
    const parts = parseImageDestination(match[2])
    if (!parts || parts.width === undefined || parts.height === undefined) continue
    found.push({
      from: scanFrom + match.index,
      to: scanFrom + match.index + match[0].length,
      parts: { alt: match[1], ...parts }
    })
  }
  return found
}

/** Картинка с размером по точному диапазону узла. */
function sizedImageAt(state: EditorState, from: number, to: number): ImageTarget | null {
  const found = sizedImages(state, { from, to }).find(item => item.from === from && item.to === to)
  return found ? sizedInfo(found) : null
}

/** Диапазоны `==выделение==` (§4.1.3): lezer этот синтаксис не разбирает. */
export function highlightRanges(
  state: EditorState,
  range: DocRange
): [number, number][] {
  const out: [number, number][] = []
  const text = state.doc.sliceString(range.from, range.to)
  const re = /==([^=\n]+?)==/g
  for (let match = re.exec(text); match; match = re.exec(text)) {
    out.push([range.from + match.index, range.from + match.index + match[0].length])
  }
  return out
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

  // `full` и `view` рисуют всё (картинки, диаграммы, чекбоксы); `view`
  // дополнительно прячет маркеры на строке курсора.
  const isFull = mode === 'full' || mode === 'view'

  // `none` — контрольная точка: тот же редактор и та же разметка, но без декораций.
  if (mode === 'none') return Decoration.none

  // `==выделение==` (§4.1.3): стиль на текст, маркеры прячутся общим путём
  // снизу по своим диапазонам. На строке с курсором остаётся исходник.
  if (isFull) {
    for (const [hlFrom, hlTo] of highlightRanges(state, { from, to })) {
      if (mode === 'full' && state.doc.lineAt(hlFrom).number === cursorLine) continue
      ranges.push(Decoration.mark({ class: 'cm-mark-highlight' }).range(hlFrom + 2, hlTo - 2))
      ranges.push(Decoration.replace({ class: 'cm-mark' }).range(hlFrom, hlFrom + 2))
      ranges.push(Decoration.replace({ class: 'cm-mark' }).range(hlTo - 2, hlTo))
    }
  }

  // Картинки с ` =ШxВ` GFM не разбирает, поэтому добавляем их отдельно.
  // На строке с курсором и для сетевых адресов оставляем обычную разметку.
  const sized = sizedImages(state, { from, to }).filter(
    item =>
      isFull &&
      item.from >= from &&
      item.to <= to &&
      (mode === 'view' || state.doc.lineAt(item.from).number !== cursorLine) &&
      resolveImageUrl(item.parts.target) !== null
  )
  const covered = (nodeFrom: number, nodeTo: number): boolean =>
    sized.some(item => nodeFrom < item.to && nodeTo > item.from)

  if (isFull) {
    for (const item of sized) {
      const url = resolveImageUrl(item.parts.target)
      if (!url) continue
      ranges.push(
        Decoration.replace({
          widget: new ImageWidget(
            url,
            item.parts.alt,
            item.from,
            item.to,
            item.parts.width,
            item.parts.height
          )
        }).range(item.from, item.to)
      )
    }
  }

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

      // GitHub Alerts: у Blockquote с `[!TYPE]` на первой строке все строки
      // блока получают класс типа; сам маркер остаётся видимым в исходнике.
      if (node.name === 'Blockquote') {
        const first = state.doc.lineAt(node.from)
        const type = alertTypeOf(first.text.replace(/^\s*>\s*/, ''))
        if (type) {
          for (let no = first.number; ; no++) {
            if (no > state.doc.lines) break
            const line = state.doc.line(no)
            if (line.from >= node.to) break
            ranges.push(Decoration.line({ class: `cm-alert cm-alert-${type}` }).range(line.from))
          }
        }
      }

      // Контент emphasis/strong/strike: стиль на диапазон между открывающим
      // и закрывающим маркерами; сами маркеры прячем ниже (`replace`).
      const textClass = TEXT_STYLE_CLASS[node.name]
      if (textClass && node.from >= from && node.to <= to) {
        const first = node.node.firstChild
        const last = node.node.lastChild
        // Открывающий/закрывающий маркеры: `EmphasisMark`, `StrikethroughMark`,
        // `CodeMark` — все заканчиваются на `Mark`; стилизуем текст между ними.
        const open = first?.name.endsWith('Mark') ? first : null
        const close = last?.name.endsWith('Mark') ? last : null
        const contentFrom = open ? open.to : node.from
        const contentTo = close ? close.from : node.to
        if (contentTo > contentFrom) {
          ranges.push(Decoration.mark({ class: textClass }).range(contentFrom, contentTo))
        }
      }

      // Обрывки `![...]` от GFM-парсера не должны рисоваться поверх виджета.
      if (
        covered(node.from, node.to) &&
        (node.name === 'Image' || node.name === 'Link' || node.name === 'URL' || node.name.endsWith('Mark'))
      ) {
        return false
      }

      const line = state.doc.lineAt(node.from)
      const active = line.number === cursorLine

      // Чекбокс task-list остаётся кликабельным и на строке с курсором:
      // это отдельный интерактивный элемент, а не маркер разметки.
      if (node.name === 'TaskMarker' && isFull && node.from >= from && node.to <= to) {
        const raw = state.doc.sliceString(node.from, node.to)
        ranges.push(
          Decoration.replace({
            widget: new TaskCheckboxWidget(raw !== '[ ]', node.from, node.to)
          }).range(node.from, node.to)
        )
        return false
      }

      // Диаграммы (§4.1.3): fence с языком mermaid вне активной строки
      // заменяется на SVG-виджет; исходник правится на активной строке.
      if (node.name === 'FencedCode' && (!active || mode === 'view') && isFull && node.from >= from && node.to <= to) {
        const info = node.node.getChild('CodeInfo')
        const lang = info ? state.doc.sliceString(info.from, info.to).trim().toLowerCase() : ''
        if (isRenderableDiagram(lang)) {
          const open = node.node.firstChild
          const source = open
            ? state.doc.sliceString(open.to, node.to).replace(/\n?[^\n]*$/, '')
            : ''
          if (source.trim()) {
            ranges.push(
              Decoration.replace({
                widget: new DiagramWidget(source, diagramTheme)
              }).range(node.from, node.to)
            )
            return false
          }
        }
      }

      // Локальную картинку показываем как <img>. На строке с курсором и в
      // режиме исходника остаётся обычная разметка — её можно править.
      if (node.name === 'Image' && (!active || mode === 'view') && isFull && node.from >= from && node.to <= to) {
        const parts = imageParts(state, node.node)
        const url = parts ? resolveImageUrl(parts.target) : null
        if (parts && url) {
          ranges.push(
            Decoration.replace({
              widget: new ImageWidget(
                url,
                parts.alt,
                node.from,
                node.to,
                parts.width,
                parts.height
              )
            }).range(node.from, node.to)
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
          if (active && mode !== 'view') {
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
      if (active && mode !== 'view') {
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

/** Метаданные картинки: диапазон содержимого `(...)`, путь, подсказка и размер. */
export interface ImageTarget {
  from: number
  to: number
  alt: string
  target: string
  title?: string
  angle?: boolean
  width?: number
  height?: number
  nodeFrom: number
  nodeTo: number
}

/** Собирает содержимое `(...)` обратно, сохраняя подсказку и угловые скобки. */
export function imageDestination(
  info: Pick<ImageTarget, 'target' | 'title' | 'angle'>,
  size?: { width: number; height: number }
): string {
  const path = info.angle ? `<${info.target}>` : info.target
  const title = info.title ? ` ${info.title}` : ''
  const suffix = size ? ` =${Math.round(size.width)}x${Math.round(size.height)}` : ''
  return `${path}${title}${suffix}`
}

/** Собирает `ImageTarget` из разобранных частей и диапазонов. */
function imageTarget(
  parts: ImageParts,
  from: number,
  to: number,
  nodeFrom: number,
  nodeTo: number
): ImageTarget {
  return {
    from,
    to,
    alt: parts.alt,
    target: parts.target,
    title: parts.title,
    angle: parts.angle,
    width: parts.width,
    height: parts.height,
    nodeFrom,
    nodeTo
  }
}

/** Диапазон содержимого `(...)` у картинки с размером. */
function sizedInfo(item: SizedImage): ImageTarget {
  return imageTarget(
    item.parts,
    item.from + item.parts.alt.length + 4,
    item.to - 1,
    item.from,
    item.to
  )
}

/** Данные картинки по разобранному узлу дерева. */
function imageInfo(state: EditorState, node: SyntaxNode): ImageTarget | null {
  const parts = imageParts(state, node)
  const hide = linkHideRanges(state, node)
  if (!parts || !hide) return null
  const suffix = state.doc.sliceString(hide[1][0], hide[1][1])
  if (!suffix.startsWith('](') || !suffix.endsWith(')')) return null
  return imageTarget(parts, hide[1][0] + 2, hide[1][1] - 1, node.from, node.to)
}

/** Находит картинку в позиции `pos` и возвращает диапазон её пути. */
export function imageAt(state: EditorState, pos: number): ImageTarget | null {
  const sized = sizedImages(state, { from: 0, to: state.doc.length }).find(
    item => pos >= item.from && pos <= item.to
  )
  if (sized) return sizedInfo(sized)

  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1)
  while (node && node.name !== 'Image') node = node.parent
  return node ? imageInfo(state, node) : null
}

/** Картинка по точному диапазону узла — для клика по DOM виджета. */
export function imageAtRange(state: EditorState, from: number, to: number): ImageTarget | null {
  const sized = sizedImageAt(state, from, to)
  if (sized) return sized
  const found: SyntaxNode[] = []
  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (node.name === 'Image' && node.from === from && node.to === to) {
        found.push(node.node)
      }
    }
  })
  return found.length > 0 ? imageInfo(state, found[0]) : null
}

/** Транзакция для записи нового размера картинки ` =ШxВ` в Markdown. */
export function imageSizeSpec(
  state: EditorState,
  info: ImageTarget,
  width: number,
  height: number
): { changes: { from: number; to: number; insert: string }[]; selection: EditorSelection } | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null
  const insert = `![${info.alt}](${imageDestination(info, { width, height })})`
  if (insert === state.doc.sliceString(info.nodeFrom, info.nodeTo)) return null
  return {
    changes: [{ from: info.nodeFrom, to: info.nodeTo, insert }],
    selection: EditorSelection.create([EditorSelection.cursor(info.nodeFrom + insert.length)])
  }
}

/** Drag-состояние ресайза: картинка, стартовый размер и пропорция. */
let resizeDrag: {
  img: HTMLImageElement
  info: ImageTarget
  startX: number
  startY: number
  startW: number
  startH: number
  aspect: number
  view: EditorView
} | null = null

function resizeMove(event: PointerEvent): void {
  if (!resizeDrag) return
  event.preventDefault()
  const dx = event.clientX - resizeDrag.startX
  const width = Math.max(24, resizeDrag.startW + dx)
  const height = Math.max(24, width / resizeDrag.aspect)
  resizeDrag.img.style.width = `${width}px`
  resizeDrag.img.style.height = `${height}px`
}

function resizeEnd(event?: PointerEvent): void {
  if (!resizeDrag) return
  const drag = resizeDrag
  resizeDrag = null
  window.removeEventListener('pointermove', resizeMove)
  window.removeEventListener('pointerup', resizeEnd)
  window.removeEventListener('pointercancel', resizeEnd)
  if (event?.type === 'pointercancel') return
  const width = Number.parseFloat(drag.img.style.width) || drag.startW
  const height = Number.parseFloat(drag.img.style.height) || drag.startH
  const spec = imageSizeSpec(drag.view.state, drag.info, width, height)
  if (spec) drag.view.dispatch({ ...spec, userEvent: 'input.image', scrollIntoView: true })
}

/** Перетаскивание уголка меняет размер картинки (FR-EDIT-10, ресайз). */
export function imageResizeHandler() {
  return EditorView.domEventHandlers({
    pointerdown(event, view) {
      const target = event.target
      if (!(target instanceof HTMLElement) || !target.closest('.cm-image-resize')) return false
      const wrap = target.closest<HTMLElement>('.cm-image')
      const img = wrap?.querySelector<HTMLImageElement>('img.cm-image-picture')
      if (!img || !wrap) return false
      const from = Number(wrap.dataset.imageFrom)
      const to = Number(wrap.dataset.imageTo)
      if (!Number.isFinite(from) || !Number.isFinite(to)) return false
      const info = imageAtRange(view.state, from, to)
      if (!info) return false
      event.preventDefault()
      view.focus()

      const rect = img.getBoundingClientRect()
      const startW = info.width ?? (img.naturalWidth || rect.width || 120)
      const startH = info.height ?? (img.naturalHeight || startW)
      resizeDrag = {
        img,
        info,
        startX: event.clientX,
        startY: event.clientY,
        startW,
        startH,
        aspect: startW / startH || 1,
        view
      }
      window.addEventListener('pointermove', resizeMove)
      window.addEventListener('pointerup', resizeEnd)
      window.addEventListener('pointercancel', resizeEnd)
      return true
    }
  })
}

/** Клик по отрендеренной картинке открывает диалог правки пути (FR-EDIT-10). */
export function imageClickHandler() {
  return EditorView.domEventHandlers({
    click(event, view) {
      if (event.ctrlKey || event.metaKey || event.button !== 0) return false
      const target = event.target
      if (!(target instanceof HTMLElement)) return false
      // Ручка ресайза обрабатывается pointerdown — не открываем диалог пути.
      if (target.closest('.cm-image-resize')) return true
      const wrap = target.closest<HTMLElement>('.cm-image')
      if (!wrap) return false
      const from = Number(wrap.dataset.imageFrom)
      const to = Number(wrap.dataset.imageTo)
      if (!Number.isFinite(from) || !Number.isFinite(to)) return false
      const info = imageAtRange(view.state, from, to)
      if (!info) return false
      event.preventDefault()
      window.dispatchEvent(new CustomEvent<ImageTarget>('marktext:image', { detail: info }))
      return true
    }
  })
}

/** Рабочий режим: то, что подключается в приложении. */
export const liveMarkdown = createLiveMarkdown('full')
