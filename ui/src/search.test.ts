import { describe, expect, it } from 'vitest'

import { expandReplacement, findMatches, nextMatchIndex, type SearchQuery } from './search'

function query(text: string, overrides: Partial<SearchQuery> = {}): SearchQuery {
  return { text, caseSensitive: false, regexp: false, wholeWord: false, ...overrides }
}

const ranges = (doc: string, options: SearchQuery): string[] =>
  findMatches(doc, options).map(match => doc.slice(match.from, match.to))

describe('findMatches', () => {
  it('находит все вхождения без учёта регистра', () => {
    expect(ranges('Кот и кот, КОТ', query('кот'))).toEqual(['Кот', 'кот', 'КОТ'])
  })

  it('учитывает регистр по запросу', () => {
    expect(ranges('Кот и кот', query('кот', { caseSensitive: true }))).toEqual(['кот'])
  })

  it('ищет литерально, не трактуя спецсимволы как выражение', () => {
    expect(ranges('a.b axb', query('a.b'))).toEqual(['a.b'])
  })

  it('ищет по регулярному выражению', () => {
    expect(ranges('2024-12-12 и 1999-01-01', query('\\d{4}-\\d{2}-\\d{2}', { regexp: true }))).toEqual([
      '2024-12-12',
      '1999-01-01'
    ])
  })

  it('возвращает пусто для некорректного выражения', () => {
    expect(findMatches('текст', query('([', { regexp: true }))).toEqual([])
  })

  it('фильтрует совпадения по границе слова', () => {
    expect(ranges('кот котлета кот', query('кот', { wholeWord: true }))).toEqual(['кот', 'кот'])
    expect(ranges('_кот кот2 кот', query('кот', { wholeWord: true }))).toEqual(['кот'])
  })

  it('не зацикливается на пустых совпадениях', () => {
    expect(ranges('abc', query('z*', { regexp: true }))).toEqual([])
    expect(ranges('a1b2', query('\\d?', { regexp: true }))).toEqual(['1', '2'])
  })

  it('возвращает пусто для пустого запроса', () => {
    expect(findMatches('текст', query(''))).toEqual([])
  })

  it('сохраняет группы выражения для замены', () => {
    const [match] = findMatches('Имя: Иван', query('(.+): (.+)', { regexp: true }))
    expect(match.groups).toEqual(['Имя: Иван', 'Имя', 'Иван'])
  })
})

describe('nextMatchIndex', () => {
  const matches = [
    { from: 0, to: 3, groups: [] },
    { from: 10, to: 13, groups: [] },
    { from: 20, to: 23, groups: [] }
  ]

  it('идёт вперёд от курсора', () => {
    expect(nextMatchIndex(matches, 5, 1)).toBe(1)
    expect(nextMatchIndex(matches, 10, 1)).toBe(1)
  })

  it('зацикливается в конце', () => {
    expect(nextMatchIndex(matches, 21, 1)).toBe(0)
  })

  it('идёт назад от курсора', () => {
    expect(nextMatchIndex(matches, 15, -1)).toBe(1)
    expect(nextMatchIndex(matches, 11, -1)).toBe(0)
  })

  it('зацикливается в начале', () => {
    expect(nextMatchIndex(matches, 0, -1)).toBe(2)
  })

  it('возвращает -1 без совпадений', () => {
    expect(nextMatchIndex([], 0, 1)).toBe(-1)
  })
})

describe('expandReplacement', () => {
  const match = { from: 0, to: 9, groups: ['Имя: Иван', 'Имя', 'Иван'] }

  it('оставляет обычный текст как есть', () => {
    expect(expandReplacement('Новое', match)).toBe('Новое')
  })

  it('подставляет группы', () => {
    expect(expandReplacement('$2 — $1', match)).toBe('Иван — Имя')
  })

  it('подставляет совпадение целиком', () => {
    expect(expandReplacement('[$&]', match)).toBe('[Имя: Иван]')
    expect(expandReplacement('[$0]', match)).toBe('[Имя: Иван]')
  })

  it('не трогает неизвестные группы и знак доллара', () => {
    expect(expandReplacement('$9', match)).toBe('')
    expect(expandReplacement('$$', match)).toBe('$')
  })
})
