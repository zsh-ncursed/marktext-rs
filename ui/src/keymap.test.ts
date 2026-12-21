import { describe, expect, it } from 'vitest'

import {
  buildShortcutMap,
  commandForShortcut,
  eventShortcut,
  normalizeShortcut,
  type KeyEventLike
} from './keymap'

const press = (overrides: Partial<KeyEventLike>): KeyEventLike => ({
  key: '',
  code: '',
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...overrides
})

describe('eventShortcut', () => {
  it('строит сочетание в порядке ядра', () => {
    expect(
      eventShortcut(press({ key: 'S', code: 'KeyS', ctrlKey: true, shiftKey: true }))
    ).toBe('Ctrl+Shift+S')
    expect(eventShortcut(press({ key: 'b', code: 'KeyB', ctrlKey: true }))).toBe('Ctrl+B')
    expect(eventShortcut(press({ key: 'f', code: 'KeyF', altKey: true }))).toBe('Alt+F')
  })

  it('физическая клавиша важнее раскладки', () => {
    // На русской раскладке Ctrl+С даёт `event.key === 'ы'`, но `code === 'KeyS'`.
    expect(eventShortcut(press({ key: 'ы', code: 'KeyS', ctrlKey: true }))).toBe('Ctrl+S')
  })

  it('понимает служебные клавиши и знаки', () => {
    expect(eventShortcut(press({ key: 'F3', code: 'F3' }))).toBe('F3')
    expect(eventShortcut(press({ key: 'Enter', code: 'Enter' }))).toBe('Enter')
    expect(eventShortcut(press({ key: ',', code: 'Comma', ctrlKey: true }))).toBe('Ctrl+Comma')
    expect(eventShortcut(press({ key: '1', code: 'Digit1', ctrlKey: true }))).toBe('Ctrl+1')
    expect(eventShortcut(press({ key: ' ', code: 'Space' }))).toBe('Space')
  })

  it('модификатор без клавиши команды не даёт', () => {
    expect(eventShortcut(press({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }))).toBeNull()
    expect(eventShortcut(press({ key: 'Control', code: 'ControlLeft', ctrlKey: true }))).toBeNull()
  })
})

describe('normalizeShortcut', () => {
  it('приводит запись к виду ядра', () => {
    expect(normalizeShortcut('ctrl+shift+s')).toBe('Ctrl+Shift+S')
    expect(normalizeShortcut('CmdOrCtrl+S')).toBe('Ctrl+S')
    expect(normalizeShortcut('F3')).toBe('F3')
    expect(normalizeShortcut('control+alt+p')).toBe('Ctrl+Alt+P')
    expect(normalizeShortcut('Ctrl+Comma')).toBe('Ctrl+Comma')
  })

  it('отклоняет мусор', () => {
    expect(normalizeShortcut('')).toBeNull()
    expect(normalizeShortcut('Hyper+S')).toBeNull()
  })
})

describe('buildShortcutMap', () => {
  const catalog = [
    { id: 'file.save', shortcut: 'Ctrl+S' },
    { id: 'file.saveAs', shortcut: 'Ctrl+Shift+S' },
    { id: 'edit.find', shortcut: 'Ctrl+F' },
    { id: 'file.open', shortcut: null }
  ]

  it('берёт встроенные сочетания', () => {
    const map = buildShortcutMap(catalog, {})
    expect(commandForShortcut(map, 'Ctrl+S')).toBe('file.save')
    expect(commandForShortcut(map, 'Ctrl+Shift+S')).toBe('file.saveAs')
    expect(commandForShortcut(map, 'Ctrl+P')).toBeNull()
  })

  it('замена из keybindings.json убирает старое сочетание', () => {
    const map = buildShortcutMap(catalog, { 'file.save': 'Ctrl+Shift+S' })
    expect(commandForShortcut(map, 'Ctrl+S')).toBeNull()
    expect(commandForShortcut(map, 'Ctrl+Shift+S')).toBe('file.save')
  })

  it('замена выигрывает у встроенного сочетания другой команды', () => {
    const map = buildShortcutMap(catalog, { 'file.save': 'Ctrl+F' })
    expect(commandForShortcut(map, 'Ctrl+F')).toBe('file.save')
  })

  it('неизвестные и неверные сочетания пропускаются', () => {
    const map = buildShortcutMap(catalog, { 'file.save': 'Hyper+K' })
    expect(commandForShortcut(map, 'Ctrl+S')).toBe('file.save')
  })
})
