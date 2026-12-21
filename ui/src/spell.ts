/**
 * Проверка орфографии в редакторе (§4.12): слова, которых нет в словаре,
 * подчёркиваются волнистой линией.
 *
 * Решение о слове принимает ядро (`spell.check`), здесь только поиск диапазонов
 * в тексте документа и слой декораций CodeMirror. Диапазоны пересчитываются
 * целиком по новому списку слов: при 800 мс задержки это дешевле, чем
 * сопоставление поправок.
 */

import { StateEffect, StateField, type Extension } from '@codemirror/state'
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view'

/** Новый список неизвестных слов (нижний регистр) для подсветки. */
export const setMisspelled = StateEffect.define<string[]>()

export interface Range {
  from: number
  to: number
}

/** Слово из текста: буквы, апостроф и дефис внутри. */
const WORD = /[\p{L}][\p{L}'’-]*/gu

/** Диапазоны слов из списка в порядке текста: точное совпадение в нижнем регистре. */
export function misspelledRanges(text: string, words: string[]): Range[] {
  if (words.length === 0) return []
  const wanted = new Set(words.map(word => word.toLowerCase()))
  const ranges: Range[] = []
  WORD.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = WORD.exec(text)) !== null) {
    const word = match[0].toLowerCase()
    if (!wanted.has(word)) continue
    ranges.push({ from: match.index, to: match.index + match[0].length })
  }
  return ranges
}

/** Слово под курсором (или выделение): для пункта «В словарь». */
export function wordAt(text: string, position: number): string {
  if (position < 0 || position > text.length) return ''
  WORD.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = WORD.exec(text)) !== null) {
    const from = match.index
    const to = from + match[0].length
    if (position >= from && position <= to) return match[0]
    if (from > position) break
  }
  return ''
}

const misspelled = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    // Поправки сдвигают старые диапазоны: до нового ответа ядра подсветка жива.
    let next = decorations.map(transaction.changes)
    for (const effect of transaction.effects) {
      if (!effect.is(setMisspelled)) continue
      const ranges = misspelledRanges(transaction.state.doc.toString(), effect.value)
      next = Decoration.set(
        ranges.map(range => Decoration.mark({ class: 'cm-spell-error' }).range(range.from, range.to)),
        true
      )
    }
    return next
  }
})

/** Слой подсветки ошибок: подключается к каждому состоянию вкладки. */
export function spellHighlighter(): Extension {
  return [misspelled, EditorView.decorations.from(misspelled)]
}
