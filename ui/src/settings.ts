/**
 * Окно настроек (§7.6) и разбор значений по схеме (§4.9).
 *
 * Схема приходит из ядра (`settings.schema`): там же живут типы, диапазоны,
 * enum и значения по умолчанию, поэтому окно не расходится с валидацией.
 * Здесь только представление: разделы, поля и превращение введённой строки
 * в значение. Проверку диапазонов делает ядро, а окно не даёт ввести заведомо
 * неверное значение.
 */

import { t } from './i18n'

export interface SettingsField {
  key: string
  group: string
  /** `bool` | `int` | `float` | `text` | `choice` | `list` | `theme` | `css` | `encoding` | `length` */
  kind: string
  default: unknown
  options?: unknown
}

export interface SettingsGroup {
  group: string
  fields: SettingsField[]
}

export interface SettingsSchema {
  groups: SettingsGroup[]
  total: number
}

/** Значения ключей: снимок из ядра плюс локальные правки. */
export type SettingsValues = Record<string, unknown>

/** Текст по ключу, а если перевода нет — читаемая подпись. */
const label = (key: string, fallback: string): string => {
  const text = t(key)
  return text === key ? fallback : text
}

/** Подпись поля настроек. */
export function fieldLabel(field: SettingsField): string {
  return label(`settings.${field.key}`, field.key)
}

/** Подпись раздела. */
export function groupLabel(group: string): string {
  return label(`settings.group.${group}`, group)
}

/** Подпись значения enum. */
export function optionLabel(key: string, value: string): string {
  return label(`settings.option.${key}.${value}`, value)
}

/**
 * Строка из поля → значение для ядра. Неверный ввод возвращает `undefined`:
 * поле не отправляется, сохранённое значение остаётся.
 */
export function coerce(field: SettingsField, raw: string): unknown {
  const text = raw.trim()
  switch (field.kind) {
    case 'int': {
      if (!/^-?\d+$/.test(text)) return undefined
      const number = Number(text)
      const range = field.options as { min?: number; max?: number } | undefined
      if (range?.min !== undefined && number < range.min) return undefined
      if (range?.max !== undefined && number > range.max) return undefined
      return number
    }
    case 'float': {
      if (!/^-?\d+([.,]\d+)?$/.test(text)) return undefined
      const number = Number(text.replace(',', '.'))
      const range = field.options as { min?: number; max?: number } | undefined
      if (range?.min !== undefined && number < range.min) return undefined
      if (range?.max !== undefined && number > range.max) return undefined
      return number
    }
    case 'list':
      return text
        .split('\n')
        .map(line => line.trim())
        .filter(line => line.length > 0)
    default:
      return raw
  }
}

/** Значение поля для формы: списки показываются построчно. */
export function displayValue(field: SettingsField, value: unknown): string {
  if (field.kind === 'list') {
    return Array.isArray(value) ? value.filter(item => typeof item === 'string').join('\n') : ''
  }
  if (value === null || value === undefined) return ''
  return String(value)
}

/** Строка → значение для полей с фиксированным набором: `strings` и `numbers`. */
function optionsOf(field: SettingsField): string[] {
  return Array.isArray(field.options)
    ? field.options.filter((item): item is string => typeof item === 'string')
    : []
}

/** Сочетания клавиш из `keymap.get`: применяемые и отклонённые (§4.13). */
export interface KeymapView {
  bindings: Record<string, string>
  issues: Array<{ command: string; reason: string }>
}

export interface SettingsDialogOptions {
  /** Корень, куда рисуется окно (уже существующий контейнер полей). */
  host: HTMLElement
  schema: SettingsSchema
  values: SettingsValues
  /** Идентификаторы тем для `theme`-полей. */
  themes: Array<{ id: string; name: string }>
  /** Правка поля: ядро валидирует и сохраняет значение. */
  onChange: (key: string, value: unknown) => void
  /** Раздел, который нужно показать. */
  group?: string
  /** Пользовательские сочетания для раздела «Сочетания клавиш». */
  keymap?: KeymapView | null
  /** Подпись команды по идентификатору: палитра и меню используют то же. */
  commandTitle?: (id: string) => string
}

/** Текущий раздел окна настроек: перерисовка не сбрасывает выбор. */
let activeGroup = 'general'

export function currentGroup(): string {
  return activeGroup
}

/** Рисует разделы и поля; повторный вызов перерисовывает окно. */
export function renderSettings(options: SettingsDialogOptions): void {
  const { host, schema, values, themes, onChange } = options
  if (options.group) activeGroup = options.group
  // Раздел «Сочетания клавиш» полей схемы не имеет: его рисует keymap.
  const groups = schema.groups.filter(
    group => group.fields.length > 0 || group.group === 'keybindings'
  )
  const selected = groups.some(group => group.group === activeGroup)
    ? activeGroup
    : groups[0]?.group ?? 'general'
  activeGroup = selected

  const nav = document.getElementById('settings-nav')
  if (nav) {
    nav.replaceChildren()
    for (const group of groups) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = groupLabel(group.group)
      button.className = group.group === selected ? 'active' : ''
      button.dataset.group = group.group
      button.addEventListener('click', () => renderSettings({ ...options, group: group.group }))
      nav.append(button)
    }
  }

  host.replaceChildren()
  const group = groups.find(item => item.group === selected)
  if (!group) return
  if (group.group === 'keybindings') {
    host.append(keybindingsBlock(options.keymap ?? null, options.commandTitle))
  }
  for (const field of group.fields) {
    host.append(fieldRow(field, values[field.key], themes, onChange))
  }
}

