import { history, historyKeymap } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { defaultKeymap } from '@codemirror/commands'
import { EditorView, drawSelection, keymap } from '@codemirror/view'

import { liveMarkdown } from './wysiwyg'

export interface EditorOptions {
  parent: HTMLElement
  doc: string
}

export function createEditor({ parent, doc }: EditorOptions): EditorView {
  return new EditorView({
    parent,
    doc,
    extensions: [
      markdown(),
      history(),
      drawSelection(),
      EditorView.lineWrapping,
      keymap.of([...defaultKeymap, ...historyKeymap]),
      liveMarkdown
    ]
  })
}
