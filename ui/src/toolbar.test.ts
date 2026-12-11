import { describe, expect, it } from 'vitest'

import { toolbarPosition } from './toolbar'

describe('toolbarPosition', () => {
  it('places the toolbar above the selection', () => {
    const point = toolbarPosition(
      { left: 100, top: 200, right: 0, bottom: 0 },
      { left: 0, top: 0, right: 180, bottom: 220 },
      { left: 0, top: 0, right: 160, bottom: 30 },
      { width: 800, height: 600 }
    )
    expect(point).toEqual({ left: 60, top: 162 })
  })

  it('moves below the selection when there is no room above', () => {
    const point = toolbarPosition(
      { left: 100, top: 20, right: 0, bottom: 0 },
      { left: 0, top: 0, right: 180, bottom: 40 },
      { left: 0, top: 0, right: 160, bottom: 30 },
      { width: 800, height: 600 }
    )
    expect(point.top).toBe(48)
  })

  it('keeps the toolbar inside the window', () => {
    const point = toolbarPosition(
      { left: 780, top: 580, right: 0, bottom: 0 },
      { left: 0, top: 0, right: 795, bottom: 595 },
      { left: 0, top: 0, right: 160, bottom: 30 },
      { width: 800, height: 600 }
    )
    expect(point).toEqual({ left: 632, top: 542 })
  })
})
