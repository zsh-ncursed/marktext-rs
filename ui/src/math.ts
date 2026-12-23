/**
 * Математика в редакторе (§4.1.3): `$…$`, `$$…$$`, `\[…\]`, `\(…\)` и fenced
 * `$$`/```math рисуются KaTeX виджетами CodeMirror, исходник в буфере не
 * меняется — правка всегда идёт по Markdown-тексту.
 *
 * KaTeX — тяжёлая зависимость, поэтому грузится динамическим импортом при
 * первом найденном фрагменте и один раз держится в памяти. Статический
 * импорт невозможен: он втянул бы KaTeX (~270 КБ gzip + шрифты) в стартовый
 * чанк редактора и сломал бюджет NFR-PERF-1 (§5.5: тяжёлые модули —
 * ленивые чанки). До загрузки (или при ошибке разбора) остаётся видна
 * исходная разметка.
 *
 * Синтаксическое дерево lezer эти формы не разбирает, поэтому диапазоны
 * ищутся регуляркой по видимой области — стоимость пропорциональна видимой
 * части документа, как у остальных декораций (см. wysiwyg.ts).
 */
import { ViewPlugin, WidgetType, type DecorationSet, Decoration, EditorView, type ViewUpdate } from '@codemirror/view'
// Стили и шрифты KaTeX нужны только вместе с самим модулем: vite положит их
// в чанк `math`, поэтому это не грузится на старте приложения.
import 'katex/dist/katex.min.css'
import { StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state'
import type { render as RenderMath } from 'katex'

type Render = typeof RenderMath

/** Загруженный рендерер; `undefined` — ещё грузится, `null` — загрузка не удалась. */
let renderer: Render | null | undefined

async function loadRenderer(): Promise<Render | null> {
  try {
    const module = await import('katex')
    return module.render
  } catch {
    return null
  }
}

function getRenderer(): Render | null | undefined {
  if (renderer === undefined) {
    renderer = null
    void loadRenderer().then(loaded => {
      const wasNull = renderer === null
      renderer = loaded
      // Первый вызов всегда был «грузится»: перерисовать найденную математику.
      if (wasNull && loaded) listeners.forEach(notify => notify())
    })
  }
  return renderer
}

const listeners = new Set<() => void>()

/** Перерисовать виджеты, когда KaTeX догрузится. */
function onRendererReady(notify: () => void): void {
  listeners.add(notify)
}

/** Результат разбора одного фрагмента: диапазон в документе и TeX-текст. */
export interface MathFragment {
  from: number
  to: number
  /** TeX без ограничителей. */
  tex: string
  /** `display` — формула отдельным блоком, `inline` — в строке. */
  style: 'inline' | 'display'
}

/** Ограничители: самая длинная пара первой, чтобы `$$` не съелся `$`. */
const INLINE_PATTERNS: { re: RegExp; style: 'inline' | 'display' }[] = [
  // $$…$$ в строке — display-формула (comrak даёт data-math-style=display).
  { re: /\$\$([^$\n]+?)\$\$/g, style: 'display' },
  // $…$ — inline. `\$` не открывает формулу.
  { re: /(?<!\\)\$(?!\s)((?:\\.|[^$\n\\])+?)(?<!\\)\$/g, style: 'inline' },
  // \[…\] — display, \(…\) — inline.
  { re: /\\\[([^\\\n]+(?:\\\n[^\\\n]+)*)\\\]/g, style: 'display' },
  { re: /\\\(([^()\\\n]+)\\\)/g, style: 'inline' }
]

/**
 * Находит математические фрагменты в диапазоне `from..to`.
 * Пересечения отбрасываются: `$a $$b$$ c$` разбирается по внешним `$$`.
 */
export function findMath(docText: string, from: number, to: number): MathFragment[] {
  const found: MathFragment[] = []
  for (const { re, style } of INLINE_PATTERNS) {
    re.lastIndex = 0
    for (let match = re.exec(docText); match; match = re.exec(docText)) {
      const start = from + match.index
      const end = start + match[0].length
      if (start >= to) break
      if (end <= from) continue
      // Текст внутри fenced-блока `$$ … $$` (многострочный) не трогаем: он
      // уже покрыт отдельной формой `block` ниже.
      found.push({ from: start, to: end, tex: match[1], style })
    }
  }
  // Пересечения: оставляем самый ранний диапазон, перекрывающий место.
  found.sort((a, b) => a.from - b.from || b.to - a.to)
  const kept: MathFragment[] = []
  let lastTo = -1
  for (const item of found) {
    if (item.from < lastTo) continue
    kept.push(item)
    lastTo = item.to
  }
  return kept
}

/** Виджет с отрендеренной формулой; при отсутствии рендера — исходный TeX. */
export class MathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly displayMode: boolean
  ) {
    super()
  }

  override eq(other: MathWidget): boolean {
    return other.tex === this.tex && other.displayMode === this.displayMode
  }

  override toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = this.displayMode ? 'cm-math cm-math-display' : 'cm-math cm-math-inline'
    const render = getRenderer()
    if (render) {
      try {
        render(this.tex, span, { displayMode: this.displayMode, throwOnError: false })
      } catch {
        span.textContent = this.tex
      }
    } else {
      span.textContent = this.tex
      onRendererReady(() => span.dispatchEvent(new CustomEvent('mtx-math-ready')))
    }
    return span
  }

  override ignoreEvent(): boolean {
    return false
  }
}

