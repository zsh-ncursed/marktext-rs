/**
 * Команда-палитра (§7.5): поиск по каталогу команд, выбор и запуск.
 *
 * Модуль не трогает DOM: разбор каталога, оценка совпадений и перемещение
 * выделения проверяются юнит-тестами, а `main.ts` только рисует результат.
 *
 * Каталог приходит из ядра (`commands.catalog`) — тот же, из которого строится
 * нативное меню, поэтому палитра и меню не расходятся.
 */

export interface PaletteItem {
  /** Идентификатор команды: `format.bold`. */
  id: string
  /** Подпись пункта меню. */
  title: string
  /** Сочетание клавиш для показа: `Ctrl+B`. */
  shortcut: string | null
  /** Группа меню: «Форматирование». */
  group: string
}

export interface RankedItem extends PaletteItem {
  score: number
}

const WORD = /[\p{L}\p{N}]/u

/** Совпадение с начала слова весит больше, чем найденное в середине. */
const PREFIX_SCORE = 1000
const INNER_SCORE = 700
const SUBSEQUENCE_SCORE = 500
/** Идентификатор ищется как подсказка: латиница вроде `bold`. */
const ID_WEIGHT = 0.9

/**
 * Оценка совпадения запроса с текстом; `null` — не совпало.
 *
 * Сначала ищется подстрока (чем ближе к началу, тем выше), затем —
 * подпоследовательность символов: «жрн» найдёт «Жирный».
 */
export function matchScore(text: string, query: string): number | null {
  if (!query) return 0
  const haystack = text.toLowerCase()
  const needle = query.toLowerCase()
  const at = haystack.indexOf(needle)
  if (at >= 0) {
    const boundary = at === 0 || !WORD.test(haystack[at - 1])
    return (boundary ? PREFIX_SCORE : INNER_SCORE) - at
  }
  return subsequenceScore(haystack, needle)
}

function subsequenceScore(haystack: string, needle: string): number | null {
  let from = 0
  let previous = -1
  let gaps = 0
  for (const char of needle) {
    const found = haystack.indexOf(char, from)
    if (found < 0) return null
    if (previous >= 0) gaps += found - previous - 1
    previous = found
    from = found + 1
  }
  return Math.max(1, SUBSEQUENCE_SCORE - gaps)
}

/**
 * Отбирает и сортирует команды под запрос. Пустой запрос — весь каталог в
 * порядке меню.
 */
export function rankItems(items: PaletteItem[], query: string): RankedItem[] {
  const trimmed = query.trim()
  if (!trimmed) return items.map(item => ({ ...item, score: 0 }))

  const ranked: RankedItem[] = []
  for (const item of items) {
    const byTitle = matchScore(item.title, trimmed)
    const byId = matchScore(item.id, trimmed)
    const score = Math.max(
      byTitle ?? Number.NEGATIVE_INFINITY,
      byId === null ? Number.NEGATIVE_INFINITY : byId * ID_WEIGHT
    )
    if (!Number.isFinite(score)) continue
    ranked.push({ ...item, score })
  }

  return ranked.sort(
    (left, right) =>
      right.score - left.score ||
      left.title.length - right.title.length ||
      left.title.localeCompare(right.title)
  )
}

/** Сдвиг выделения по кругу; `-1` — списка нет. */
export function moveSelection(current: number, delta: number, length: number): number {
  if (length <= 0) return -1
  const base = current < 0 ? (delta < 0 ? 0 : -1) : current
  return (((base + delta) % length) + length) % length
}

/**
 * Разбирает ответ `commands.catalog`. Мусор в ответе пропускается: каталог
 * приходит извне TypeScript, доверять ему без проверки нельзя.
 */
export function flattenCatalog(payload: unknown): PaletteItem[] {
  const groups = (payload as { groups?: unknown } | null)?.groups
  if (!Array.isArray(groups)) return []

  const items: PaletteItem[] = []
  for (const group of groups) {
    const title = typeof (group as { title?: unknown })?.title === 'string'
      ? (group as { title: string }).title
      : ''
    const entries = (group as { items?: unknown })?.items
    if (!Array.isArray(entries)) continue
    for (const entry of entries) {
      const id = (entry as { id?: unknown })?.id
      const label = (entry as { title?: unknown })?.title
      if (typeof id !== 'string' || !id || typeof label !== 'string' || !label) continue
      const shortcut = (entry as { shortcut?: unknown }).shortcut
      items.push({
        id,
        title: label,
        shortcut: typeof shortcut === 'string' && shortcut ? shortcut : null,
        group: title
      })
    }
  }
  return items
}
