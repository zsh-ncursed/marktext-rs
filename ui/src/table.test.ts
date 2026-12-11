import { markdown } from '@codemirror/lang-markdown'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'

import {
  alignOf,
  columnAt,
  deleteColumn,
  deleteRow,
  delimiterFor,
  insertColumnLeft,
  insertColumnRight,
  insertRowAbove,
  insertRowBelow,
  insertTableTemplate,
  nextAlign,
  parseRow,
  rowText,
  setAlignment,
  tableAt,
  valuesOf
} from './table'

const TABLE = '| a | b |\n| --- | --- |\n| 1 | 2 |'

function makeState(doc: string, cursor = 0): EditorState {
  return EditorState.create({ doc, selection: { anchor: cursor }, extensions: [markdown()] })
}

/** Применяет транзакцию и возвращает новый текст. */
function apply(doc: string, spec: { changes: unknown } | null, cursor = 0): string {
  if (!spec) return doc
  const state = makeState(doc, cursor)
  const transaction = state.update({ changes: spec.changes as never })
  return transaction.state.doc.toString()
}

describe('parseRow', () => {
  it('разбирает строку с крайними чертами', () => {
    const row = parseRow('| a | b |', 0, 1)
    expect(row.cells.map(cell => cell.text)).toEqual(['a', 'b'])
    expect(row.isDelimiter).toBe(false)
  })

  it('разбирает строку без крайних черт', () => {
    const row = parseRow('a | b', 0, 1)
    expect(row.cells.map(cell => cell.text)).toEqual(['a', 'b'])
  })

  it('разбирает одну ячейку', () => {
    expect(parseRow('| только |', 0, 1).cells.map(cell => cell.text)).toEqual(['только'])
  })

  it('не режет по экранированной черте', () => {
    const row = parseRow('| a \\| b | c |', 0, 1)
    expect(row.cells.map(cell => cell.text)).toEqual(['a \\| b', 'c'])
  })

  it('узнаёт разделитель', () => {
    expect(parseRow('| --- | --- |', 0, 2).isDelimiter).toBe(true)
    expect(parseRow('| :--: | ---: |', 0, 2).isDelimiter).toBe(true)
    expect(parseRow('| a | b |', 0, 1).isDelimiter).toBe(false)
  })

  it('смещения ячеек указывают на текст', () => {
    const doc = '| abc | de |'
    const row = parseRow(doc, 0, 1)
    expect(doc.slice(row.cells[0].from, row.cells[0].to)).toBe('abc')
    expect(doc.slice(row.cells[1].from, row.cells[1].to)).toBe('de')
  })
})

describe('выравнивание', () => {
  it('читает выравнивание из разделителя', () => {
    expect(alignOf('---')).toBe('default')
    expect(alignOf(':---')).toBe('left')
    expect(alignOf(':---:')).toBe('center')
    expect(alignOf('---:')).toBe('right')
  })

  it('пишет разделитель для выравнивания', () => {
    expect(delimiterFor('default')).toBe('---')
    expect(delimiterFor('left')).toBe(':---')
    expect(delimiterFor('center')).toBe(':---:')
    expect(delimiterFor('right')).toBe('---:')
  })

  it('переключает по кругу', () => {
    expect(nextAlign('default')).toBe('left')
    expect(nextAlign('left')).toBe('center')
    expect(nextAlign('center')).toBe('right')
    expect(nextAlign('right')).toBe('default')
  })
})

describe('tableAt', () => {
  it('находит таблицу по любой строке', () => {
    const state = makeState(TABLE)
    for (const line of [1, 2, 3]) {
      const table = tableAt(state, line)
      expect(table).not.toBeNull()
      expect(table?.columns).toBe(2)
      expect(table?.rows).toHaveLength(3)
    }
  })

  it('возвращает null для текста с чертами без разделителя', () => {
    expect(tableAt(makeState('a | b\nc | d'), 1)).toBeNull()
  })

  it('возвращает null для обычного текста', () => {
    expect(tableAt(makeState('просто текст'), 1)).toBeNull()
  })

  it('находит таблицу среди окружающего текста', () => {
    const doc = `до\n\n${TABLE}\n\nпосле`
    const table = tableAt(makeState(doc), 4)
    expect(table?.rows).toHaveLength(3)
    expect(table?.rows[0].cells.map(cell => cell.text)).toEqual(['a', 'b'])
  })

  it('читает выравнивания', () => {
    const doc = '| a | b |\n| :-- | --: |\n| 1 | 2 |'
    expect(tableAt(makeState(doc), 1)?.aligns).toEqual(['left', 'right'])
  })
})