/** Декорация-виджет на диапазон фрагмента. */
export function mathDecoration(fragment: MathFragment): Decoration {
  return Decoration.replace({
    widget: new MathWidget(fragment.tex, fragment.style === 'display'),
    block: fragment.style === 'display' && fragment.tex.includes('\n')
  })
}

/** Эффект: включить/выключить рендер математики (настройка `texMathDollars`). */
export const setMathEnabled = StateEffect.define<boolean>()

const enabledField = StateField.define<boolean>({
  create: () => true,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setMathEnabled)) return effect.value
    }
    return value
  }
})

const mathPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet

    constructor(view: EditorView) {
      this.decorations = build(view)
    }

    update(update: ViewUpdate) {
      if (!update.view.state.field(enabledField, false)) {
        this.decorations = Decoration.none
        return
      }
      // Смена флага или обычные события пересобирают набор.
      const toggled = update.transactions.some(transaction =>
        transaction.effects.some(effect => effect.is(setMathEnabled))
      )
      if (toggled || update.docChanged || update.selectionSet || update.viewportChanged) {
        this.decorations = build(update.view)
      }
    }
  },
  { decorations: plugin => plugin.decorations }
)

/**
 * Плагин: рисует математику вне строк с курсором — там остаётся исходник,
 * как у картинок и остальных маркеров (правка через исходную разметку).
 * Переключается эффектом `setMathEnabled` без пересоздания состояния.
 */
export function mathRendering(): Extension {
  return [enabledField, mathPlugin]
}

function build(view: EditorView): DecorationSet {
  const { state } = view
  const cursorLine = state.doc.lineAt(state.selection.main.head).number
  const from = view.viewport.from
  const to = view.viewport.to
  const text = state.doc.sliceString(from, to)
  const ranges = findMath(text, from, to)
    .filter(item => state.doc.lineAt(item.from).number !== cursorLine)
    .map(fragment => mathDecoration(fragment).range(fragment.from, fragment.to))
  return Decoration.set(ranges, true)
}

/** Смещение курсора: клик по формуле открывает исходник под ней. */
export function mathAt(state: EditorState, pos: number): MathFragment | null {
  const text = state.doc.sliceString(0, state.doc.length)
  return findMath(text, 0, state.doc.length).find(item => item.from <= pos && pos <= item.to) ?? null
}
