/**
 * Минимальный WYSIWYG-слой: маркеры разметки скрываются, когда курсор не на их строке,
 * а на текущей строке показываются приглушённо. Заголовки получают размер строки.
 *
 * Набор декораций строится только для видимой области с запасом в `VIEWPORT_MARGIN_LINES`
 * строк. Полный обход документа на каждый keystroke стоил 14 мс из 24 при бюджете
 * NFR-PERF-3 в 16 мс (docs/BENCH.md, §9.2 п.1): CodeMirror всё равно рисует только
 * видимые строки, поэтому декорации за пределами viewport не нужны.
 */
import { syntaxTree } from '@codemirror/language'
import { type EditorState, type Range } from '@codemirror/state'
import { type DecorationSet, Decoration, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'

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

      if (!node.name.endsWith('Mark')) return
      if (node.to - node.from > MAX_INLINE_MARK_LENGTH) return

      const className = MARK_CLASSES[node.name] ?? 'cm-mark'
      const line = state.doc.lineAt(node.from)
      if (line.number === cursorLine) {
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

/** Рабочий режим: то, что подключается в приложении. */
export const liveMarkdown = createLiveMarkdown('full')
