/**
 * Клавиатура интерфейса и `keybindings.json` (§4.13).
 *
 * Ядро отдаёт каталог команд с подписями сочетаний (`commands.catalog`) и
 * пользовательские замены (`keymap.get`); здесь из них собирается таблица
 * «сочетание → команда», по которой обработчик клавиш запускает команду.
 * Поэтому замена из `keybindings.json` действует везде: в меню, в палитре и
 * при нажатии клавиш.
 *
 * Модуль не трогает DOM: события описываются минимумом полей, чтобы таблица
 * и разбор нажатия проверялись юнит-тестами.
 */

export interface KeyEventLike {
  /** `event.key`: символ с учётом раскладки. */
  key: string
  /** `event.code`: физическая клавиша; важнее раскладки. */
  code?: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
}

/** Знак препинания → имя клавиши, как в сочетании (`Ctrl+Comma`). */
const PUNCTUATION: Record<string, string> = {
  ',': 'Comma',
  '.': 'Period',
  '-': 'Minus',
  '=': 'Equal',
  '/': 'Slash',
  ';': 'Semicolon',
  "'": 'Quote',
  '`': 'Backquote',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '\\': 'Backslash'
}

/** Имена клавиш, которые не печатают символ. */
const NAMED: Record<string, string> = {
  ' ': 'Space',
  Enter: 'Enter',
  Tab: 'Tab',
  Escape: 'Escape',
  Backspace: 'Backspace',
  Delete: 'Delete',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Insert: 'Insert'
}

/** Имя клавиши из нажатия: `code` физической клавиши важнее символа. */
function keyName(event: KeyEventLike): string | null {
  const code = event.code ?? ''
  const letter = code.match(/^Key([A-Z])$/)
  if (letter) return letter[1]
  const digit = code.match(/^Digit(\d)$/)
  if (digit) return digit[1]
  if (/^F\d{1,2}$/.test(code)) return code
  const punctuation = Object.values(PUNCTUATION)
  if (punctuation.includes(code)) return code
  // `code` служебной клавиши совпадает с именем, кроме стрелок.
  if (Object.values(NAMED).includes(code)) return code
  if (code === 'ArrowUp') return 'Up'
  if (code === 'ArrowDown') return 'Down'
  if (code === 'ArrowLeft') return 'Left'
  if (code === 'ArrowRight') return 'Right'
  const key = event.key
  if (key.length === 1) {
    if (/[0-9A-Za-z]/.test(key)) return key.toUpperCase()
    return PUNCTUATION[key] ?? null
  }
  return NAMED[key] ?? null
}

/**
 * Сочетание нажатия в той же записи, что у ядра: `Ctrl+Shift+S`.
 * `null` — клавиша не команда (модификатор, неизвестная клавиша).
 */
export function eventShortcut(event: KeyEventLike): string | null {
  if (['Control', 'Shift', 'Alt', 'Meta', 'CapsLock'].includes(event.key)) return null
  const name = keyName(event)
  if (!name) return null
  const parts: string[] = []
  if (event.ctrlKey) parts.push('Ctrl')
  if (event.shiftKey) parts.push('Shift')
  if (event.altKey) parts.push('Alt')
  if (event.metaKey) parts.push('Meta')
  parts.push(name)
  return parts.join('+')
}

/** Приводит сочетание к записи ядра: `ctrl+shift+s` → `Ctrl+Shift+S`. */
export function normalizeShortcut(raw: string): string | null {
  const parts = raw
    .split('+')
    .map(part => part.trim())
    .filter(part => part.length > 0)
  if (parts.length === 0) return null
  const key = parts.pop() as string
  const modifiers: string[] = []
  for (const part of parts) {
    const lower = part.toLowerCase()
    const name =
      lower === 'ctrl' || lower === 'control' || lower === 'cmdorctrl'
        ? 'Ctrl'
        : lower === 'shift'
          ? 'Shift'
          : lower === 'alt' || lower === 'option'
            ? 'Alt'
            : lower === 'meta' || lower === 'cmd' || lower === 'command' || lower === 'super'
              ? 'Meta'
              : null
    if (!name) return null
    if (!modifiers.includes(name)) modifiers.push(name)
  }
  const ordered = ['Ctrl', 'Shift', 'Alt', 'Meta'].filter(name => modifiers.includes(name))
  if (ordered.length !== modifiers.length) return null
  const name =
    key.length === 1
      ? key.toUpperCase()
      : `${key.charAt(0).toUpperCase()}${key.slice(1).toLowerCase()}`
  return [...ordered, name].join('+')
}

export interface CommandShortcut {
  id: string
  shortcut: string | null
}

/**
 * Таблица «сочетание → команда»: встроенные сочетания каталога плюс замены
 * из `keybindings.json`. Замена снимает старое сочетание своей команды и
 * важнее встроенного: так переезд `Ctrl+S` → `Ctrl+Shift+S` полностью убирает
 * прежнюю клавишу.
 */
export function buildShortcutMap(
  items: CommandShortcut[],
  bindings: Record<string, string>
): Map<string, string> {
  const perCommand = new Map<string, string>()
  for (const item of items) {
    if (!item.shortcut) continue
    const shortcut = normalizeShortcut(item.shortcut)
    if (shortcut) perCommand.set(item.id, shortcut)
  }
  for (const [id, raw] of Object.entries(bindings)) {
    const shortcut = normalizeShortcut(raw)
    if (shortcut) perCommand.set(id, shortcut)
  }
  const map = new Map<string, string>()
  for (const [id, shortcut] of [...perCommand].sort(([a], [b]) => a.localeCompare(b))) {
    if (!map.has(shortcut)) map.set(shortcut, id)
  }
  // Пользовательская замена выигрывает у встроенного сочетания другой команды.
  for (const [id, raw] of Object.entries(bindings)) {
    const shortcut = normalizeShortcut(raw)
    if (shortcut) map.set(shortcut, id)
  }
  return map
}

/** Команда для сочетания; `null` — сочетание не занято. */
export function commandForShortcut(map: Map<string, string>, shortcut: string): string | null {
  return map.get(shortcut) ?? null
}
