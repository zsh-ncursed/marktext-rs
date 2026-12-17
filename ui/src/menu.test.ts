import { clampMenuPoint } from './menu'
import { describe, expect, it } from 'vitest'

describe('clampMenuPoint', () => {
  it('в центре окна — в запрошенной точке', () => {
    const p = clampMenuPoint(500, 300, 1200, 800, 220, 40)
    expect(p).toEqual({ left: 500, top: 300 })
  })

  it('около правого/нижнего края не выходит за окно', () => {
    const p = clampMenuPoint(1190, 790, 1200, 800, 220, 40)
    expect(p.left).toBeLessThanOrEqual(1200 - 220)
    expect(p.top).toBeLessThanOrEqual(800 - 40)
  })

  it('у левого/верхнего края держит поля 4 px', () => {
    const p = clampMenuPoint(0, 0, 1200, 800, 220, 40)
    expect(p).toEqual({ left: 4, top: 4 })
  })

  it('меню больше окна — прижимается к левому краю', () => {
    const p = clampMenuPoint(800, 500, 600, 800, 900, 40)
    expect(p.left).toBe(4)
  })
})