/** Раздел сочетаний: действующие строки и замечания к отброшенным. */
function keybindingsBlock(
  keymap: KeymapView | null,
  commandTitle?: (id: string) => string
): HTMLElement {
  const block = document.createElement('div')
  const title = (id: string): string => (commandTitle ? commandTitle(id) : id)
  const entries = Object.entries(keymap?.bindings ?? {}).sort(([a], [b]) => a.localeCompare(b))
  if (entries.length === 0) {
    const note = document.createElement('p')
    note.className = 'settings-note'
    note.textContent = label('settings.keybindings.empty', 'keybindings.json не задан')
    block.append(note)
  }
  for (const [command, shortcut] of entries) {
    const row = document.createElement('div')
    row.className = 'settings-row'
    const name = document.createElement('span')
    name.textContent = title(command)
    const value = document.createElement('span')
    value.className = 'settings-value'
    value.textContent = shortcut
    row.append(name, value)
    block.append(row)
  }
  for (const issue of keymap?.issues ?? []) {
    const row = document.createElement('div')
    row.className = 'settings-row settings-issue'
    const name = document.createElement('span')
    name.textContent = issue.command ? title(issue.command) : 'keybindings.json'
    const reason = document.createElement('span')
    reason.className = 'settings-value'
    reason.textContent = issue.reason
    row.append(name, reason)
    block.append(row)
  }
  return block
}

function fieldRow(
  field: SettingsField,
  value: unknown,
  themes: Array<{ id: string; name: string }>,
  onChange: (key: string, value: unknown) => void
): HTMLElement {
  const row = document.createElement('div')
  row.className = 'settings-row'
  const id = `setting-${field.key}`
  const labelElement = document.createElement('label')
  labelElement.htmlFor = id
  labelElement.textContent = fieldLabel(field)
  row.append(labelElement)

  const emit = (raw: string): void => {
    const next = coerce(field, raw)
    if (next === undefined) return
    onChange(field.key, next)
  }

  if (field.kind === 'bool') {
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.id = id
    input.checked = value === true
    input.addEventListener('change', () => onChange(field.key, input.checked))
    row.append(input)
    return row
  }

  if (field.kind === 'choice' || field.kind === 'theme') {
    const select = document.createElement('select')
    select.id = id
    const items: Array<[string, string]> =
      field.kind === 'theme'
        ? [
            ['system', optionLabel(field.key, 'system')],
            ['light', optionLabel(field.key, 'light')],
            ['dark', optionLabel(field.key, 'dark')],
            ...themes.map(theme => [theme.id, theme.name] as [string, string])
          ]
        : optionsOf(field).map(option => [option, optionLabel(field.key, option)])
    for (const [optionValue, text] of items) {
      const option = document.createElement('option')
      option.value = optionValue
      option.textContent = text
      select.append(option)
    }
    select.value = displayValue(field, value)
    select.addEventListener('change', () => emit(select.value))
    row.append(select)
    return row
  }

  if (field.kind === 'list' || field.kind === 'css') {
    const textarea = document.createElement('textarea')
    textarea.id = id
    textarea.rows = field.kind === 'list' ? 3 : 5
    textarea.spellcheck = false
    textarea.value = displayValue(field, value)
    textarea.addEventListener('change', () => emit(textarea.value))
    row.append(textarea)
    return row
  }

  const input = document.createElement('input')
  input.id = id
  input.type = field.kind === 'int' || field.kind === 'float' ? 'number' : 'text'
  input.spellcheck = false
  input.value = displayValue(field, value)
  const range = field.options as { min?: number; max?: number } | undefined
  if (field.kind === 'int' || field.kind === 'float') {
    if (range?.min !== undefined) input.min = String(range.min)
    if (range?.max !== undefined) input.max = String(range.max)
    input.step = field.kind === 'int' ? '1' : '0.1'
  }
  input.addEventListener('change', () => emit(input.value))
  row.append(input)
  return row
}

/** Текст итога импорта для строки состояния: что и сколько перенесено. */
export function importSummary(payload: Record<string, unknown>): string {
  const count = (key: string): number => {
    const value = payload[key]
    return typeof value === 'number' ? value : 0
  }
  const parts = [
    `${t('settings.importPreferences')}: ${count('preferences')}`,
    `${t('settings.importKeybindings')}: ${count('keybindings')}`,
    `${t('settings.importRecovered')}: ${count('recovered')}`
  ]
  const issues = count('keybindingIssues')
  if (issues > 0) parts.push(`${t('settings.importIssues')}: ${issues}`)
  return parts.join(' · ')
}
