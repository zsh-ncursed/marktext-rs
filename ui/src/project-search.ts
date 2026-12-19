/** Поиск по папке/проекту (FR-SEARCH-2): состояние панели и параметры `search.start`. */

export interface ProjectSearchOptions {
  caseSensitive: boolean
  wholeWord: boolean
  includeHidden: boolean
  /** Пропускать служебные папки (.git, node_modules, target…). */
  respectIgnore: boolean
  /** Переходить в каталоги по символьным ссылкам. */
  followSymlinks: boolean
  /** Максимальный размер файла в байтах; 0 — без ограничения. */
  maxFileSize: number
  /** Шаблоны исключений: один или несколько через запятую/перенос строки. */
  exclusions: string
}

export interface ProjectSearchParams {
  caseSensitive: boolean
  wholeWord: boolean
  includeHidden: boolean
  respectIgnore: boolean
  followSymlinks: boolean
  maxFileSize: number
  exclusions: string[]
}

/** Разбивает строку исключений на шаблоны: запятая/новая строка, пробелы по краям убираются, дубликаты отбрасываются. */
export function parseExclusions(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[,\n]/)
        .map(part => part.trim())
        .filter(part => part.length > 0)
    )
  ]
}

/** «Без ограничения» в ядре означает «не читать ничего», поэтому лимит 0 заменяем заведомо большим числом (u64 это вмещает). */
export const UNLIMITED_FILE_SIZE = Number.MAX_SAFE_INTEGER

/** Готовит параметры `search.start` из состояния панели. */
export function projectSearchParams(options: ProjectSearchOptions): ProjectSearchParams {
  return {
    caseSensitive: options.caseSensitive,
    wholeWord: options.wholeWord,
    includeHidden: options.includeHidden,
    respectIgnore: options.respectIgnore,
    followSymlinks: options.followSymlinks,
    maxFileSize: options.maxFileSize > 0 ? options.maxFileSize : UNLIMITED_FILE_SIZE,
    exclusions: parseExclusions(options.exclusions)
  }
}

/** Байтовый лимит по выбранному в панели пункту; 0 — «без лимита». */
export function fileSizeLimit(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0
}
