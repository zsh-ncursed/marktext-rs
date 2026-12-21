// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'

import { coerce, displayValue, importSummary, optionLabel, type SettingsField } from './settings'

const field = (kind: string, options?: unknown): SettingsField => ({
  key: 'zoom',
  group: 'general',
  kind,
  default: 100,
  options
})

describe('coerce', () => {
  it('принимает целое в диапазоне', () => {
    expect(coerce(field('int', { min: 50, max: 200 }), '120')).toBe(120)
  })

  it('отклоняет целое вне диапазона и нечисло', () => {
    expect(coerce(field('int', { min: 50, max: 200 }), '10')).toBeUndefined()
    expect(coerce(field('int', { min: 50, max: 200 }), 'много')).toBeUndefined()
    expect(coerce(field('int'), '1.5')).toBeUndefined()
  })

  it('принимает дробное с запятой', () => {
    expect(coerce(field('float', { min: 1, max: 3 }), '1,6')).toBe(1.6)
    expect(coerce(field('float', { min: 1, max: 3 }), '4')).toBeUndefined()
  })

  it('превращает список в массив без пустых строк', () => {
    expect(coerce(field('list'), '*.log\n\n  dist  \n')).toEqual(['*.log', 'dist'])
    expect(coerce(field('list'), '   ')).toEqual([])
  })

  it('текст отдаёт как есть', () => {
    expect(coerce(field('text'), ' 800px ')).toBe(' 800px ')
    expect(coerce(field('css'), 'p { color: red }')).toBe('p { color: red }')
  })
})

describe('displayValue', () => {
  it('показывает список построчно', () => {
    expect(displayValue(field('list'), ['*.log', 'dist'])).toBe('*.log\ndist')
    expect(displayValue(field('list'), null)).toBe('')
  })

  it('число и строку приводит к тексту', () => {
    expect(displayValue(field('int'), 120)).toBe('120')
    expect(displayValue(field('text'), 'native')).toBe('native')
  })
})

describe('подписи', () => {
  it('неизвестный ключ остаётся читаемым', () => {
    expect(optionLabel('startUpAction', 'lastState')).toBe('lastState')
  })
})

describe('importSummary', () => {
  it('складывает итог импорта в строку', () => {
    const text = importSummary({
      preferences: 4,
      keybindings: 2,
      recovered: 1,
      keybindingIssues: 0
    })
    expect(text).toContain('4')
    expect(text).toContain('2')
    expect(text).toContain('1')
  })

  it('пропускает пустой ответ без падения', () => {
    expect(importSummary({})).toContain('0')
  })
})

// Окно настроек рисуется из схемы ядра: поля появляются, правка уходит в ядро,
// раздел сочетаний показывает замечания к keybindings.json.

import { renderSettings, type SettingsSchema } from './settings'

const schema: SettingsSchema = {
  total: 3,
  groups: [
    {
      group: 'general',
      fields: [
        { key: 'autoSave', group: 'general', kind: 'bool', default: false },
        { key: 'zoom', group: 'general', kind: 'int', default: 100, options: { min: 50, max: 200 } },
        { key: 'theme', group: 'general', kind: 'theme', default: 'system' }
      ]
    },
    { group: 'keybindings', fields: [] }
  ]
}

describe('renderSettings', () => {
  it('рисует разделы и поля, сохраняя значения', () => {
    document.body.innerHTML = '<nav id="settings-nav"></nav><div id="settings-fields"></div>'
    const host = document.getElementById('settings-fields') as HTMLElement
    renderSettings({
      host,
      schema,
      values: { autoSave: true, zoom: 130, theme: 'dark' },
      themes: [{ id: 'dracula', name: 'Dracula' }],
      onChange: () => undefined
    })
    const nav = document.getElementById('settings-nav') as HTMLElement
    expect(nav.querySelectorAll('button')).toHaveLength(2)
    expect((document.getElementById('setting-autoSave') as HTMLInputElement).checked).toBe(true)
    expect((document.getElementById('setting-zoom') as HTMLInputElement).value).toBe('130')
    const theme = document.getElementById('setting-theme') as HTMLSelectElement
    expect(theme.value).toBe('dark')
    expect(Array.from(theme.options).map(option => option.value)).toContain('dracula')
  })

  it('правка поля отправляет значение в ядро', () => {
    document.body.innerHTML = '<nav id="settings-nav"></nav><div id="settings-fields"></div>'
    const host = document.getElementById('settings-fields') as HTMLElement
    const changes: Array<[string, unknown]> = []
    renderSettings({
      host,
      schema,
      values: { autoSave: false, zoom: 100, theme: 'system' },
      themes: [],
      onChange: (key, value) => changes.push([key, value])
    })
    const input = document.getElementById('setting-zoom') as HTMLInputElement
    input.value = '150'
    input.dispatchEvent(new Event('change'))
    expect(changes).toEqual([['zoom', 150]])
    // Значение вне диапазона не отправляется: проверку делает и ядро.
    input.value = '10'
    input.dispatchEvent(new Event('change'))
    expect(changes).toHaveLength(1)
  })

  it('раздел сочетаний показывает замечания файла', () => {
    document.body.innerHTML = '<nav id="settings-nav"></nav><div id="settings-fields"></div>'
    const host = document.getElementById('settings-fields') as HTMLElement
    renderSettings({
      host,
      schema,
      values: {},
      themes: [],
      group: 'keybindings',
      keymap: {
        bindings: { 'file.save': 'Ctrl+Shift+S' },
        issues: [{ command: 'file.saveAs', reason: 'Ctrl+K уже занято' }]
      },
      commandTitle: id => id,
      onChange: () => undefined
    })
    expect(host.textContent).toContain('Ctrl+Shift+S')
    expect(host.textContent).toContain('Ctrl+K уже занято')
  })
})
