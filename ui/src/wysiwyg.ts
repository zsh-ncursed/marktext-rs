/**
 * Минимальный WYSIWYG-слой: маркеры разметки скрываются, когда курсор не на их строке,
 * а на текущей строке показываются приглушённо. Заголовки получают размер строки.
 */
import { syntaxTree } from '@codemirror/language'
import { type EditorState, type Range } from '@codemirror/state'
import { type DecorationSet, Decoration, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'

const MAX_INLINE_MARK_LENGTH = 4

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

export function buildDecorations(state: EditorState): DecorationSet {
  const cursorLine = state.doc.lineAt(state.selection.main.head).number
  const ranges: Range<Decoration>[] = []

  syntaxTree(state).iterate({
    enter: node => {
      const heading = HEADING_RE.exec(node.name)
      if (heading) {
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
      } else {
        ranges.push(Decoration.replace({ class: className }).range(node.from, node.to))
      }
    }
  })

  ranges.sort((a, b) => a.from - b.from || a.value.startSide - b.value.startSide)
  return Decoration.set(ranges, true)
}

export const liveMarkdown = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet

    constructor(view: EditorView) {
      this.decorations = buildDecorations(view.state)
    }

    update(update: ViewUpdate) {
      if (update.docChanged || update.selectionSet || update.viewportChanged) {
        this.decorations = buildDecorations(update.state)
      }
    }
  },
  { decorations: plugin => plugin.decorations }
)
