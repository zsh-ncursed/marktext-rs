import { describe, expect, it } from 'vitest'

import { misspelledRanges, wordAt } from './spell'

describe('misspelledRanges', () => {
  it('находит слова из списка и не трогает остальные', () => {
    const text = 'Привет world и wrold'
    const ranges = misspelledRanges(text, ['wrold'])
    expect(ranges).toHaveLength(1)
    expect(text.slice(ranges[0].from, ranges[0].to)).toBe('wrold')
  })

  it('сравнивает без учёта регистра', () => {
    const ranges = misspelledRanges('Ошибка Oshibka', ['oshibka'])
    expect(ranges).toHaveLength(1)
    expect(ranges[0].from).toBe(7)
  })

  it('находит все повторы', () => {
    const ranges = misspelledRanges('abc abc abc', ['abc'])
    expect(ranges).toHaveLength(3)
  })

  it('пустой список ничего не подчёркивает', () => {
    expect(misspelledRanges('abc', [])).toEqual([])
  })

  it('апостроф и дефис остаются частью слова', () => {
    const text = "don't well-known"
    const ranges = misspelledRanges(text, ["don't", 'well-known'])
    expect(ranges).toHaveLength(2)
    expect(ranges[1].to).toBe(text.length)
  })
})

describe('wordAt', () => {
  it('берёт слово под курсором', () => {
    expect(wordAt('hello world', 7)).toBe('world')
  })

  it('в конце слова срабатывает', () => {
    expect(wordAt('hello world', 5)).toBe('hello')
  })

  it('вне слова отдаёт пустую строку', () => {
    expect(wordAt('hello  ', 7)).toBe('')
  })
})
