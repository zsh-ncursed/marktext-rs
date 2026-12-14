import { describe, expect, it } from 'vitest'

import {
  absolutePath,
  ancestorsOf,
  parentOf,
  parseEntries,
  visibleRows,
  type TreeEntry
} from './tree'

const dir = (path: string): TreeEntry => ({ name: path.split('/').pop() ?? path, path, dir: true })
const file = (path: string): TreeEntry => ({ name: path.split('/').pop() ?? path, path, dir: false })

const tree = (entries: Record<string, TreeEntry[]>): Map<string, TreeEntry[]> =>
  new Map(Object.entries(entries))

describe('parseEntries', () => {
  it('разбирает записи каталога', () => {
    const entries = parseEntries({
      entries: [
        { name: 'docs', path: 'docs', dir: true },
        { name: 'readme.md', path: 'readme.md', dir: false }
      ]
    })
    expect(entries).toEqual([
      { name: 'docs', path: 'docs', dir: true },
      { name: 'readme.md', path: 'readme.md', dir: false }
    ])
  })

  it('отбрасывает записи без имени или пути', () => {
    const entries = parseEntries({
      entries: [{ name: '', path: '', dir: true }, { path: 'a.md' }, { name: 'b.md' }, null, 42]
    })
    expect(entries).toEqual([])
  })

  it('не падает на чужом ответе', () => {
    expect(parseEntries(null)).toEqual([])
    expect(parseEntries({})).toEqual([])
    expect(parseEntries({ entries: 'нет' })).toEqual([])
  })

  it('признак каталога строгий: только `true`', () => {
    expect(parseEntries({ entries: [{ name: 'a', path: 'a', dir: 'yes' }] })).toEqual([
      { name: 'a', path: 'a', dir: false }
    ])
  })
})

describe('absolutePath', () => {
  it('склеивает корень и относительный путь', () => {
    expect(absolutePath('/home/user/notes', 'docs/a.md')).toBe('/home/user/notes/docs/a.md')
  })

  it('не удваивает косую черту', () => {
    expect(absolutePath('/home/user/notes/', 'a.md')).toBe('/home/user/notes/a.md')
  })

  it('пустой путь — сам корень', () => {
    expect(absolutePath('/home/user/notes', '')).toBe('/home/user/notes')
  })
})

describe('visibleRows', () => {
  it('показывает только корень, пока ничего не раскрыто', () => {
    const rows = visibleRows(tree({ '': [dir('docs'), file('readme.md')] }), new Set())
    expect(rows).toEqual([
      { entry: dir('docs'), depth: 0 },
      { entry: file('readme.md'), depth: 0 }
    ])
  })

  it('вкладывает содержимое раскрытого каталога', () => {
    const rows = visibleRows(
      tree({
        '': [dir('docs'), file('readme.md')],
        docs: [file('docs/a.md')]
      }),
      new Set(['docs'])
    )
    expect(rows).toEqual([
      { entry: dir('docs'), depth: 0 },
      { entry: file('docs/a.md'), depth: 1 },
      { entry: file('readme.md'), depth: 0 }
    ])
  })

  it('раскрытый, но ещё не загруженный каталог строк не даёт', () => {
    const rows = visibleRows(tree({ '': [dir('docs')] }), new Set(['docs']))
    expect(rows).toEqual([{ entry: dir('docs'), depth: 0 }])
  })

  it('раскрывает несколько уровней подряд', () => {
    const rows = visibleRows(
      tree({
        '': [dir('a')],
        a: [dir('a/b')],
        'a/b': [file('a/b/c.md')]
      }),
      new Set(['a', 'a/b'])
    )
    expect(rows.map(row => [row.entry.path, row.depth])).toEqual([
      ['a', 0],
      ['a/b', 1],
      ['a/b/c.md', 2]
    ])
  })

  it('нераскрытый промежуточный каталог обрывает ветку', () => {
    const rows = visibleRows(
      tree({
        '': [dir('a')],
        a: [dir('a/b')],
        'a/b': [file('a/b/c.md')]
      }),
      new Set(['a/b'])
    )
    expect(rows.map(row => row.entry.path)).toEqual(['a'])
  })
})

describe('путь к файлу', () => {
  it('родитель файла из корня — `null`', () => {
    expect(parentOf('readme.md')).toBeNull()
    expect(parentOf('docs/readme.md')).toBe('docs')
    expect(parentOf('a/b/c.md')).toBe('a/b')
  })

  it('предки перечисляются от корня к листу', () => {
    expect(ancestorsOf('a/b/c.md')).toEqual(['a', 'a/b'])
    expect(ancestorsOf('readme.md')).toEqual([])
    expect(ancestorsOf('a/readme.md')).toEqual(['a'])
  })
})
