/** Вкладка под точкой сброса файла (FR-FILE-1). */

/**
 * Возвращает `data-tab-id` вкладки, оказавшейся под точкой, или `null`.
 *
 * Координаты — клиентские (CSS px): GTK отдаёт точку сброса в координатах
 * виджета WebView, а его левый верхний угол совпадает с началом страницы.
 */
export function tabIdAtPoint(
  x: number,
  y: number,
  root: Document = document
): number | null {
  const node = root.elementFromPoint(x, y)
  const element = node instanceof Element ? node.closest('[data-tab-id]') : null
  if (!element) return null
  const id = Number(element.getAttribute('data-tab-id'))
  return Number.isInteger(id) ? id : null
}
