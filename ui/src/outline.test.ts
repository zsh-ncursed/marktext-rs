import { markdown } from '@codemirror/lang-markdown'
import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'

import { extractOutline } from './outline'

/** Парсер работает с бюджетом времени: в тесте дожидаемся полного дерева. */
function parsed(doc: string): EditorState {
  const state = EditorState.create({ doc, extensions: [markdown()] })
  ensureSyntaxTree(state, state.doc.length, 1000)
  return state
}

describe('extractOutline', () => {
  it('собирает заголовки в порядке документа', () => {
    const state = parsed('# Один\n\nТекст\n\n## Два\n\n### Три\n')
    expect(extractOutline(state).map(item => [item.level, item.text])).toEqual([
      [1, 'Один'],
      [2, 'Два'],
      [3, 'Три']
    ])
  })

  it('убирает закрывающие решётки и форматирование строки', () => {
    const state = parsed('## Заголовок ##\n')
    const [item] = extractOutline(state)
    expect(item).toMatchObject({ level: 2, text: 'Заголовок' })
  })

  it('не возвращает ничего для текста без заголовков', () => {
    const state = EditorState.create({ doc: 'просто текст\n' })
    expect(extractOutline(state)).toEqual([])
  })
})
