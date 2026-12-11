/**
 * Таблицы GFM (FR-EDIT-11): разбор, правка ячеек, строки и столбцы, выравнивание.
 *
 * Модуль работает с текстом строки, а не с деревом разбора: таблица GFM — это
 * набор строк, выровненных по `|`, и правка через текст проще и предсказуемее,
 * чем через AST. Все операции возвращают готовую транзакцию, поэтому их можно
 * вызывать и из меню, и из горячих клавиш, и из теста без редактора.
 *
 * Формат ячейки при пересборке: `| текст |` с одним пробелом по краям. Ширина
 * столбцов не выравнивается по содержимому — это делает редактор при отрисовке,
 * а в тексте остаётся компактная разметка, которую не ломает правка.
 */
import { EditorSelection, type ChangeSpec, type EditorState } from '@codemirror/state'

/** Выравнивание столбца, как в строке-разделителе GFM. */
export type Align = 'default' | 'left' | 'center' | 'right'

export interface Cell {
  /** Смещение начала текста ячейки в документе. */
  from: number
  to: number
  text: string
}

export interface TableRow {
  /** Номер строки в документе (1-based). */
  line: number
  from: number
  to: number
  cells: Cell[]
  /** Строка-разделитель (`| --- | :--: |`). */
  isDelimiter: boolean
}

export interface Table {
  rows: TableRow[]
  columns: number
  /** Выравнивания из строки-разделителя. */
  aligns: Align[]
}

/** Строка похожа на таблицу: есть `|` и она не внутри код-блока. */
export function looksLikeTableRow(text: string): boolean {
  return text.includes('|') && text.trim().length > 0
}

/** Разбирает одну строку на ячейки с абсолютными смещениями. */
export function parseRow(text: string, lineStart: number, lineNumber: number): TableRow {
  const cells: Cell[] = []
  const trimmed = text.trimEnd()
  let start = 0
  let end = trimmed.length

  // Крайние `|` не создают пустых ячеек: `| a | b |` — две ячейки, не четыре.
  if (trimmed.startsWith('|')) start = 1
  if (trimmed.endsWith('|') && end > start) end -= 1

  const body = trimmed.slice(start, end)
  let cursor = 0
  const push = (raw: string): void => {
    const leading = raw.length - raw.trimStart().length
    const value = raw.trim()
    cells.push({
      from: lineStart + start + cursor + leading,
      to: lineStart + start + cursor + leading + value.length,
      text: value
    })
  }

  // Разделитель внутри `\|` не считается границей ячейки.
  for (let index = 0; index < body.length; index++) {
    if (body[index] === '\\' && body[index + 1] === '|') {
      index += 1
      continue
    }
    if (body[index] === '|') {
      push(body.slice(cursor, index))
      cursor = index + 1
    }
  }
  if (body.length > 0 || cells.length > 0) push(body.slice(cursor))

  const isDelimiter = cells.length > 0 && cells.every(cell => /^:?-{1,}:?$/.test(cell.text))
  return { line: lineNumber, from: lineStart, to: lineStart + trimmed.length, cells, isDelimiter }
}

/** Выравнивание из ячейки разделителя. */
export function alignOf(cell: string): Align {
  const left = cell.startsWith(':')
  const right = cell.endsWith(':')
  if (left && right) return 'center'
  if (right) return 'right'
  if (left) return 'left'
  return 'default'
}

/** Текст ячейки разделителя для выравнивания. */
export function delimiterFor(align: Align): string {
  switch (align) {
    case 'left':
      return ':---'
    case 'center':
      return ':---:'
    case 'right':
      return '---:'
    default:
      return '---'
  }
}

/**
 * Находит таблицу вокруг строки `lineNumber`: подряд идущие строки с `|`,
 * среди которых есть разделитель. Возвращает `null`, если это не таблица.
 */
