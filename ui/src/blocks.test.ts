import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'

import { blockInsertSpec, QUICK_INSERT_TEMPLATES } from './blocks'

function apply(
  doc: string,
  template: string,
  caret: number,
  cursor = doc.length
): { doc: string; cursor: number } {
  const state = EditorState.create({ doc, selection: { anchor: cursor } })
  const next = state.update(blockInsertSpec(state, template, caret)).state
  return { doc: next.doc.toString(), cursor: next.selection.main.head }
}

describe('Quick Insert', () => {
  it('inserts a block on a new line after the current one', () => {
    const result = apply('текст', '## Заголовок', 3)
    expect(result.doc).toBe('текст\n## Заголовок')
    expect(result.cursor).toBe('текст\n## '.length)
  })

  it('does not add an extra blank line on an empty document', () => {
    const result = apply('', '- пункт', 2)
    expect(result.doc).toBe('- пункт')
    expect(result.cursor).toBe(2)
  })

  it('replaces an empty current line', () => {
    const result = apply('один\n\nдва', '> цитата', 2, 5)
    expect(result.doc).toBe('один\n> цитата\nдва')
  })

  it('has templates for every requested block type', () => {
    const ids = QUICK_INSERT_TEMPLATES.map(template => template.id)
    expect(ids).toEqual(
      expect.arrayContaining(['h1', 'quote', 'ul', 'ol', 'task', 'code', 'math', 'table', 'divider'])
    )
  })
})
