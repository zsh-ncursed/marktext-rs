import { describe, expect, it } from 'vitest'

import { flattenCatalog, matchScore, moveSelection, rankItems, type PaletteItem } from './palette'

const item = (id: string, title: string, shortcut: string | null = null, group = 'Правка'): PaletteItem => ({
  id,
  title,
  shortcut,
  group
})

const CATALOG: PaletteItem[] = [
  item('edit.copy', 'Копировать', 'Ctrl+C'),
  item('edit.cut', 'Вырезать', 'Ctrl+X'),
  item('format.bold', 'Жирный', 'Ctrl+B', 'Форматирование'),
  item('format.italic', 'Курсив', 'Ctrl+I', 'Форматирование'),
  item('tabs.new', 'Новая вкладка', 'Ctrl+T', 'Файл')
]

describe('matchScore', () => {
  it('пустой запрос совпадает со всем', () => {
    expect(matchScore('Жирный', '')).toBe(0)
  })

  it('совпадение с начала слова весит больше, чем в середине', () => {
    const prefix = matchScore('Жирный', 'жир')!
    const inner = matchScore('Подчёркнутый', 'чёр')!
    expect(prefix).toBeGreaterThan(inner)
  })

  it('не зависит от регистра и работает с кириллицей', () => {
    expect(matchScore('Жирный', 'ЖИР')).not.toBeNull()
    expect(matchScore('копировать', 'Коп')).not.toBeNull()
  })

  it('находит по подпоследовательности', () => {
    expect(matchScore('Копировать', 'кпрт')).not.toBeNull()
  })

  it('возвращает null, если символов не хватает', () => {
    expect(matchScore('Жирный', 'жирнйй')).toBeNull()
    expect(matchScore('Жирный', 'жх')).toBeNull()
  })
})

describe('rankItems', () => {
  it('без запроса отдаёт каталог целиком и в исходном порядке', () => {
    const ranked = rankItems(CATALOG, '')
    expect(ranked.map(entry => entry.id)).toEqual(CATALOG.map(entry => entry.id))
  })

  it('ставит точное совпадение с началом подписи первым', () => {
    const ranked = rankItems(CATALOG, 'жир')
    expect(ranked[0].id).toBe('format.bold')
    expect(ranked).toHaveLength(1)
  })

  it('находит команду по латинскому идентификатору', () => {
    const ranked = rankItems(CATALOG, 'cut')
    expect(ranked[0].id).toBe('edit.cut')
  })

  it('не находит ничего — пустой список', () => {
    expect(rankItems(CATALOG, 'зебра')).toEqual([])
  })

  it('при равных оценках короче подпись идёт раньше', () => {
    const ranked = rankItems([item('a.one', 'Копия'), item('a.two', 'Копировать')], 'копи')
    expect(ranked.map(entry => entry.id)).toEqual(['a.one', 'a.two'])
  })

  it('обрезка запроса не мешает', () => {
    expect(rankItems(CATALOG, '  жир  ')[0].id).toBe('format.bold')
  })
})

describe('moveSelection', () => {
  it('идёт по кругу в обе стороны', () => {
    expect(moveSelection(0, 1, 3)).toBe(1)
    expect(moveSelection(2, 1, 3)).toBe(0)
    expect(moveSelection(0, -1, 3)).toBe(2)
  })

  it('из пустого выделения попадает в начало или в конец', () => {
    expect(moveSelection(-1, 1, 3)).toBe(0)
    expect(moveSelection(-1, -1, 3)).toBe(2)
  })

  it('для пустого списка возвращает -1', () => {
    expect(moveSelection(0, 1, 0)).toBe(-1)
  })
})

describe('flattenCatalog', () => {
  it('разворачивает группы в плоский список с названием группы', () => {
    const items = flattenCatalog({
      groups: [
        { title: 'Файл', items: [{ id: 'tabs.new', title: 'Новая вкладка', shortcut: 'Ctrl+T' }] },
        { title: 'Тема', items: [{ id: 'theme.dark', title: 'Тёмная', shortcut: null }] }
      ]
    })
    expect(items).toEqual([
      { id: 'tabs.new', title: 'Новая вкладка', shortcut: 'Ctrl+T', group: 'Файл' },
      { id: 'theme.dark', title: 'Тёмная', shortcut: null, group: 'Тема' }
    ])
  })

  it('пропускает битые пункты, а не падает', () => {
    const items = flattenCatalog({
      groups: [
        { title: 'Файл', items: [{ id: '', title: 'пусто' }, { id: 'ok', title: 'Годная' }, null, 42] },
        { items: 'не массив' },
        null
      ]
    })
    expect(items).toEqual([{ id: 'ok', title: 'Годная', shortcut: null, group: 'Файл' }])
  })

  it('на неожиданный ответ возвращает пустой список', () => {
    expect(flattenCatalog(null)).toEqual([])
    expect(flattenCatalog({})).toEqual([])
    expect(flattenCatalog('строка')).toEqual([])
  })
})
