import { EditorSelection, type ChangeSpec, type EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

/** Виды inline-форматирования из FR-EDIT-3. */
export type InlineKind =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strike'
  | 'highlight'
  | 'code'
  | 'math'
  | 'superscript'
  | 'subscript'

interface Markers {
  open: string
  close: string
  placeholder: string
}

const MARKERS: Record<InlineKind, Markers> = {
  bold: { open: '**', close: '**', placeholder: 'жирный' },
  italic: { open: '*', close: '*', placeholder: 'курсив' },
  underline: { open: '<u>', close: '</u>', placeholder: 'подчёркнутый' },
  strike: { open: '~~', close: '~~', placeholder: 'зачёркнутый' },
  highlight: { open: '==', close: '==', placeholder: 'выделенный' },
  code: { open: '`', close: '`', placeholder: 'код' },
  math: { open: '$', close: '$', placeholder: 'x' },
  superscript: { open: '^', close: '^', placeholder: 'верхний' },
  subscript: { open: '~', close: '~', placeholder: 'нижний' }
}

export interface FormatSpec {
  changes: ChangeSpec[]
  selection: EditorSelection
}

interface SinglePlan {
  from: number
  to: number
  insert: string
  /** Позиции выделения относительно `from` после замены. */
  anchor: number
  head: number
}

/**
 * Строит транзакцию для inline-форматирования. Поддерживает несколько
 * выделений: каждый диапазон обрабатывается независимо, позиции сдвигаются
 * накопленной дельтой предыдущих замен.
 */
export function formatSelection(state: EditorState, kind: InlineKind): FormatSpec {
  const { open, close, placeholder } = MARKERS[kind]
  const plans = state.selection.ranges.map(range => wrapRange(state, range.from, range.to, open, close, placeholder))

  const changes: ChangeSpec[] = []
  const selections = []
  let delta = 0

  for (const plan of plans) {
    // CodeMirror принимает `changes` в координатах исходного документа.
    // Дельта нужна только для позиций выделения в документе после замен.
    const finalFrom = plan.from + delta
    changes.push({ from: plan.from, to: plan.to, insert: plan.insert })
    selections.push(
      plan.anchor === plan.head
        ? EditorSelection.cursor(finalFrom + plan.anchor)
        : EditorSelection.range(finalFrom + plan.anchor, finalFrom + plan.head)
    )
    delta += plan.insert.length - (plan.to - plan.from)
  }

  return {
    changes,
    selection: EditorSelection.create(selections, state.selection.mainIndex)
  }
}

function wrapRange(
  state: EditorState,
  from: number,
  to: number,
  open: string,
  close: string,
  placeholder: string
): SinglePlan {
  const selected = state.doc.sliceString(from, to)

  // Выделение вместе с маркерами: снимаем форматирование.
  if (
    selected.length >= open.length + close.length &&
    selected.startsWith(open) &&
    selected.endsWith(close)
  ) {
    const inner = selected.slice(open.length, selected.length - close.length)
    return { from, to, insert: inner, anchor: 0, head: inner.length }
  }

  // Выделено содержимое внутри уже существующих маркеров: снимаем наружные маркеры.
  if (from !== to && from >= open.length && to + close.length <= state.doc.length) {
    const before = state.doc.sliceString(from - open.length, from)
    const after = state.doc.sliceString(to, to + close.length)
    if (before === open && after === close) {
      const outerFrom = from - open.length
      return { from: outerFrom, to: to + close.length, insert: selected, anchor: 0, head: selected.length }
    }
  }

  if (from === to) {
    // Курсор уже внутри такой пары: не создаём вложенные маркеры. Закрывающий
    // маркер может быть в конце выделенного слова, а не сразу под курсором.
    const line = state.doc.lineAt(from)
    const before = line.text.slice(0, from - line.from)
    const after = line.text.slice(to - line.from)
    if (before.endsWith(open) && after.includes(close)) {
      return { from, to, insert: '', anchor: 0, head: 0 }
    }
    const insert = open + placeholder + close
    return {
      from,
      to,
      insert,
      anchor: open.length,
      head: open.length + placeholder.length
    }
  }

  const insert = open + selected + close
  return {
    from,
    to,
    insert,
    anchor: open.length,
    head: open.length + selected.length
  }
}

/** Вставляет или снимает ссылку/картинку: `[label](url)` / `![alt](url)`. */
export function insertLinkSelection(state: EditorState, image: boolean): FormatSpec {
  const plans = state.selection.ranges.map(range => linkRange(state, range.from, range.to, image))
  const changes: ChangeSpec[] = []
  const selections = []
  let delta = 0

  for (const plan of plans) {
    const finalFrom = plan.from + delta
    changes.push({ from: plan.from, to: plan.to, insert: plan.insert })
    selections.push(
      plan.anchor === plan.head
        ? EditorSelection.cursor(finalFrom + plan.anchor)
        : EditorSelection.range(finalFrom + plan.anchor, finalFrom + plan.head)
    )
    delta += plan.insert.length - (plan.to - plan.from)
  }

  return {
    changes,
    selection: EditorSelection.create(selections, state.selection.mainIndex)
  }
}

function linkRange(state: EditorState, from: number, to: number, image: boolean): SinglePlan {
  const selected = state.doc.sliceString(from, to)
  const prefix = image ? '!' : ''
  const existing = new RegExp(`^${image ? '!' : ''}\\[([^\\]]*)\\]\\(([^)]*)\\)$`).exec(selected)
  if (existing) {
    return { from, to, insert: existing[1], anchor: 0, head: existing[1].length }
  }

  const label = selected || (image ? 'описание' : 'текст')
  const insert = `${prefix}[${label}](url)`
  if (selected) {
    const anchor = prefix.length + label.length + 3
    return { from, to, insert, anchor, head: anchor + 3 }
  }
  return { from, to, insert, anchor: prefix.length + 1, head: prefix.length + 1 + label.length }
}

/** Применяет подготовленную транзакцию к редактору. */
export function applyFormat(view: EditorView, spec: FormatSpec): void {
  // Отдельный userEvent не даёт форматированию слипнуться с соседним вводом
  // в одну undo-группу (FR-EDIT-4).
  view.dispatch({ ...spec, userEvent: 'input.format', scrollIntoView: true })
}
