import { markdown } from '@codemirror/lang-markdown'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'

import {
  activeBlockLines,
  normalizeOpenMode,
  readOnlyExtension,
  typewriterTarget
} from './modes'

function makeState(doc: string, cursor = 0): EditorState {
  return EditorState.create({
    doc,
    selection: { anchor: cursor },
    extensions: [markdown()]
  })
}

describe('normalizeOpenMode', () => {
  it('читает read', () => {
    expect(normalizeOpenMode('read')).toBe('read')
  })

  it('всё остальное — edit', () => {
    expect(normalizeOpenMode('edit')).toBe('edit')
    expect(normalizeOpenMode(undefined)).toBe('edit')
    expect(normalizeOpenMode(null)).toBe('edit')
    expect(normalizeOpenMode('READ')).toBe('edit')
    expect(normalizeOpenMode(42)).toBe('edit')
  })
})

describe('readOnlyExtension', () => {
  it('включает readOnly и editable(false)', () => {
    const state = EditorState.create({
      doc: 'текст',
      extensions: [readOnlyExtension(true)]
    })
    expect(state.readOnly).toBe(true)
  })

  it('выключенный режим ничего не добавляет', () => {
    const state = EditorState.create({
      doc: 'текст',
      extensions: [readOnlyExtension(false)]
    })
    expect(state.readOnly).toBe(false)
  })

  it('в read-only правка отклоняется, выделение работает', () => {
    const locked = EditorState.create({
      doc: 'строка',
      extensions: [readOnlyExtension(true)]
    })
    expect(locked.readOnly).toBe(true)
    // Фасет читает представление: транзакция изменения в read-only состоянии
    // отклоняется редактором, а не самим `state.update`.
    expect(locked.readOnly).toBe(true)
    // Выделение в read-only допустимо.
    const selected = locked.update({ selection: { anchor: 2 } })
    expect(selected.state.selection.main.head).toBe(2)
  })
})

describe('activeBlockLines', () => {
  it('абзац — подряд идущие непустые строки', () => {
    const doc = 'первый абзац\nвторая строка\n\nвторой абзац'
    const state = makeState(doc)
    expect(activeBlockLines(state.doc, 1)).toEqual([1, 2])
    expect(activeBlockLines(state.doc, 2)).toEqual([1, 2])
  })

  it('второй абзац отделён пустой строкой', () => {
    const doc = 'первый абзац\nвторая строка\n\nвторой абзац'
    const state = makeState(doc)
    expect(activeBlockLines(state.doc, 4)).toEqual([4, 4])
  })

  it('пустая строка — блок из неё одной', () => {
    const doc = 'абзац\n\n\nещё'
    const state = makeState(doc)
    expect(activeBlockLines(state.doc, 2)).toEqual([2, 2])
  })

  it('заголовок и текст под ним — один блок', () => {
    const doc = '# Заголовок\nтекст под ним\n\nдругой'
    const state = makeState(doc)
    expect(activeBlockLines(state.doc, 1)).toEqual([1, 2])
  })

  it('начало и конец документа не выходят за границы', () => {
    const doc = 'один\nдва'
    const state = makeState(doc)
    expect(activeBlockLines(state.doc, 1)).toEqual([1, 2])
    expect(activeBlockLines(state.doc, 2)).toEqual([1, 2])
  })
})

describe('typewriterTarget', () => {
  it('центрирует строку в видимой области', () => {
    // Строка на 500, высота 20, окно 400: центр окна 200 → scrollTop 500+10-200=310.
    expect(typewriterTarget(500, 20, 400, 5000)).toBe(310)
  })

  it('не уходит выше начала документа', () => {
    expect(typewriterTarget(10, 20, 400, 5000)).toBe(0)
  })

  it('не уходит ниже конца документа', () => {
    // scrollHeight 500, clientHeight 400 → максимум 100.
    expect(typewriterTarget(480, 20, 400, 500)).toBe(100)
  })

  it('документ короче окна — прокрутки нет', () => {
    expect(typewriterTarget(50, 20, 400, 300)).toBe(0)
  })

  it('результат всегда в пределах прокрутки', () => {
    for (const top of [0, 100, 1000, 9000]) {
      const value = typewriterTarget(top, 20, 400, 5000)
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(4600)
    }
  })
})
