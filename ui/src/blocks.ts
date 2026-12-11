import { EditorSelection, type EditorState } from '@codemirror/state'

export interface BlockTemplate {
  id: string
  label: string
  template: string
  /** Смещение курсора внутри шаблона после вставки. */
  caret: number
}

/** Шаблоны быстрого вызова меню блока (FR-EDIT-9). */
export const QUICK_INSERT_TEMPLATES: readonly BlockTemplate[] = [
  { id: 'h1', label: 'Заголовок 1', template: '# Заголовок', caret: 2 },
  { id: 'h2', label: 'Заголовок 2', template: '## Заголовок', caret: 3 },
  { id: 'h3', label: 'Заголовок 3', template: '### Заголовок', caret: 4 },
  { id: 'quote', label: 'Цитата', template: '> цитата', caret: 2 },
  { id: 'ul', label: 'Маркированный список', template: '- пункт', caret: 2 },
  { id: 'ol', label: 'Нумерованный список', template: '1. пункт', caret: 3 },
  { id: 'task', label: 'Список задач', template: '- [ ] задача', caret: 6 },
  { id: 'code', label: 'Код-блок', template: '```\n\n```', caret: 4 },
  { id: 'math', label: 'Формула', template: '$$\n\n$$', caret: 3 },
  { id: 'table', label: 'Таблица', template: '| a | b |\n| - | - |\n| 1 | 2 |', caret: 2 },
  { id: 'divider', label: 'Разделитель', template: '---', caret: 3 }
]

/** Вставляет шаблон новой строкой после текущей и ставит курсор внутрь. */
export function blockInsertSpec(
  state: EditorState,
  template: string,
  caret: number
): {
  changes: { from: number; to: number; insert: string }[]
  selection: EditorSelection
} {
  const line = state.doc.lineAt(state.selection.main.head)
  const separator = line.text.length === 0 || state.doc.length === 0 ? '' : '\n'
  const insert = `${separator}${template}`
  const from = line.to
  return {
    changes: [{ from, to: from, insert }],
    selection: EditorSelection.create([EditorSelection.cursor(from + separator.length + caret)])
  }
}