export function tableAt(state: EditorState, lineNumber: number): Table | null {
  const doc = state.doc
  if (lineNumber < 1 || lineNumber > doc.lines) return null

  let first = lineNumber
  while (first > 1 && looksLikeTableRow(doc.line(first - 1).text)) first -= 1
  let last = lineNumber
  while (last < doc.lines && looksLikeTableRow(doc.line(last + 1).text)) last += 1

  const rows: TableRow[] = []
  for (let number = first; number <= last; number++) {
    const line = doc.line(number)
    rows.push(parseRow(line.text, line.from, number))
  }

  const delimiterIndex = rows.findIndex(row => row.isDelimiter)
  // Таблица без разделителя — просто текст с вертикальными чертами.
  if (delimiterIndex < 1) return null

  const columns = rows[delimiterIndex].cells.length
  const aligns = rows[delimiterIndex].cells.map(cell => alignOf(cell.text))
  return { rows, columns, aligns }
}

/** Собирает строку таблицы из значений ячеек. */
export function rowText(values: string[]): string {
  return `| ${values.join(' | ')} |`
}

/** Значения ячеек строки, дополненные до `columns`. */
export function valuesOf(row: TableRow, columns: number): string[] {
  const values = row.cells.map(cell => cell.text)
  while (values.length < columns) values.push('')
  return values.slice(0, columns)
}

export interface TableSpec {
  changes: ChangeSpec[]
  selection: EditorSelection
}

/** Пересобирает таблицу целиком из массива значений и выравниваний. */
function rebuild(
  table: Table,
  values: string[][],
  aligns: Align[],
  caret: { row: number; column: number }
): TableSpec {
  const from = table.rows[0].from
  const to = table.rows[table.rows.length - 1].to
  const lines = values.map((row, index) =>
    index === 1 ? rowText(aligns.map(delimiterFor)) : rowText(row)
  )
  const text = lines.join('\n')

  // Позиция курсора внутри пересобранного текста.
  let offset = 0
  for (let index = 0; index < caret.row && index < lines.length; index++) {
    offset += lines[index].length + 1
  }
  const targetLine = lines[Math.min(caret.row, lines.length - 1)] ?? ''
  const cells = targetLine.split('|')
  let columnOffset = 0
  for (let index = 0; index < Math.min(caret.column + 1, cells.length); index++) {
    columnOffset += cells[index].length + 1
  }
  const position = from + offset + Math.max(0, columnOffset - 1)

  return {
    changes: [{ from, to, insert: text }],
    selection: EditorSelection.create([
      EditorSelection.cursor(Math.min(position, from + text.length))
    ])
  }
}

/** Вставляет строку ниже текущей. */
export function insertRowBelow(state: EditorState, lineNumber: number): TableSpec | null {
  const table = tableAt(state, lineNumber)
  if (!table) return null
  const index = table.rows.findIndex(row => row.line === lineNumber)
  if (index < 0) return null

  const values = table.rows.map((row, _position) => valuesOf(row, table.columns))
  const insertAt = Math.max(1, index + 1)
  values.splice(insertAt, 0, Array.from({ length: table.columns }, () => ''))
  return rebuild(table, values, table.aligns, { row: insertAt, column: 0 })
}

/** Вставляет строку выше текущей. */
export function insertRowAbove(state: EditorState, lineNumber: number): TableSpec | null {
  const table = tableAt(state, lineNumber)
  if (!table) return null
  const index = table.rows.findIndex(row => row.line === lineNumber)
  if (index < 0) return null

  const values = table.rows.map((row, _position) => valuesOf(row, table.columns))
  const insertAt = Math.max(1, index)
  values.splice(insertAt, 0, Array.from({ length: table.columns }, () => ''))
  return rebuild(table, values, table.aligns, { row: insertAt, column: 0 })
}

/** Удаляет строку. Таблицу из одной строки данных не трогает. */
export function deleteRow(state: EditorState, lineNumber: number): TableSpec | null {
  const table = tableAt(state, lineNumber)
  if (!table) return null
  const index = table.rows.findIndex(row => row.line === lineNumber)
  if (index < 0) return null
  // Осталось бы только заголовок и разделитель — таблица без данных допустима,
  // но удалять разделитель нельзя: он и делает таблицу таблицей.
  if (table.rows[index].isDelimiter) return null

  const values = table.rows.map(row => valuesOf(row, table.columns))
  // Строки данных — всё после разделителя. Заголовок и разделитель не в счёт.
  const delimiterIndex = table.rows.findIndex(row => row.isDelimiter)
  const dataRows = table.rows.length - delimiterIndex - 1
  // Последняя строка данных: после удаления остались бы только заголовок и
  // разделитель. Такое удаление пользователь не просил — отказываем.
  if (dataRows <= 1) return null
  values.splice(index, 1)
  if (values.length < 2) return null
  return rebuild(table, values, table.aligns, { row: Math.max(0, index - 1), column: 0 })
}

