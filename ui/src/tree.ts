/**
 * Дерево проекта (§4.6): разбор ответа ядра, плоский список видимых строк,
 * сортировка и пути.
 *
 * Ядро отдаёт один каталог за запрос — дерево раскрывается по уровням, а не
 * выгружается целиком: большой проект не должен останавливать интерфейс.
 * Ключ загруженных каталогов и раскрытых узлов — абсолютный путь: так дерево
 * с несколькими корнями не путает одноимённые папки разных проектов.
 * Модуль чистый: загруженные каталоги и раскрытые узлы приходят снаружи,
 * поэтому раскладку можно проверить без DOM и без файловой системы.
 */

/** Запись каталога в том виде, в каком её отдаёт ядро (`project.tree`). */
export interface TreeEntry {
  name: string
  /** Путь относительно корня проекта. */
  path: string
  dir: boolean
  /** Время изменения, мс с эпохи: сортировка `modified`. */
  modified?: number | null
  /** Время создания, мс с эпохи: сортировка `created`. */
  created?: number | null
}

/** Корень проекта: абсолютный путь и подпись для дерева. */
export interface TreeRoot {
  path: string
  label: string
}

/** Строка дерева: запись, её отступ от корня и корень, к которому она относится. */
export interface TreeRow {
  entry: TreeEntry
  depth: number
  root: string
}

/** Порядок сортировки дерева (§4.6). */
export type SortBy = 'title' | 'modified' | 'created'

export const SORT_ORDER: readonly SortBy[] = ['title', 'modified', 'created']

/** Разбор значения из настроек; неизвестное даёт порядок по имени. */
export function normalizeSortBy(value: unknown): SortBy {
  return value === 'modified' || value === 'created' ? value : 'title'
}

/** Следующий порядок по кругу: кнопка сортировки перебирает три режима. */
export function nextSort(current: SortBy): SortBy {
  const index = SORT_ORDER.indexOf(current)
  return SORT_ORDER[(index + 1) % SORT_ORDER.length]
}

/** Подпись кнопки сортировки: `изменён ↓`. */
export function sortLabel(by: SortBy, desc: boolean): string {
  const name = by === 'title' ? 'имя' : by === 'modified' ? 'изменён' : 'создан'
  return `${name} ${desc ? '↓' : '↑'}`
}

/** Разбирает ответ ядра; записи без имени или пути отбрасываются. */
export function parseEntries(payload: unknown): TreeEntry[] {
  const entries = (payload as { entries?: unknown } | null)?.entries
  if (!Array.isArray(entries)) return []
  const result: TreeEntry[] = []
  for (const item of entries) {
    const entry = item as {
      name?: unknown
      path?: unknown
      dir?: unknown
      modified?: unknown
      created?: unknown
    } | null
    if (!entry) continue
    if (typeof entry.name !== 'string' || typeof entry.path !== 'string') continue
    if (!entry.name) continue
    result.push({
      name: entry.name,
      path: entry.path,
      dir: entry.dir === true,
      modified: typeof entry.modified === 'number' ? entry.modified : null,
      created: typeof entry.created === 'number' ? entry.created : null
    })
  }
  return result
}

/** Абсолютный путь из корня проекта и относительного пути записи. */
export function absolutePath(root: string, rel: string): string {
  if (!rel) return root
  return root.endsWith('/') ? root + rel : `${root}/${rel}`
}

/** Строка-заголовок корня для дерева с несколькими корнями. */
export function rootEntry(root: TreeRoot): TreeEntry {
  return { name: root.label, path: '', dir: true }
}

/**
 * Видимые строки одного корня. Корень раскрыт всегда, остальные каталоги —
 * только если их относительный путь есть в `expanded` и каталог уже загружен.
 * Незагруженный раскрытый каталог просто не даёт строк: их принесёт
 * следующий запрос к ядру. `root` — корень проекта: он уходит в каждую строку,
 * чтобы операции (перемещение между проектами) знали, откуда строка.
 * Каталоги уже отсортированы ядром; сортировку кнопка меняет через prefs.
 */
export function visibleRows(
  children: ReadonlyMap<string, TreeEntry[]>,
  expanded: ReadonlySet<string>,
  root: string,
  dir = '',
  depth = 0
): TreeRow[] {
  const rows: TreeRow[] = []
  for (const entry of children.get(dir) ?? []) {
    rows.push({ entry, depth, root })
    if (entry.dir && expanded.has(entry.path)) {
      rows.push(...visibleRows(children, expanded, root, entry.path, depth + 1))
    }
  }
  return rows
}

/**
 * Путь каталога, который надо раскрыть, чтобы показать файл: отбрасываем имя
 * файла. `null` — файл лежит в корне, раскрывать нечего.
 */
export function parentOf(rel: string): string | null {
  const index = rel.lastIndexOf('/')
  return index === -1 ? null : rel.slice(0, index)
}

/** Все каталоги на пути к файлу, от корня к листу: их нужно раскрыть. */
export function ancestorsOf(rel: string): string[] {
  const parts = rel.split('/')
  parts.pop()
  const result: string[] = []
  let prefix = ''
  for (const part of parts) {
    prefix = prefix ? `${prefix}/${part}` : part
    result.push(prefix)
  }
  return result
}

/** Относительный путь внутри корня по абсолютному; `null` — путь вне корня. */
export function relativeTo(root: string, path: string): string | null {
  if (path === root) return ''
  const prefix = root.endsWith('/') ? root : `${root}/`
  return path.startsWith(prefix) ? path.slice(prefix.length) : null
}
