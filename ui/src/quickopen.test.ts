import { describe, expect, it } from 'vitest'

import { baseName, dirName, parseFiles, quickCandidates, rankCandidates, rankFiles, resolveQuickPath, scorePath } from './quickopen'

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

describe('quickCandidates', () => {
  const project = ['docs/note.md', 'src/notes.ts', 'README.md']
  const recent = [
    '/home/user/docs/note.md',
    '/home/user/scratch/idea.md',
    '/home/user/scratch/idea.md'
  ]

  it('without a project root returns only recent documents', () => {
    expect(quickCandidates([], recent, null)).toEqual([
      { path: '/home/user/docs/note.md', recent: true },
      { path: '/home/user/scratch/idea.md', recent: true }
    ])
  })

  it('lists project files first, then recent files outside the root', () => {
    const candidates = quickCandidates(project, ['/home/user/scratch/idea.md'], '/home/user/proj')
    expect(candidates.slice(0, 3).every(c => !c.recent)).toBe(true)
    expect(candidates.slice(3)).toEqual([
      { path: '/home/user/scratch/idea.md', recent: true }
    ])
  })

  it('keeps several recent files outside the root', () => {
    const candidates = quickCandidates([], ['/a/one.md', '/b/two.md'], '/home/user/proj')
    expect(candidates).toEqual([
      { path: '/a/one.md', recent: true },
      { path: '/b/two.md', recent: true }
    ])
  })

  it('drops recent files already inside the project root', () => {
    const candidates = quickCandidates(project, ['/home/user/proj/docs/note.md'], '/home/user/proj')
    expect(candidates).toEqual(project.map(path => ({ path, recent: false })))
  })

  it('deduplicates recent files', () => {
    const candidates = quickCandidates([], ['a.md', 'a.md'], null)
    expect(candidates).toHaveLength(1)
  })
})

describe('resolveQuickPath', () => {
  it('passes absolute paths through untouched', () => {
    expect(resolveQuickPath('/root', '/etc/hosts')).toBe('/etc/hosts')
    expect(resolveQuickPath(null, '/etc/hosts')).toBe('/etc/hosts')
  })

  it('joins a relative path to the project root', () => {
    expect(resolveQuickPath('/home/user/proj', 'docs/note.md')).toBe('/home/user/proj/docs/note.md')
    expect(resolveQuickPath('/home/user/proj/', 'docs/note.md')).toBe('/home/user/proj/docs/note.md')
  })

  it('cannot open a relative path without a root', () => {
    expect(resolveQuickPath(null, 'docs/note.md')).toBeNull()
  })
})

describe('rankCandidates', () => {
  const candidates = [
    { path: 'docs/note.md', recent: false },
    { path: 'docs/old-note.md', recent: false },
    { path: '/home/user/scratch/note.md', recent: true }
  ]

  it('ranks by path and keeps the recent flag', () => {
    const ranked = rankCandidates(candidates, 'note.md')
    // Оба файла с точным именем note.md обгоняют подстроковое совпадение.
    expect(ranked[0].path.endsWith('note.md')).toBe(true)
    expect(ranked[1].path.endsWith('note.md')).toBe(true)
    expect(ranked.map(c => c.path)).toContain('docs/old-note.md')
    expect(ranked.find(c => c.path === 'docs/note.md')).toEqual({ path: 'docs/note.md', recent: false })
    expect(ranked.find(c => c.path === '/home/user/scratch/note.md')).toEqual({
      path: '/home/user/scratch/note.md',
      recent: true
    })
  })

  it('respects the limit', () => {
    expect(rankCandidates(candidates, '', 1)).toHaveLength(1)
  })

  it('returns nothing for an impossible query', () => {
    expect(rankCandidates(candidates, 'zzz')).toEqual([])
  })
})
