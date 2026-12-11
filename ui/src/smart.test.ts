import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'

import type { FormatSpec } from './format'
import { autoPair, smartBackspace, smartEnter } from './smart'

function state(doc: string, cursor: number): EditorState {
  return EditorState.create({ doc, selection: { anchor: cursor } })
}

function apply(editor: EditorState, spec: FormatSpec | null): { doc: string; cursor: number } {
  expect(spec).not.toBeNull()
  const next = editor.update(spec as FormatSpec).state
  return { doc: next.doc.toString(), cursor: next.selection.main.head }
}

describe('auto-pairing', () => {
  it('closes brackets and puts the cursor inside', () => {
    const editor = state('', 0)
    expect(apply(editor, autoPair(editor, 0, 0, '('))).toEqual({ doc: '()', cursor: 1 })
  })

  it('wraps a selection', () => {
    const editor = state('слово', 5)
    const result = apply(editor, autoPair(editor, 0, 5, '*'))
    expect(result.doc).toBe('*слово*')
    const next = editor.update(autoPair(editor, 0, 5, '*') as FormatSpec).state
    expect(next.doc.sliceString(next.selection.main.from, next.selection.main.to)).toBe('слово')
  })

  it('skips over an existing closing character', () => {
    const editor = state('()', 1)
    expect(apply(editor, autoPair(editor, 1, 1, ')'))).toEqual({ doc: '()', cursor: 2 })
  })
})

describe('smart enter', () => {
  it('continues a bullet list', () => {
    const editor = state('- пункт', 7)
    expect(apply(editor, smartEnter(editor))).toEqual({ doc: '- пункт\n- ', cursor: 10 })
  })

  it('increments an ordered list', () => {
    const editor = state('1. раз', 6)
    expect(apply(editor, smartEnter(editor))).toEqual({ doc: '1. раз\n2. ', cursor: 10 })
  })

  it('continues a task list', () => {
    const editor = state('- [ ] задача', 12)
    expect(apply(editor, smartEnter(editor))).toEqual({ doc: '- [ ] задача\n- [ ] ', cursor: 19 })
  })

  it('exits an empty list item', () => {
    expect(apply(state('- ', 2), smartEnter(state('- ', 2)))).toEqual({ doc: '', cursor: 0 })
  })

  it('continues and exits a blockquote', () => {
    const quoted = state('> цитата', 8)
    expect(apply(quoted, smartEnter(quoted))).toEqual({ doc: '> цитата\n> ', cursor: 11 })
    const empty = state('> ', 2)
    expect(apply(empty, smartEnter(empty))).toEqual({ doc: '', cursor: 0 })
  })

  it('does not intervene in the middle of a line', () => {
    expect(smartEnter(state('- пункт', 3))).toBeNull()
  })
})

describe('smart backspace', () => {
  it('removes a list marker instead of one character', () => {
    expect(apply(state('- пункт', 2), smartBackspace(state('- пункт', 2)))).toEqual({
      doc: 'пункт',
      cursor: 0
    })
  })

  it('removes a blockquote marker', () => {
    expect(apply(state('> текст', 2), smartBackspace(state('> текст', 2)))).toEqual({
      doc: 'текст',
      cursor: 0
    })
  })

  it('removes an empty pair', () => {
    expect(apply(state('()', 1), smartBackspace(state('()', 1)))).toEqual({ doc: '', cursor: 0 })
  })

  it('leaves ordinary text to CodeMirror', () => {
    expect(smartBackspace(state('abc', 1))).toBeNull()
  })
})
