import { markdown } from '@codemirror/lang-markdown'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'

import { extractOutline } from './outline'

describe('extractOutline', () => {
  it('собирает заголовки в порядке документа', () => {
    const state = EditorState.create({
      doc: '# Один\n\nТекст\n\n## Два\n\n### Три\n',
      extensions: [markdown()]
    })
    expect(extractOutline(state).map(item => [item.level, item.text])).toEqual([
      [1, 'Один'],
      [2, 'Два'],
      [3, 'Три']
    ])
  })

  it('убирает закрывающие решётки и форматирование строки', () => {
    const state = EditorState.create({ doc: '## Заголовок ##\n', extensions: [markdown()] })
    const [item] = extractOutline(state)
    expect(item).toMatchObject({ level: 2, text: 'Заголовок' })
  })

  it('не возвращает ничего для текста без заголовков', () => {
    const state = EditorState.create({ doc: 'просто текст\n' })
    expect(extractOutline(state)).toEqual([])
  })
})
