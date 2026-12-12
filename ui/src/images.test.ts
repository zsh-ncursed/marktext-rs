import { beforeEach, describe, expect, it } from 'vitest'

import { resolveImageUrl, setDocumentPath } from './images'

/** Достаёт путь из `mtxfile://localhost/?p=...` в том виде, его увидит ядро. */
function target(url: string | null): string | null {
  if (!url) return null
  return new URL(url).searchParams.get('p')
}

describe('resolveImageUrl', () => {
  beforeEach(() => setDocumentPath(null))

  it('разрешает относительный путь относительно документа', () => {
    setDocumentPath('/home/osha/docs/note.md')
    expect(target(resolveImageUrl('./pic.png'))).toBe('/home/osha/docs/pic.png')
  })

  it('поднимается на уровень по ..', () => {
    setDocumentPath('/home/osha/docs/note.md')
    expect(target(resolveImageUrl('../images/pic.png'))).toBe('/home/osha/images/pic.png')
  })

  it('оставляет абсолютный путь', () => {
    setDocumentPath('/home/osha/docs/note.md')
    expect(target(resolveImageUrl('/tmp/pic.png'))).toBe('/tmp/pic.png')
  })

  it('работает с пробелами и кириллицей', () => {
    setDocumentPath('/home/osha/мои документы/note.md')
    expect(target(resolveImageUrl('схема 1.png'))).toBe('/home/osha/мои документы/схема 1.png')
  })

  it('без пути документа локальную картинку не показывает', () => {
    expect(resolveImageUrl('./pic.png')).toBeNull()
  })

  it('понимает file:// и angle-пути', () => {
    setDocumentPath('/docs/note.md')
    expect(target(resolveImageUrl('<file:///tmp/a%20b.png>'))).toBe('/tmp/a b.png')
  })

  it('отбрасывает query и fragment', () => {
    setDocumentPath('/docs/note.md')
    expect(target(resolveImageUrl('pic.png?raw=1#frag'))).toBe('/docs/pic.png')
  })

  it('сетевые и data-ссылки не трогает', () => {
    setDocumentPath('/docs/note.md')
    expect(resolveImageUrl('https://example.com/p.png')).toBeNull()
    expect(resolveImageUrl('data:image/png;base64,AAAA')).toBeNull()
    expect(resolveImageUrl('//example.com/p.png')).toBeNull()
  })

  it('уже готовый mtxfile URL возвращает как есть', () => {
    const url = 'mtxfile://localhost/?p=%2Ftmp%2Fpic.png'
    expect(resolveImageUrl(url)).toBe(url)
  })

  it('отбрасывает суффикс ресайза из пути', () => {
    setDocumentPath('/docs/note.md')
    expect(target(resolveImageUrl('./pic.png =300x200'))).toBe('/docs/pic.png')
  })
})
