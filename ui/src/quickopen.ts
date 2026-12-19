/**
 * Быстрое открытие файла (FR-SEARCH-3): нечёткий поиск по путям проекта
 * и недавним документам.
 *
 * Модуль чистый: ядро отдаёт плоский список путей, здесь — разбор ответа,
 * слияние файлов проекта с недавними документами и ранжирование.
 * Совпадение по имени файла весит больше, чем по каталогу:
 * пользователь обычно помнит `note.md`, а не `projects/2026/note.md`.
 */

/** Разбирает ответ ядра `project.files`; мусор отбрасывается. */
export function parseFiles(payload: unknown): string[] {
  const files = (payload as { files?: unknown } | null)?.files
  if (!Array.isArray(files)) return []
  return files.filter((file): file is string => typeof file === 'string' && file.length > 0)
}

/** Имя файла без каталога. */
export function baseName(path: string): string {
  const index = path.lastIndexOf('/')
  return index === -1 ? path : path.slice(index + 1)
}

/** Каталог без завершающей косой черты; у файла в корне — пустая строка. */
export function dirName(path: string): string {
  const index = path.lastIndexOf('/')
  return index === -1 ? '' : path.slice(0, index)
}

/**
 * Оценка совпадения: `null` — не подходит. Больше — лучше.
 * Порядок: точное имя, префикс имени, подстрока имени, подстрока пути,
 * затем подпоследовательность (как в палитре команд).
 */
export function scorePath(path: string, query: string): number | null {
  const needle = query.trim().toLowerCase()
  if (!needle) return 0
  const lowerPath = path.toLowerCase()
  const name = baseName(lowerPath)

  if (name === needle) return 1200
  if (name.startsWith(needle)) return 1000 - name.length
  const inName = name.indexOf(needle)
  if (inName !== -1) return 800 - inName - name.length / 100
  const inPath = lowerPath.indexOf(needle)
  if (inPath !== -1) return 600 - inPath - lowerPath.length / 100

  // Подпоследовательность: символы запроса идут по порядку, не обязательно рядом.
  let position = 0
  let gaps = 0
  let last = -1
  for (const char of needle) {
    const found = lowerPath.indexOf(char, position)
    if (found === -1) return null
    if (last !== -1) gaps += found - last - 1
    last = found
    position = found + 1
  }
  return 400 - gaps - lowerPath.length / 100
}

/** Отфильтрованные и отсортированные пути; `limit` ограничивает список. */
export function rankFiles(files: string[], query: string, limit = 200): string[] {
  const scored: Array<{ path: string; score: number }> = []
  for (const path of files) {
    const score = scorePath(path, query)
    if (score !== null) scored.push({ path, score })
  }
  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
  return scored.slice(0, limit).map(entry => entry.path)
}

/** Один пункт быстрого открытия: путь и пометка «из недавних». */
export interface QuickCandidate {
  path: string
  recent: boolean
}

/** Абсолютный путь (POSIX или Windows-диск). */
export function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path)
}

function isInside(root: string, path: string): boolean {
  const prefix = root.endsWith('/') ? root : `${root}/`
  return path.startsWith(prefix)
}

function joinRoot(root: string, rel: string): string {
  return root.endsWith('/') ? root + rel : `${root}/${rel}`
}

/**
 * Кандидаты быстрого открытия (FR-SEARCH-3): файлы открытой папки плюс
 * недавние документы, которых в папке нет. Без открытой папки работают
 * только недавние документы — иначе Ctrl+P бесполезен.
 */
export function quickCandidates(
  projectFiles: string[],
  recent: string[],
  projectRoot: string | null
): QuickCandidate[] {
  if (!projectRoot) {
    return [...new Set(recent)].map(path => ({ path, recent: true }))
  }
  const result: QuickCandidate[] = []
  const seen = new Set<string>()
  for (const path of projectFiles) {
    if (!seen.has(path)) {
      seen.add(path)
      result.push({ path, recent: false })
    }
  }
  for (const path of recent) {
    if (!seen.has(path) && !isInside(projectRoot, path)) {
      seen.add(path)
      result.push({ path, recent: true })
    }
  }
  return result
}

/**
 * Решает путь из списка для открытия: абсолютный — как есть, относительный —
 * от корня проекта; без корня относительный путь открыть нечем.
 */
export function resolveQuickPath(projectRoot: string | null, path: string): string | null {
  if (isAbsolutePath(path)) return path
  return projectRoot ? joinRoot(projectRoot, path) : null
}

/** Отфильтрованные и отсортированные кандидаты; `limit` ограничивает список. */
export function rankCandidates(
  candidates: QuickCandidate[],
  query: string,
  limit = 200
): QuickCandidate[] {
  const scored: Array<{ candidate: QuickCandidate; score: number }> = []
  for (const candidate of candidates) {
    const score = scorePath(candidate.path, query)
    if (score !== null) scored.push({ candidate, score })
  }
  scored.sort(
    (a, b) => b.score - a.score || a.candidate.path.localeCompare(b.candidate.path)
  )
  return scored.slice(0, limit).map(entry => entry.candidate)
}
