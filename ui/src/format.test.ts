import { EditorSelection, EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'

import { formatSelection, insertLinkSelection, type FormatSpec } from './format'

function makeState(doc: string, from: number, to = from): EditorState {
  return EditorState.create({ doc, selection: { anchor: from, head: to } })
}

function result(state: EditorState, spec: FormatSpec): { doc: string; selection: string } {
  const next = state.update(spec).state
  const range = next.selection.main
  return {
    doc: next.doc.toString(),
    selection: next.doc.sliceString(range.from, range.to)
  }
}

describe('inline formatting', () => {
  it('wraps a selection and keeps it selected', () => {
    const state = makeState('слово', 0, 5)
    const applied = result(state, formatSelection(state, 'bold'))
    expect(applied.doc).toBe('**слово**')
    expect(applied.selection).toBe('слово')
  })

  it('unwraps a selection that already contains markers', () => {
    const state = makeState('**слово**', 0, 9)
    const applied = result(state, formatSelection(state, 'bold'))
    expect(applied.doc).toBe('слово')
    expect(applied.selection).toBe('слово')
  })

  it('unwraps markers outside the selection', () => {
    const state = makeState('**слово**', 2, 7)
    const applied = result(state, formatSelection(state, 'bold'))
    expect(applied.doc).toBe('слово')
    expect(applied.selection).toBe('слово')
  })

  it('inserts a placeholder at the cursor and selects it', () => {
    const state = makeState('', 0)
    const applied = result(state, formatSelection(state, 'italic'))
    expect(applied.doc).toBe('*курсив*')
    expect(applied.selection).toBe('курсив')
  })

  it('does not nest markers when the cursor is already inside them', () => {
    const state = makeState('**слово**', 2)
    const applied = result(state, formatSelection(state, 'bold'))
    expect(applied.doc).toBe('**слово**')
  })

  it('supports several selection ranges', () => {
    const state = EditorState.create({
      doc: 'один два три',
      extensions: EditorState.allowMultipleSelections.of(true),
      selection: EditorSelection.create([
        EditorSelection.range(0, 4),
        EditorSelection.range(5, 8)
      ])
    })
    const spec = formatSelection(state, 'highlight')
    const next = state.update(spec).state
    expect(next.doc.toString()).toBe('==один== ==два== три')
    expect(next.selection.ranges.map(range => next.doc.sliceString(range.from, range.to))).toEqual([
      'один',
      'два'
    ])
  })

  it('formats with Mark Text extension markers', () => {
    const cases = [
      ['underline', '<u>', '</u>'],
      ['strike', '~~', '~~'],
      ['highlight', '==', '=='],
      ['math', '$', '$'],
      ['superscript', '^', '^'],
      ['subscript', '~', '~']
    ] as const
    for (const [kind, open, close] of cases) {
      const state = makeState('x', 0, 1)
      expect(result(state, formatSelection(state, kind)).doc).toBe(`${open}x${close}`)
    }
  })
})

describe('links and images', () => {
  it('inserts a link and selects the placeholder label', () => {
    const state = makeState('', 0)
    const applied = result(state, insertLinkSelection(state, false))
    expect(applied.doc).toBe('[текст](url)')
    expect(applied.selection).toBe('текст')
  })

  it('selects the url when a label was selected', () => {
    const state = makeState('сайт', 0, 4)
    const applied = result(state, insertLinkSelection(state, false))
    expect(applied.doc).toBe('[сайт](url)')
    expect(applied.selection).toBe('url')
  })

  it('inserts and unwraps images', () => {
    const state = makeState('', 0)
    expect(result(state, insertLinkSelection(state, true)).doc).toBe('![описание](url)')

    const existing = makeState('![схема](pic.png)', 0, 17)
    expect(result(existing, insertLinkSelection(existing, true)).doc).toBe('схема')
  })
})
