import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'

export interface OutlineItem {
  level: number
  text: string
  from: number
  to: number
}

const HEADING_RE = /^(?:ATX|Setext)Heading([1-6])$/

/** Заголовки документа для outline-панели (FR-EDIT-9). */
export function extractOutline(state: EditorState): OutlineItem[] {
  const items: OutlineItem[] = []
  syntaxTree(state).iterate({
    enter(node) {
      const match = HEADING_RE.exec(node.name)
      if (!match) return
      const line = state.doc.lineAt(node.from)
      const text = line.text
        .replace(/^#{1,6}\s+/, '')
        .replace(/\s+#+\s*$/, '')
        .trim()
      items.push({ level: Number(match[1]), text, from: node.from, to: node.to })
    }
  })
  return items
}
