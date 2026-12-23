// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'

import {
  DiagramWidget,
  diagramCacheKey,
  hash,
  isRenderableDiagram
} from './diagrams'

describe('диаграммы §4.1.3', () => {
  it('isRenderableDiagram знает mermaid', () => {
    expect(isRenderableDiagram('mermaid')).toBe(true)
    expect(isRenderableDiagram('Mermaid')).toBe(false)
    expect(isRenderableDiagram('python')).toBe(false)
  })

  it('ключ кэша зависит от источника и темы', () => {
    expect(diagramCacheKey('a', 'dark')).toBe('dark:a')
    expect(diagramCacheKey('a', 'dark')).not.toBe(diagramCacheKey('b', 'dark'))
  })

  it('hash стабилен и различает строки', () => {
    expect(hash('abc')).toBe(hash('abc'))
    expect(hash('abc')).not.toBe(hash('abd'))
  })

  it('виджет равен по источнику и теме', () => {
    const a = new DiagramWidget('graph TD', 'dark')
    const b = new DiagramWidget('graph TD', 'dark')
    const c = new DiagramWidget('graph LR', 'dark')
    expect(a.eq(b)).toBe(true)
    expect(a.eq(c)).toBe(false)
  })

  it('до загрузки mermaid виджет показывает заглушку', () => {
    const dom = new DiagramWidget('graph TD', 'default').toDOM()
    expect(dom.className).toContain('cm-diagram')
    expect(dom.textContent).toContain('mermaid')
  })
})
