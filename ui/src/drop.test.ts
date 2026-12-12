// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'

import { tabIdAtPoint } from './drop'

/** jsdom не считает раскладку: подменяем попадание по точке. */
function withHit(target: Element | null, run: () => void): void {
  const original = document.elementFromPoint
  document.elementFromPoint = () => target
  try {
    run()
  } finally {
    document.elementFromPoint = original
  }
}

function tabElement(id: number): HTMLElement {
  const tab = document.createElement('div')
  tab.className = 'tab'
  tab.dataset.tabId = String(id)
  const label = document.createElement('span')
  label.textContent = 'заметка.md'
  tab.append(label)
  document.body.append(tab)
  return tab
}

describe('tabIdAtPoint', () => {
  it('находит вкладку по вложенному узлу', () => {
    const tab = tabElement(7)
    const label = tab.firstElementChild as Element
    withHit(label, () => {
      expect(tabIdAtPoint(120, 40)).toBe(7)
    })
    tab.remove()
  })

  it('возвращает null вне вкладок', () => {
    const editor = document.createElement('div')
    document.body.append(editor)
    withHit(editor, () => {
      expect(tabIdAtPoint(120, 400)).toBeNull()
    })
    editor.remove()
  })

  it('возвращает null, если под точкой ничего нет', () => {
    withHit(null, () => {
      expect(tabIdAtPoint(0, 0)).toBeNull()
    })
  })

  it('игнорирует элемент с нечисловым идентификатором', () => {
    const element = document.createElement('div')
    element.dataset.tabId = 'нет'
    document.body.append(element)
    withHit(element, () => {
      expect(tabIdAtPoint(10, 10)).toBeNull()
    })
    element.remove()
  })
})
