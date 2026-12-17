/**
 * Позиционирование выпадающих меню (контекстные меню вкладки, дерева и
 * редактора, «Недавние»): меню с `position: fixed` ставится в точку вызова,
 * не выходя за границы окна.
 *
 * Чистая функция: геометрия передаётся снаружи, поэтому проверяется без DOM.
 */

/** Отступы от краёв окна: горизонтальный/вертикальный поля в px. */
const EDGE_MARGIN = 4
const VIEWPORT_GAP = 6

/** Точка показа меню: не дальше запрошенной точки, но и не за край окна. */
export function clampMenuPoint(
  x: number,
  y: number,
  viewportW: number,
  viewportH: number,
  menuW: number,
  menuH: number
): { left: number; top: number } {
  const left = Math.max(
    EDGE_MARGIN,
    Math.min(x, viewportW - menuW - VIEWPORT_GAP)
  )
  const top = Math.max(
    EDGE_MARGIN,
    Math.min(y, viewportH - menuH - VIEWPORT_GAP)
  )
  return { left, top }
}