describe('вставка строк', () => {
  it('вставляет строку ниже', () => {
    const result = apply(TABLE, insertRowBelow(makeState(TABLE, 0), 3))
    expect(result).toBe('| a | b |\n| --- | --- |\n| 1 | 2 |\n|  |  |')
  })

  it('вставляет строку выше', () => {
    const result = apply(TABLE, insertRowAbove(makeState(TABLE, 0), 3))
    expect(result).toBe('| a | b |\n| --- | --- |\n|  |  |\n| 1 | 2 |')
  })

  it('новая строка имеет столько же ячеек', () => {
    const doc = '| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |'
    const result = apply(doc, insertRowBelow(makeState(doc, 0), 3))
    expect(result.split('\n')[3]).toBe('|  |  |  |')
  })

  it('не вставляет строку в разделитель', () => {
    const spec = insertRowBelow(makeState(TABLE, 0), 2)
    // Разделитель — валидная строка таблицы, вставка идёт после него.
    expect(spec).not.toBeNull()
  })
})

describe('удаление строк', () => {
  it('удаляет строку данных', () => {
    const doc = '| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |'
    const result = apply(doc, deleteRow(makeState(doc, 0), 4))
    expect(result).toBe('| a | b |\n| --- | --- |\n| 1 | 2 |')
  })

  it('не удаляет разделитель', () => {
    expect(deleteRow(makeState(TABLE, 0), 2)).toBeNull()
  })

  it('не оставляет таблицу из одной строки', () => {
    const doc = '| a | b |\n| --- | --- |\n| 1 | 2 |'
    expect(deleteRow(makeState(doc, 0), 3)).toBeNull()
  })
})

describe('столбцы', () => {
  it('вставляет столбец справа', () => {
    const result = apply(TABLE, insertColumnRight(makeState(TABLE, 0), 1, 0))
    expect(result).toBe('| a |  | b |\n| --- | --- | --- |\n| 1 |  | 2 |')
  })

  it('вставляет столбец слева', () => {
    const result = apply(TABLE, insertColumnLeft(makeState(TABLE, 0), 1, 0))
    expect(result).toBe('|  | a | b |\n| --- | --- | --- |\n|  | 1 | 2 |')
  })

  it('удаляет столбец', () => {
    const result = apply(TABLE, deleteColumn(makeState(TABLE, 0), 1, 0))
    expect(result).toBe('| b |\n| --- |\n| 2 |')
  })

  it('не удаляет последний столбец', () => {
    const doc = '| a |\n| --- |\n| 1 |'
    expect(deleteColumn(makeState(doc, 0), 1, 0)).toBeNull()
  })

  it('сохраняет выравнивания соседних столбцов при вставке', () => {
    const doc = '| a | b |\n| :-- | --: |\n| 1 | 2 |'
    const result = apply(doc, insertColumnRight(makeState(doc, 0), 1, 0))
    expect(result.split('\n')[1]).toBe('| :--- | --- | ---: |')
  })
})

describe('выравнивание столбца', () => {
  it('ставит выравнивание по центру', () => {
    const result = apply(TABLE, setAlignment(makeState(TABLE, 0), 1, 0, 'center'))
    expect(result.split('\n')[1]).toBe('| :---: | --- |')
  })

  it('ставит выравнивание вправо', () => {
    const result = apply(TABLE, setAlignment(makeState(TABLE, 0), 1, 1, 'right'))
    expect(result.split('\n')[1]).toBe('| --- | ---: |')
  })
})

describe('columnAt', () => {
  it('считает столбец по курсору', () => {
    const doc = '| a | b |'
    expect(columnAt(makeState(doc, 2), 1)).toBe(0)
    expect(columnAt(makeState(doc, 6), 1)).toBe(1)
  })

  it('не считает крайнюю левую черту столбцом', () => {
    expect(columnAt(makeState('| a | b |', 0), 1)).toBe(0)
  })
})

describe('valuesOf', () => {
  it('дополняет недостающие ячейки', () => {
    const row = parseRow('| a |', 0, 1)
    expect(valuesOf(row, 3)).toEqual(['a', '', ''])
  })

  it('обрезает лишние', () => {
    const row = parseRow('| a | b | c |', 0, 1)
    expect(valuesOf(row, 2)).toEqual(['a', 'b'])
  })
})

describe('rowText', () => {
  it('собирает строку с пробелами по краям', () => {
    expect(rowText(['a', 'b'])).toBe('| a | b |')
    expect(rowText(['', ''])).toBe('|  |  |')
  })
})

describe('insertTableTemplate', () => {
  it('вставляет шаблон в пустой документ', () => {
    const result = apply('', insertTableTemplate(makeState('', 0)))
    expect(result).toBe('| a | b |\n| --- | --- |\n| 1 | 2 |')
  })

  it('вставляет шаблон новой строкой после текста', () => {
    const result = apply('текст', insertTableTemplate(makeState('текст', 5)))
    expect(result).toBe('текст\n| a | b |\n| --- | --- |\n| 1 | 2 |')
  })
})
