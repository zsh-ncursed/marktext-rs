import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import type { Extension } from '@codemirror/state'

/** Кнопки context toolbar: идентификатор совпадает с командами меню. */
export const FORMAT_TOOLBAR_COMMANDS = [
  { id: 'format.bold', label: 'B', title: 'Жирный' },
  { id: 'format.italic', label: 'I', title: 'Курсив' },
  { id: 'format.underline', label: 'U', title: 'Подчёркнутый' },
  { id: 'format.strike', label: 'S', title: 'Зачёркнутый' },
  { id: 'format.highlight', label: 'H', title: 'Выделение' },
  { id: 'format.code', label: '<>', title: 'Код' },
  { id: 'format.math', label: 'ƒ', title: 'Формула' },
  { id: 'format.superscript', label: 'x²', title: 'Верхний индекс' },
  { id: 'format.subscript', label: 'x₂', title: 'Нижний индекс' },
  { id: 'format.link', label: 'Link', title: 'Ссылка' },
  { id: 'format.image', label: 'Image', title: 'Картинка' }
] as const

export interface ToolbarRect {
  left: number
  top: number
  right: number
  bottom: number
}

export interface ViewportSize {
  width: number
  height: number
}

/** Позиция панели над выделением с удержанием внутри окна. */
export function toolbarPosition(
  start: ToolbarRect,
  end: ToolbarRect,
  size: ToolbarRect,
  viewport: ViewportSize
): { left: number; top: number } {
  const margin = 8
  const center = (start.left + end.right) / 2
  const left = Math.min(
    Math.max(margin, center - size.right / 2),
    Math.max(margin, viewport.width - size.right - margin)
  )
  const above = start.top - size.bottom - margin
  const top = above >= margin
    ? above
    : Math.min(Math.max(margin, end.bottom + margin), Math.max(margin, viewport.height - size.bottom - margin))
  return { left, top }
}

function dispatch(id: string): void {
  window.dispatchEvent(new CustomEvent<string>('marktext:command', { detail: id }))
}

/** Панель форматирования появляется при выделении текста в редакторе. */
export function formatToolbar(): Extension {
  return ViewPlugin.fromClass(
    class {
      private readonly element: HTMLElement
      private readonly onKeyDown = (event: KeyboardEvent): void => {
        if (event.key === 'Escape') this.element.hidden = true
      }

      constructor(view: EditorView) {
        const element = document.createElement('div')
        element.id = 'format-toolbar'
        element.setAttribute('role', 'toolbar')
        element.setAttribute('aria-label', 'Форматирование')
        element.hidden = true

        for (const command of FORMAT_TOOLBAR_COMMANDS) {
          const button = document.createElement('button')
          button.type = 'button'
          button.textContent = command.label
          button.title = command.title
          button.setAttribute('aria-label', command.title)
          button.addEventListener('mousedown', event => event.preventDefault())
          button.addEventListener('click', () => dispatch(command.id))
          element.append(button)
        }

        document.body.append(element)
        this.element = element
        window.addEventListener('keydown', this.onKeyDown)
        this.place(view)
      }

      update(update: ViewUpdate): void {
        if (
          update.selectionSet ||
          update.docChanged ||
          update.focusChanged ||
          update.viewportChanged ||
          update.geometryChanged
        ) {
          this.place(update.view)
        }
      }

      destroy(): void {
        window.removeEventListener('keydown', this.onKeyDown)
        this.element.remove()
      }

      private place(view: EditorView): void {
        const { from, to } = view.state.selection.main
        if (!view.hasFocus || from === to) {
          this.element.hidden = true
          return
        }

        const start = view.coordsAtPos(from)
        const end = view.coordsAtPos(to)
        if (!start || !end) {
          this.element.hidden = true
          return
        }

        this.element.hidden = false
        const width = this.element.offsetWidth
        const height = this.element.offsetHeight
        const point = toolbarPosition(
          { left: start.left, top: start.top, right: 0, bottom: 0 },
          { left: 0, top: 0, right: end.right, bottom: end.bottom },
          { left: 0, top: 0, right: width, bottom: height },
          { width: window.innerWidth, height: window.innerHeight }
        )
        this.element.style.left = `${point.left}px`
        this.element.style.top = `${point.top}px`
      }
    }
  )
}
