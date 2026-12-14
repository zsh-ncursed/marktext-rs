/**
 * Дерево проекта (§4.6): разбор ответа ядра и плоский список видимых строк.
 *
 * Ядро отдаёт один каталог за запрос — дерево раскрывается по уровням, а не
 * выгружается целиком: большой проект не должен останавливать интерфейс.
 * Модуль чистый: загруженные каталоги и раскрытые узлы приходят снаружи,
 * поэтому раскладку можно проверить без DOM и без файловой системы.
 */

/** Запись каталога в том виде, в каком её отдаёт ядро (`project.tree`). */
export interface TreeEntry {
  name: string
  /** Путь относительно корня проекта. */
  path: string
  dir: boolean
}

/** Строка дерева: запись и её отступ от корня. */
export interface TreeRow {
  entry: TreeEntry
  depth: number
}

/** Разбирает ответ ядра; записи без имени или пути отбрасываются. */
export function parseEntries(payload: unknown): TreeEntry[] {
  const entries = (payload as { entries?: unknown } | null)?.entries
  if (!Array.isArray(entries)) return []
  const result: TreeEntry[] = []
  for (const item of entries) {
    const entry = item as { name?: unknown; path?: unknown; dir?: unknown } | null
    if (!entry) continue
    if (typeof entry.name !== 'string' || typeof entry.path !== 'string') continue
    if (!entry.name) continue
    result.push({ name: entry.name, path: entry.path, dir: entry.dir === true })
  }
  return result
}

/** Абсолютный путь из корня проекта и относительного пути записи. */
export function absolutePath(root: string, rel: string): string {
  if (!rel) return root
  return root.endsWith('/') ? root + rel : `${root}/${rel}`
}

/**
 * Видимые строки дерева. Корень (`''`) раскрыт всегда, остальные каталоги —
 * только если они в `expanded` и уже загружены. Незагруженный раскрытый
 * каталог просто не даёт строк: их принесёт следующий запрос к ядру.
 */
export function visibleRows(
  children: ReadonlyMap<string, TreeEntry[]>,
  expanded: ReadonlySet<string>,
  parent = '',
  depth = 0
): TreeRow[] {
  const rows: TreeRow[] = []
  for (const entry of children.get(parent) ?? []) {
    rows.push({ entry, depth })
    if (entry.dir && expanded.has(entry.path)) {
      rows.push(...visibleRows(children, expanded, entry.path, depth + 1))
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
