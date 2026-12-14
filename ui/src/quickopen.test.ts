import { describe, expect, it } from 'vitest'

import { baseName, dirName, parseFiles, rankFiles, scorePath } from './quickopen'

describe('parseFiles', () => {
  it('keeps only non-empty strings', () => {
    expect(parseFiles({ files: ['a.md', 3, '', null, 'b.md'] })).toEqual(['a.md', 'b.md'])
  })

  it('tolerates a broken reply', () => {
    expect(parseFiles(null)).toEqual([])
    expect(parseFiles({})).toEqual([])
    expect(parseFiles({ files: 'nope' })).toEqual([])
  })
})

describe('path parts', () => {
  it('splits file name and directory', () => {
    expect(baseName('docs/note.md')).toBe('note.md')
    expect(baseName('note.md')).toBe('note.md')
    expect(dirName('docs/note.md')).toBe('docs')
    expect(dirName('note.md')).toBe('')
  })
})

describe('scorePath', () => {
  it('prefers an exact file name', () => {
    const exact = scorePath('docs/note.md', 'note.md')!
    const prefix = scorePath('docs/note.md.bak', 'note.md')!
    const anywhere = scorePath('docs/old-note.md', 'note.md')!
    expect(exact).toBeGreaterThan(prefix)
    expect(prefix).toBeGreaterThan(anywhere)
  })

  it('falls back to the whole path', () => {
    const inPath = scorePath('projects/2026/note.md', 'projects')!
    expect(inPath).toBeGreaterThan(0)
    expect(scorePath('docs/note.md', 'projects')).toBeNull()
  })

  it('matches a subsequence in order', () => {
    expect(scorePath('docs/note.md', 'dnm')).not.toBeNull()
    expect(scorePath('docs/note.md', 'mnd')).toBeNull()
  })

  it('is case insensitive', () => {
    expect(scorePath('Docs/NOTE.MD', 'note')).not.toBeNull()
  })
})

describe('rankFiles', () => {
  const files = ['docs/note.md', 'docs/old-note.md', 'src/notes.ts', 'README.md']

  it('puts the closest match first', () => {
    expect(rankFiles(files, 'note.md')[0]).toBe('docs/note.md')
  })

  it('returns everything for an empty query', () => {
    expect(rankFiles(files, '')).toHaveLength(4)
  })

  it('respects the limit', () => {
    expect(rankFiles(files, '', 2)).toHaveLength(2)
  })

  it('returns nothing for an impossible query', () => {
    expect(rankFiles(files, 'zzz')).toEqual([])
  })
})
