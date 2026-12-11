import { EditorSelection, EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'

import { blockInsertSpec, moveLinesSpec, QUICK_INSERT_TEMPLATES } from './blocks'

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

describe('moveLinesSpec', () => {
  function move(doc: string, direction: -1 | 1, from: number, to = from) {
    const state = EditorState.create({
      doc,
      selection: EditorSelection.create([EditorSelection.range(from, to)])
    })
    const spec = moveLinesSpec(state, direction)
    expect(spec).not.toBeNull()
    const next = state.update(spec as NonNullable<ReturnType<typeof moveLinesSpec>>).state
    return { doc: next.doc.toString(), cursor: next.selection.main.head }
  }

  it('передвигает строку вверх', () => {
    expect(move('один\nдва\nтри', -1, 5)).toEqual({ doc: 'два\nодин\nтри', cursor: 0 })
  })

  it('передвигает строку вниз', () => {
    expect(move('один\nдва\nтри', 1, 0)).toEqual({ doc: 'два\nодин\nтри', cursor: 4 })
  })

  it('передвигает выделенный блок строк', () => {
    const result = move('один\ndва\nтри\nчетыре', -1, 5, 10)
    expect(result.doc).toBe('dва\nтри\nодин\nчетыре')
  })

  it('не двигает первую и последнюю строки', () => {
    expect(moveLinesSpec(EditorState.create({ doc: 'один\nдва' }), -1)).toBeNull()
    const last = EditorState.create({
      doc: 'один\nдва',
      selection: EditorSelection.create([EditorSelection.cursor(5)])
    })
    expect(moveLinesSpec(last, 1)).toBeNull()
  })
})
