// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'

import { findMath, MathWidget } from './math'

describe('findMath', () => {
  it('находит inline-формулу в долларах', () => {
    const doc = 'a $x^2$ b'
    const found = findMath(doc, 0, doc.length)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ from: 2, to: 7, tex: 'x^2', style: 'inline' })
  })

  it('находит display-формулу из двойных долларов', () => {
    const doc = 'a $$b_1$$ c'
    const found = findMath(doc, 0, doc.length)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ from: 2, to: 9, tex: 'b_1', style: 'display' })
  })

  it('находит формы с обратными слэшами', () => {
    const doc = String.raw`x \(a+b\) y \[c\] z`
    const found = findMath(doc, 0, doc.length)
    const styles = found.map(f => f.style)
    expect(styles).toEqual(['inline', 'display'])
    expect(found[0].tex).toBe('a+b')
  })

  it('не считает экранированный доллар ограничителем', () => {
    const doc = String.raw`цена \$5 и $x$ здесь`
    const found = findMath(doc, 0, doc.length)
    expect(found).toHaveLength(1)
    expect(found[0].tex).toBe('x')
  })

  it('не открывает формулу на долларе перед пробелом', () => {
    const doc = 'цена $ 5'
    expect(findMath(doc, 0, doc.length)).toHaveLength(0)
  })

  it('диапазон отсекает хвостовые совпадения', () => {
    const doc = 'a $x$ b $y$ c'
    // Совпадения на позиции < from не возвращаются: у среза 'b $y$ c'
    // смещение начала 6, поэтому «a $x$» остаётся за кадром.
    expect(findMath(doc, 6, doc.length)).toHaveLength(1)
    expect(findMath(doc, 6, doc.length)[0].tex).toBe('x')
    // to на первой формуле отсекает вторую.
    expect(findMath(doc, 0, 6)).toHaveLength(1)
  })

  it('пересечения разрешает в пользу более раннего диапазона', () => {
    const doc = '$a $b$ c$'
    const found = findMath(doc, 0, doc.length)
    expect(found.every((f, i) => i === 0 || f.from >= found[i - 1].to)).toBe(true)
  })

  it('не находит математику в пустом диапазоне', () => {
    const doc = '$x$'
    expect(findMath(doc, 3, 3)).toHaveLength(0)
  })
})

describe('MathWidget', () => {
  it('равенство по тексту и режиму', () => {
    const a = new MathWidget('x^2', false)
    const b = new MathWidget('x^2', false)
    const c = new MathWidget('x^2', true)
    expect(a.eq(b)).toBe(true)
    expect(a.eq(c)).toBe(false)
  })

  it('до загрузки KaTeX показывает исходный TeX', () => {
    const widget = new MathWidget('x^2', false)
    const dom = widget.toDOM()
    expect(dom.className).toContain('cm-math-inline')
    expect(dom.textContent).toBe('x^2')
  })
})
