/**
 * Режимы просмотра (§4.3): только чтение, focus и typewriter.
 *
 * Все три — расширения CodeMirror, которые подключаются отдельными
 * `Compartment` на вкладку: переключение не пересоздаёт состояние, поэтому
 * курсор и позиция прокрутки сохраняются.
 *
 * - **Read-only**: `EditorState.readOnly` + `EditorView.editable(false)` —
 *   ввод и команды правки блокируются, навигация и выделение работают;
 * - **Focus mode**: строки вне активного абзаца приглушаются классом
 *   `cm-focus-dim`; активный абзац — блок непустых строк вокруг курсора;
 * - **Typewriter mode**: курсор удерживается по центру экрана при вводе и
 *   перемещении.
 */
import { EditorState, type Extension } from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate
} from '@codemirror/view'

/** Режим открытия документа из настройки `defaultOpenMode`. */
export type OpenMode = 'edit' | 'read'

/** Нормализует значение настройки: всё, кроме `read`, — режим правки. */
export function normalizeOpenMode(value: unknown): OpenMode {
  return value === 'read' ? 'read' : 'edit'
}

/** Расширения только чтения: ввод заблокирован, навигация и выделение — нет. */
export function readOnlyExtension(enabled: boolean): Extension[] {
  if (!enabled) return []
  return [EditorState.readOnly.of(true), EditorView.editable.of(false)]
}

/**
 * Границы активного абзаца: блок непустых строк вокруг строки курсора.
 * Возвращает номера строк (1-based), включительно.
 */
export function activeBlockLines(
  doc: { lines: number; line(n: number): { text: string } },
  cursorLine: number
): [number, number] {
  // Пустая строка — блок из неё одной: она разделитель абзацев, а не их часть.
  if (doc.line(cursorLine).text.trim().length === 0) return [cursorLine, cursorLine]

  let first = cursorLine
  while (first > 1 && doc.line(first - 1).text.trim().length > 0) first -= 1
  let last = cursorLine
  while (last < doc.lines && doc.line(last + 1).text.trim().length > 0) last += 1
  return [first, last]
}

/** Декорации focus-режима: приглушает строки вне активного абзаца. */
export function buildFocusDecorations(view: EditorView): DecorationSet {
  const { doc, selection } = view.state
  const cursorLine = doc.lineAt(selection.main.head).number
  const [first, last] = activeBlockLines(doc, cursorLine)

  const ranges = []
  const start = doc.lineAt(view.viewport.from).number
  const end = doc.lineAt(view.viewport.to).number
  for (let number = start; number <= end; number++) {
    if (number >= first && number <= last) continue
    const line = doc.line(number)
    ranges.push(Decoration.line({ class: 'cm-focus-dim' }).range(line.from))
  }
  return Decoration.set(ranges, true)
}

/** Плагин focus-режима. */
export function focusModeExtension(): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet

      constructor(view: EditorView) {
        this.decorations = buildFocusDecorations(view)
      }

      update(update: ViewUpdate) {
        if (update.docChanged || update.selectionSet || update.viewportChanged) {
          this.decorations = buildFocusDecorations(update.view)
        }
      }
    },
    { decorations: plugin => plugin.decorations }
  )
}

/**
 * Целевой `scrollTop` для typewriter-режима: строка курсора по центру
 * видимой области. Чистая функция — геометрия передаётся снаружи, поэтому
 * её можно проверить без редактора.
 */
export function typewriterTarget(
  blockTop: number,
  blockHeight: number,
  clientHeight: number,
  scrollHeight: number
): number {
  const centered = blockTop - (clientHeight - blockHeight) / 2
  const max = Math.max(0, scrollHeight - clientHeight)
  return Math.min(max, Math.max(0, centered))
}

/** Удерживает курсор по центру экрана при вводе и перемещении. */
export function centerCursor(view: EditorView): void {
  const head = view.state.selection.main.head
  const block = view.lineBlockAt(head)
  const scroller = view.scrollDOM
  const target = typewriterTarget(
    block.top,
    block.height,
    scroller.clientHeight,
    scroller.scrollHeight
  )
  if (Math.abs(scroller.scrollTop - target) > 1) scroller.scrollTop = target
}

/** Расширение typewriter-режима. */
export function typewriterExtension(): Extension {
  return EditorView.updateListener.of(update => {
    if (update.docChanged || update.selectionSet) centerCursor(update.view)
  })
}

/** Состояние режимов вкладки (§4.3). */
export interface ViewModes {
  readOnly: boolean
  focus: boolean
  typewriter: boolean
}

export const DEFAULT_MODES: ViewModes = { readOnly: false, focus: false, typewriter: false }

/** Расширения для набора режимов; пересобираются при переключении. */
export function modesExtension(modes: ViewModes): Extension[] {
  return [
    ...readOnlyExtension(modes.readOnly),
    ...(modes.focus ? [focusModeExtension()] : []),
    ...(modes.typewriter ? [typewriterExtension()] : [])
  ]
}
