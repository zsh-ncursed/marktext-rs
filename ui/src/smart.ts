import { EditorSelection, type EditorState } from '@codemirror/state'
import { EditorView, keymap, type KeyBinding } from '@codemirror/view'

import type { FormatSpec } from './format'
import { moveLinesSpec } from './blocks'

/** Пары, которые редактор закрывает автоматически. */
const PAIRS: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
  '"': '"',
  "'": "'",
  '`': '`',
  '*': '*',
  _: '_',
  '~': '~',
  '^': '^',
  '=': '=',
  $: '$'
}

const CLOSERS = new Set(Object.values(PAIRS))

const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?(.*)$/
const LIST_PREFIX_RE = /^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?$/
const QUOTE_RE = /^(\s*>\s?)(.*)$/
const QUOTE_PREFIX_RE = /^(\s*>\s?)$/

function singleSpec(
  state: EditorState,
  from: number,
  to: number,
  insert: string,
  anchor: number,
  head = anchor
): FormatSpec {
  const selection =
    anchor === head
      ? EditorSelection.cursor(from + anchor)
      : EditorSelection.range(from + anchor, from + head)
  return {
    changes: [{ from, to, insert }],
    selection: EditorSelection.create([selection], state.selection.mainIndex)
  }
}

/** Автозакрытие скобок, кавычек и Markdown-маркеров (FR-EDIT-5). */
export function autoPair(state: EditorState, from: number, to: number, text: string): FormatSpec | null {
  if (text.length !== 1) return null

  if (from !== to) {
    const close = PAIRS[text]
    if (!close) return null
    const selected = state.doc.sliceString(from, to)
    return singleSpec(state, from, to, text + selected + close, text.length, text.length + selected.length)
  }

  if (CLOSERS.has(text) && from < state.doc.length && state.doc.sliceString(from, from + 1) === text) {
    // Печатать закрывающий символ поверх уже автоматически поставленного —
    // просто переводим курсор за него.
    return singleSpec(state, from, from, '', 1)
  }
  const close = PAIRS[text]
  if (!close) return null
  return singleSpec(state, from, to, text + close, 1)
}

/** Smart Enter: продолжить или завершить список, задачу и цитату (FR-EDIT-6). */
export function smartEnter(state: EditorState): FormatSpec | null {
  const range = state.selection.main
  if (!range.empty) return null

  const line = state.doc.lineAt(range.head)
  const offset = range.head - line.from
  if (line.text.slice(offset).trim()) return null

  const list = LIST_RE.exec(line.text)
  if (list) {
    const indent = list[1]
    const body = (list[4] ?? '').trim()
    if (!body) {
      return singleSpec(state, line.from, line.to, indent, indent.length)
    }

    const marker = list[2]
    let next: string
    if (/^\d+/.test(marker)) {
      next = `${Number.parseInt(marker, 10) + 1}${marker.slice(-1)}`
    } else {
      next = marker
    }
    const task = list[3] ? '[ ] ' : ''
    const insert = `\n${indent}${next} ${task}`
    return singleSpec(state, range.head, range.head, insert, insert.length)
  }

  const quote = QUOTE_RE.exec(line.text)
  if (quote) {
    const body = (quote[2] ?? '').trim()
    if (!body) {
      return singleSpec(state, line.from, line.to, '', 0)
    }
    const insert = `\n${quote[1]}`
    return singleSpec(state, range.head, range.head, insert, insert.length)
  }

  return null
}

/** Smart Backspace: снять маркер списка/цитаты или удалить пару целиком. */
export function smartBackspace(state: EditorState): FormatSpec | null {
  const range = state.selection.main
  if (!range.empty || range.head === 0) return null

  const line = state.doc.lineAt(range.head)
  const prefix = line.text.slice(0, range.head - line.from)
  const list = LIST_PREFIX_RE.exec(prefix)
  if (list) {
    const from = line.from + list[1].length
    return singleSpec(state, from, range.head, '', 0)
  }
  if (QUOTE_PREFIX_RE.test(prefix)) {
    const indent = /^\s*/.exec(prefix)?.[0].length ?? 0
    return singleSpec(state, line.from + indent, range.head, '', 0)
  }

  const before = state.doc.sliceString(range.head - 1, range.head)
  const after = state.doc.sliceString(range.head, range.head + 1)
  if (after && PAIRS[before] === after) {
    return singleSpec(state, range.head - 1, range.head + 1, '', 0)
  }
  return null
}

function runSpec(view: EditorView, spec: FormatSpec | null, userEvent: string): boolean {
  if (!spec) return false
  view.dispatch({ ...spec, userEvent, scrollIntoView: true })
  return true
}

const keys: KeyBinding[] = [
  {
    key: 'Enter',
    // Во время IME-композиции Enter подтверждает кандидата и не должен
    // срабатывать как Smart Enter/перенос строки (FR-EDIT-13).
    run: view => (view.composing ? true : runSpec(view, smartEnter(view.state), 'input'))
  },
  {
    key: 'Backspace',
    run: view =>
      view.composing ? true : runSpec(view, smartBackspace(view.state), 'delete.backward')
  },
  {
    key: 'Alt-ArrowUp',
    run: view => (view.composing ? true : runSpec(view, moveLinesSpec(view.state, -1), 'move.line'))
  },
  {
    key: 'Alt-ArrowDown',
    run: view => (view.composing ? true : runSpec(view, moveLinesSpec(view.state, 1), 'move.line'))
  }
]

/** Расширение подключается до `defaultKeymap`, чтобы перехватывать Enter/Backspace. */
export function smartTyping() {
  return [
    keymap.of(keys),
    EditorView.inputHandler.of((view, from, to, text) => {
      if (view.composing) return false
      return runSpec(view, autoPair(view.state, from, to, text), 'input')
    })
  ]
}