/** Вставляет пустой столбец справа от текущего. */
export function insertColumnRight(state: EditorState, lineNumber: number, column: number): TableSpec | null {
  const table = tableAt(state, lineNumber)
  if (!table) return null
  const values = table.rows.map(row => valuesOf(row, table.columns))
  const at = Math.min(column + 1, table.columns)
  for (const row of values) row.splice(at, 0, '')
  const aligns = [...table.aligns]
  aligns.splice(at, 0, 'default')
  return rebuild(table, values, aligns, { row: Math.max(1, table.rows.findIndex(row => row.line === lineNumber)), column: at })
}

/** Вставляет пустой столбец слева от текущего. */
export function insertColumnLeft(state: EditorState, lineNumber: number, column: number): TableSpec | null {
  const table = tableAt(state, lineNumber)
  if (!table) return null
  const values = table.rows.map(row => valuesOf(row, table.columns))
  const at = Math.max(0, column)
  for (const row of values) row.splice(at, 0, '')
  const aligns = [...table.aligns]
  aligns.splice(at, 0, 'default')
  return rebuild(table, values, aligns, { row: Math.max(1, table.rows.findIndex(row => row.line === lineNumber)), column: at })
}

/** Удаляет столбец. Последний столбец не удаляется. */
export function deleteColumn(state: EditorState, lineNumber: number, column: number): TableSpec | null {
  const table = tableAt(state, lineNumber)
  if (!table || table.columns < 2) return null
  const values = table.rows.map(row => valuesOf(row, table.columns))
  for (const row of values) row.splice(column, 1)
  const aligns = [...table.aligns]
  aligns.splice(column, 1)
  const rowIndex = Math.max(1, table.rows.findIndex(row => row.line === lineNumber))
  return rebuild(table, values, aligns, { row: rowIndex, column: Math.max(0, column - 1) })
}

/** Меняет выравнивание текущего столбца. */
export function setAlignment(
  state: EditorState,
  lineNumber: number,
  column: number,
  align: Align
): TableSpec | null {
  const table = tableAt(state, lineNumber)
  if (!table) return null
  const values = table.rows.map(row => valuesOf(row, table.columns))
  const aligns = [...table.aligns]
  aligns[column] = align
  const rowIndex = Math.max(1, table.rows.findIndex(row => row.line === lineNumber))
  return rebuild(table, values, aligns, { row: rowIndex, column })
}

/** Новый столбец выравнивания по кругу: default → left → center → right. */
export function nextAlign(align: Align): Align {
  switch (align) {
    case 'default':
      return 'left'
    case 'left':
      return 'center'
    case 'center':
      return 'right'
    default:
      return 'default'
  }
}

/** Столбец, в котором стоит курсор. */
export function columnAt(state: EditorState, lineNumber: number): number {
  const line = state.doc.line(lineNumber)
  const head = state.selection.main.head
  const offset = Math.min(Math.max(head - line.from, 0), line.text.length)
  let column = 0
  for (let index = 0; index < offset; index++) {
    if (line.text[index] === '|' && line.text[index - 1] !== '\\') column += 1
  }
  // Первый `|` в начале строки не открывает новую ячейку.
  return Math.max(0, column - (line.text.trimStart().startsWith('|') ? 1 : 0))
}

/** Шаблон пустой таблицы 2×2 для вставки из меню. */
export const TABLE_TEMPLATE = '| a | b |\n| --- | --- |\n| 1 | 2 |'

/** Готовая транзакция для вставки шаблона новой строкой. */
export function insertTableTemplate(state: EditorState): TableSpec {
  const line = state.doc.lineAt(state.selection.main.head)
  const separator = line.text.length === 0 ? '' : '\n'
  const from = line.to
  const insert = `${separator}${TABLE_TEMPLATE}`
  // Курсор в первую ячейку заголовка: сразу можно печатать.
  return {
    changes: [{ from, to: from, insert }],
    selection: EditorSelection.create([EditorSelection.cursor(from + separator.length + 2)])
  }
}
