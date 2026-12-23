/**
 * Диаграммы fenced-code (§4.1.3, §5.4 п.7): mermaid рисуется во фронтенде
 * ленивым чанком; результат кэшируется по `источник+тема`, чтобы повторный
 * показ не перезапускал рендер. Остальные языки (`flowchart`, `plantuml`,
 * `vega`, `vega-lite`) пока остаются подсвеченным кодом.
 *
 * Mermaid — самая тяжёлая зависимость (18 МБ dist): статический импорт
 * втянул бы её в стартовый чанк и сломал бюджет NFR-PERF-1 (§5.5).
 * Загрузка идёт при первом fence `mermaid` в видимой области.
 */
import { WidgetType } from '@codemirror/view'

export type DiagramLanguage = 'mermaid'

/** Языки, которые редактор умеет рисовать сейчас. */
export const RENDERABLE_DIAGRAMS: DiagramLanguage[] = ['mermaid']

export function isRenderableDiagram(lang: string): lang is DiagramLanguage {
  return (RENDERABLE_DIAGRAMS as string[]).includes(lang)
}

import type { Mermaid } from 'mermaid'

type MermaidModule = Mermaid

let mermaid: MermaidModule | null | undefined
let currentTheme: string | null = null

async function loadMermaid(theme: string): Promise<MermaidModule | null> {
  try {
    const module = await import('mermaid')
    module.default.initialize({ startOnLoad: false, theme: theme as 'dark' | 'default' })
    return module.default
  } catch {
    return null
  }
}

/** Перерисовать диаграммы при смене темы: кэш привязан к теме. */
export function setDiagramTheme(theme: string): void {
  if (currentTheme === theme) return
  currentTheme = theme
  if (mermaid) {
    mermaid.initialize({ startOnLoad: false, theme: theme as 'dark' | 'default' })
  }
  cache.clear()
}

function getMermaid(): MermaidModule | null | undefined {
  if (mermaid === undefined) {
    mermaid = null
    void loadMermaid(currentTheme ?? 'default').then(loaded => {
      const wasNull = mermaid === null
      mermaid = loaded
      if (wasNull && loaded) listeners.forEach(notify => notify())
    })
  }
  return mermaid
}

const listeners = new Set<() => void>()

/** Кэш «источник+тема» → SVG (§5.4 п.7, дисковый кэш не нужен в памяти сессии). */
const cache = new Map<string, string>()

export function diagramCacheKey(source: string, theme: string): string {
  return `${theme}:${source}`
}

/** Рендер mermaid в SVG-строку; ошибка разбора возвращается как текст. */
export async function renderMermaid(source: string, theme: string): Promise<string | null> {
  const key = diagramCacheKey(source, theme)
  const cached = cache.get(key)
  if (cached) return cached
  const module = getMermaid()
  if (!module) return null
  try {
    const { svg } = await module.render(`mtx-${hash(key)}`, source)
    cache.set(key, svg)
    return svg
  } catch (error) {
    return null
  }
}

/** Стабильный хэш строки для id отрендеренной диаграммы. */
export function hash(text: string): string {
  let result = 0
  for (let index = 0; index < text.length; index++) {
    result = (result * 31 + text.charCodeAt(index)) | 0
  }
  return (result >>> 0).toString(36)
}

/** Виджет: <img> из data:URI со встроенным SVG. */
export class DiagramWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly theme: string
  ) {
    super()
  }

  override eq(other: DiagramWidget): boolean {
    return other.source === this.source && other.theme === this.theme
  }

  override toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = 'cm-diagram'
    const cached = cache.get(diagramCacheKey(this.source, this.theme))
    if (cached) {
      this.mount(span, cached)
    } else {
      span.textContent = '```mermaid …'
      void renderMermaid(this.source, this.theme).then(svg => {
        if (svg) {
          span.textContent = ''
          this.mount(span, svg)
        }
      })
    }
    return span
  }

  private mount(span: HTMLElement, svg: string): void {
    const image = document.createElement('img')
    image.src = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
    image.alt = 'диаграмма'
    span.appendChild(image)
  }

  override ignoreEvent(): boolean {
    return false
  }
}
