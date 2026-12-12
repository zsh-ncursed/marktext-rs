/** Поиск и замена по документу (FR-SEARCH-1). */

import { StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view'

export interface SearchQuery {
  text: string
  caseSensitive: boolean
  regexp: boolean
  wholeWord: boolean
}

export interface MatchRange {
  from: number
  to: number
  /** Группы выражения: `groups[0]` — совпадение целиком (для `$&` и `$1`). */
  groups: (string | undefined)[]
}

const WORD_CHAR = /[\p{L}\p{N}_]/u

/** Экранирует текст, чтобы искать его буквально. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Выражение для запроса; `null` — если пользователь написал некорректное. */
function buildRegExp(query: SearchQuery): RegExp | null {
  const flags = query.caseSensitive ? 'g' : 'gi'
  try {
    return new RegExp(query.regexp ? query.text : escapeRegExp(query.text), flags)
  } catch {
    return null
  }
}

function isWholeWord(doc: string, from: number, to: number): boolean {
  const before = from > 0 ? doc.slice(from - 1, from) : ''
  const after = to < doc.length ? doc.slice(to, to + 1) : ''
  return !WORD_CHAR.test(before) && !WORD_CHAR.test(after)
}

/** Все совпадения запроса в документе, по возрастанию позиции. */
export function findMatches(doc: string, query: SearchQuery): MatchRange[] {
  if (!query.text) return []
  const regexp = buildRegExp(query)
  // Некорректное выражение — не ошибка приложения: просто нет совпадений.
  if (!regexp) return []

  const matches: MatchRange[] = []
  let match = regexp.exec(doc)
  while (match !== null) {
    const from = match.index
    const to = from + match[0].length
    if (to === from) {
      // Пустое совпадение (`a*`) не подсвечиваем и не зацикливаемся на нём.
      regexp.lastIndex += 1
    } else if (!query.wholeWord || isWholeWord(doc, from, to)) {
      matches.push({ from, to, groups: match.slice() })
    }
    match = regexp.exec(doc)
  }
  return matches
}

/**
 * Индекс следующего совпадения от курсора: вперёд — первое, что начинается
 * не раньше курсора, назад — последнее, что закончилось до него.
 * Поиск зациклен, `-1` — совпадений нет.
 */
export function nextMatchIndex(
  matches: MatchRange[],
  cursor: number,
  direction: 1 | -1
): number {
  if (matches.length === 0) return -1
  if (direction === 1) {
    const ahead = matches.findIndex(match => match.from >= cursor)
    return ahead >= 0 ? ahead : 0
  }
  for (let index = matches.length - 1; index >= 0; index -= 1) {
    if (matches[index].to <= cursor) return index
  }
  return matches.length - 1
}

/** Подставляет `$&`/`$0`…`$9` из совпадения; остальной текст — буквально. */
export function expandReplacement(replacement: string, match: MatchRange): string {
  return replacement.replace(/\$(\$|&|\d)/g, (_whole, token: string) => {
    if (token === '$') return '$'
    if (token === '&') return match.groups[0] ?? ''
    return match.groups[Number(token)] ?? ''
  })
}

/** Запрос, по которому сейчас подсвечиваются совпадения. */
export const setSearchQuery = StateEffect.define<SearchQuery | null>()

const queryField = StateField.define<SearchQuery | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setSearchQuery)) return effect.value
    }
    return value
  }
})

const matchMark = Decoration.mark({ class: 'cm-search-match' })

const matchField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(_value, transaction) {
    const query = transaction.state.field(queryField)
    if (!query || !query.text) return Decoration.none
    const ranges = findMatches(transaction.state.doc.toString(), query).map(match =>
      matchMark.range(match.from, match.to)
    )
    return Decoration.set(ranges, true)
  },
  provide: field => EditorView.decorations.from(field)
})

/** Расширение редактора: подсветка совпадений текущего запроса. */
export const searchHighlighting = [queryField, matchField]
