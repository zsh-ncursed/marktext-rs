// @vitest-environment jsdom
import { markdown } from '@codemirror/lang-markdown'
import { syntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { Emoji, GFM, Subscript, Superscript } from '@lezer/markdown'
import { afterEach, describe, expect, it } from 'vitest'

import { setDocumentPath } from './images'
import {
  alertTypeOf,
  buildDecorations,
  highlightRanges,
  imageAt,
  imageSizeSpec,
  linkHideRanges,
  linkUrlAt,
  taskToggleSpec
} from './wysiwyg'

afterEach(() => setDocumentPath(null))

/**
 * Состояние с курсором в отдельной пустой строке в конце: декорации скрывают
 * маркеры только на строках, где курсора нет. Если поставить курсор в начало,
 * он попадёт на первую строку и она останется «активной».
 */
function makeState(doc: string, cursorLine = 0): EditorState {
  const withCursor = cursorLine === 0 ? doc : doc + '\n' + '\n'.repeat(cursorLine - 1)
  const anchor = cursorLine === 0 ? 0 : withCursor.length
  return EditorState.create({
    doc: withCursor,
    selection: { anchor },
    extensions: [markdown({ extensions: [GFM, Subscript, Superscript, Emoji] })]
  })
}

/** Диапазоны, которые декорации скрывают (replace без виджета). */
function hiddenRanges(doc: string): [number, number][] {
  const set = buildDecorations(makeState(doc, 1))
  const out: [number, number][] = []
  const iter = set.iter()
  while (iter.value) {
    if (iter.value.point) out.push([iter.from, iter.to])
    iter.next()
  }
  return out
}

/** Что реально останется видно: документ минус скрытые диапазоны. */
function visibleText(doc: string): string {
  const hidden = hiddenRanges(doc).sort((a, b) => a[0] - b[0])
  let out = ''
  let pos = 0
  for (const [from, to] of hidden) {
    if (from > pos) out += doc.slice(pos, from)
    pos = Math.max(pos, to)
  }
  return out + doc.slice(pos)
}

describe('linkHideRanges', () => {
  it('находит префикс и суффикс ссылки', () => {
    const doc = 'см. [сайт](https://example.com) конец'
    const s = makeState(doc)
    let found: [number, number][] | null = null
    syntaxTree(s).iterate({
      enter: node => {
        if (node.name === 'Link') found = linkHideRanges(s, node.node)
      }
    })
    expect(found).not.toBeNull()
    const ranges = found as unknown as [number, number][]
    expect(ranges).toHaveLength(2)
    expect(doc.slice(ranges[0][0], ranges[0][1])).toBe('[')
    expect(doc.slice(ranges[1][0], ranges[1][1])).toBe('](https://example.com)')
  })

  it('находит префикс и суффикс картинки', () => {
    const doc = '![схема](./pic.png)'
    const s = makeState(doc)
    let found: [number, number][] | null = null
    syntaxTree(s).iterate({
      enter: node => {
        if (node.name === 'Image') found = linkHideRanges(s, node.node)
      }
    })
    const ranges = found as unknown as [number, number][]
    expect(ranges).toHaveLength(2)
    expect(doc.slice(ranges[0][0], ranges[0][1])).toBe('![')
    expect(doc.slice(ranges[1][0], ranges[1][1])).toBe('](./pic.png)')
  })
})

describe('видимый текст', () => {
  it('ссылка не склеивает подпись с адресом', () => {
    expect(visibleText('см. [сайт](https://example.com) конец')).toBe('см. сайт конец')
  })

  it('картинка не склеивает alt с путём', () => {
    expect(visibleText('![схема](./pic.png)')).toBe('схема')
  })

  it('картинка с абсолютным путём', () => {
    expect(visibleText('![схема](/tmp/imgtest/pic.png)')).toBe('схема')
  })

  it('картинка с удалённым адресом', () => {
    expect(visibleText('![лого](https://example.com/logo.png)')).toBe('лого')
  })

  it('ссылка внутри строки с текстом вокруг', () => {
    expect(visibleText('до [сайт](https://e.com) после')).toBe('до сайт после')
  })

  it('две ссылки в одной строке', () => {
    expect(visibleText('[a](https://a.com) и [b](https://b.com)')).toBe('a и b')
  })

  it('обычный текст не меняется', () => {
    expect(visibleText('просто текст без разметки')).toBe('просто текст без разметки')
  })

  it('жирный и курсив скрывают только маркеры', () => {
    expect(visibleText('**жирный** и *курсив*')).toBe('жирный и курсив')
  })

  it('заголовок сохраняет текст, скрывая только решётки', () => {
    // Пробел после `#` — часть синтаксиса ATX, но он остаётся в раскладке:
    // скрывается ровно HeaderMark. Так же ведёт себя Mark Text.
    expect(visibleText('# Заголовок')).toBe(' Заголовок')
  })

  it('код в бэктиках сохраняет содержимое', () => {
    expect(visibleText('`код`')).toBe('код')
  })

  it('картинка в пункте списка: маркер списка скрыт, alt остался', () => {
    expect(visibleText('- ![схема](./pic.png)')).toBe(' схема')
  })

  it('ссылка с заголовком-подсказкой', () => {
    expect(visibleText('[сайт](https://e.com "подсказка")')).toBe('сайт')
  })
})

describe('активная строка', () => {
  it('на строке с курсором ничего не скрывается', () => {
    const doc = '[сайт](https://example.com)'
    const set = buildDecorations(makeState(doc, 0))
    let replaced = 0
    const iter = set.iter()
    while (iter.value) {
      if (iter.value.point) replaced += 1
      iter.next()
    }
    expect(replaced).toBe(0)
  })
})

/** Скрытые (point) диапазоны для документа и позиции курсора в заданном режиме. */
function hiddenAt(doc: string, cursor: number, mode: 'full' | 'view'): [number, number][] {
  const set = buildDecorations(makeState(doc, cursor), undefined, mode)
  const out: [number, number][] = []
  const iter = set.iter()
  while (iter.value) {
    if (iter.value.point) out.push([iter.from, iter.to])
    iter.next()
  }
  return out
}

describe('режим view (§4.3): просмотр без символов разметки', () => {
  it('прячет маркер заголовка, даже если курсор стоит на этой строке', () => {
    const doc = '### Заголовок'
    // HeaderMark покрывает только хэши (`###`), пробел остаётся в тексте.
    const marker = '###'
    expect(hiddenAt(doc, 0, 'view').some(([from, to]) => doc.slice(from, to) === marker)).toBe(true)
    expect(hiddenAt(doc, 0, 'full').some(([from, to]) => doc.slice(from, to) === marker)).toBe(false)
  })

  it('прячет маркеры жирного на строке курсора, которые view не трогает', () => {
    const doc = '**жирный**'
    const open = hiddenAt(doc, 0, 'view').flatMap(
      ([from, to]) => (doc.slice(from, to) === '**' ? [doc.slice(from, to)] : [])
    )
    expect(open).toHaveLength(2)
    expect(hiddenAt(doc, 0, 'full').filter(([from, to]) => doc.slice(from, to) === '**')).toHaveLength(0)
  })
})

/** Не-точечные (mark) декорации: класс и покрытый текст. */
function markClasses(doc: string, cursorLine = 1) {
  const set = buildDecorations(makeState(doc, cursorLine))
  const out: { text: string; cls: string }[] = []
  const iter = set.iter()
  while (iter.value) {
    if (!iter.value.point) out.push({ cls: String(iter.value.spec.class ?? ''), text: doc.slice(iter.from, iter.to) })
    iter.next()
  }
  return out
}

describe('стиль текста разметки (§4.10)', () => {
  it('жирный текст покрыт cm-mark-strong', () => {
    const marks = markClasses('**жирный**').filter(m => m.cls.includes('cm-mark-strong'))
    expect(marks).toHaveLength(1)
    expect(marks[0].text).toBe('жирный')
  })

  it('курсив покрыт cm-mark-em', () => {
    const marks = markClasses('*курсив*').filter(m => m.cls.includes('cm-mark-em'))
    expect(marks).toHaveLength(1)
    expect(marks[0].text).toBe('курсив')
  })

  it('зачёркнутый покрыт cm-mark-strike', () => {
    const marks = markClasses('~~удалить~~').filter(m => m.cls.includes('cm-mark-strike'))
    expect(marks).toHaveLength(1)
    expect(marks[0].text).toBe('удалить')
  })

  it('код покрыт cm-mark-code', () => {
    const marks = markClasses('`код`').filter(m => m.cls.includes('cm-mark-code'))
    expect(marks.some(m => m.text === 'код')).toBe(true)
  })

  it('вложенность: жирный внутри курсива дерется обоими классами', () => {
    const marks = markClasses('*вне **внутр** вне*')
    const strong = marks.find(m => m.text === 'внутр')
    expect(strong?.cls).toContain('cm-mark-strong')
    expect(marks.some(m => m.cls.includes('cm-mark-em') && m.text.includes('вне'))).toBe(true)
  })
})

/** Виджеты в наборе декораций. */
function widgets(doc: string, cursorLine = 1) {
  const set = buildDecorations(makeState(doc, cursorLine))
  const found: HTMLElement[] = []
  const iter = set.iter()
  while (iter.value) {
    const widget = (iter.value as unknown as { widget?: { toDOM(): HTMLElement } }).widget
    if (widget) found.push(widget.toDOM())
    iter.next()
  }
  return found
}

describe('локальные картинки', () => {
  it('показывает картинку вместо разметки', () => {
    setDocumentPath('/docs/note.md')
    const images = widgets('![схема](./pic.png)')
    expect(images).toHaveLength(1)
    const image = images[0].querySelector('img')
    expect(image?.getAttribute('src')).toBe('mtxfile://localhost/?p=%2Fdocs%2Fpic.png')
    expect(image?.getAttribute('alt')).toBe('схема')
  })

  it('убирает заголовок из пути', () => {
    setDocumentPath('/docs/note.md')
    const image = widgets('![схема](pic.png "подсказка")')[0].querySelector('img')
    expect(image?.getAttribute('src')).toBe('mtxfile://localhost/?p=%2Fdocs%2Fpic.png')
  })

  it('на строке с курсором остаётся разметка', () => {
    setDocumentPath('/docs/note.md')
    expect(widgets('![схема](./pic.png)', 0)).toHaveLength(0)
  })

  it('сетевая картинка не превращается в виджет', () => {
    setDocumentPath('/docs/note.md')
    expect(widgets('![лого](https://example.com/logo.png)')).toHaveLength(0)
  })

  it('режим без декораций не показывает виджет', () => {
    setDocumentPath('/docs/note.md')
    const set = buildDecorations(makeState('![схема](./pic.png)', 1), undefined, 'none')
    const iter = set.iter()
    let count = 0
    while (iter.value) {
      const widget = (iter.value as unknown as { widget?: unknown }).widget
      if (widget) count += 1
      iter.next()
    }
    expect(count).toBe(0)
  })

  it('применяет сохранённый размер и показывает ручку', () => {
    setDocumentPath('/docs/note.md')
    const wrap = widgets('![схема](./pic.png =300x200)')[0]
    const image = wrap.querySelector('img')
    expect(image?.style.width).toBe('300px')
    expect(image?.style.height).toBe('200px')
    expect(wrap.querySelector('.cm-image-resize')).not.toBeNull()
  })

  it('читает размер после подсказки', () => {
    setDocumentPath('/docs/note.md')
    const image = widgets('![схема](pic.png "подсказка" =300x200)')[0].querySelector('img')
    expect(image?.getAttribute('src')).toBe('mtxfile://localhost/?p=%2Fdocs%2Fpic.png')
    expect(image?.style.width).toBe('300px')
  })

  it('запоминает диапазон узла на виджете', () => {
    const doc = '![схема](./pic.png =300x200)'
    setDocumentPath('/docs/note.md')
    const wrap = widgets(doc)[0]
    expect(doc.slice(Number(wrap.dataset.imageFrom), Number(wrap.dataset.imageTo))).toBe(doc)
  })
})

describe('чекбоксы task-list', () => {
  it('показывает чекбокс вместо [ ] и запоминает его диапазон', () => {
    const doc = '- [ ] задача'
    const input = widgets(doc)[0] as HTMLInputElement
    expect(input.tagName).toBe('INPUT')
    expect(input.checked).toBe(false)
    const from = Number(input.dataset.taskFrom)
    const to = Number(input.dataset.taskTo)
    expect(doc.slice(from, to)).toBe('[ ]')
  })

  it('показывает отмеченный чекбокс', () => {
    const input = widgets('- [x] задача')[0] as HTMLInputElement
    expect(input.checked).toBe(true)
  })

  it('переключает исходный Markdown', () => {
    const doc = '- [ ] задача'
    const state = makeState(doc, 1)
    expect(taskToggleSpec(state, 2, 5)?.changes[0].insert).toBe('[x]')
    const checked = makeState('- [x] задача', 1)
    expect(taskToggleSpec(checked, 2, 5)?.changes[0].insert).toBe('[ ]')
  })

  it('не трогает другой текст', () => {
    expect(taskToggleSpec(makeState('- item', 1), 2, 4)).toBeNull()
  })
})

describe('Ctrl+Click по ссылкам', () => {
  it('достаёт URL из обычной ссылки', () => {
    const doc = 'см. [сайт](https://example.com/page)'
    const state = makeState(doc)
    expect(linkUrlAt(state, doc.indexOf('сайт') + 1)).toBe('https://example.com/page')
  })

  it('достаёт URL из автоссылки', () => {
    const doc = 'см. <https://example.com>'
    const state = makeState(doc)
    expect(linkUrlAt(state, doc.indexOf('example') + 2)).toBe('https://example.com')
  })

  it('возвращает null вне ссылки', () => {
    const state = makeState('обычный текст')
    expect(linkUrlAt(state, 4)).toBeNull()
  })
})

describe('imageAt', () => {
  it('находит диапазон пути локальной картинки', () => {
    const doc = '![схема](./pic.png)'
    const state = makeState(doc)
    const info = imageAt(state, doc.indexOf('pic') + 1)
    expect(info).toMatchObject({ alt: 'схема', target: './pic.png' })
    expect(doc.slice(info?.from, info?.to)).toBe('./pic.png')
  })

  it('возвращает null вне картинки', () => {
    expect(imageAt(makeState('обычный текст'), 4)).toBeNull()
  })

  it('читает размер и подсказку', () => {
    const doc = '![схема](pic.png "подсказка" =300x200)'
    const info = imageAt(makeState(doc), 4)
    expect(info).toMatchObject({
      target: 'pic.png',
      title: '"подсказка"',
      width: 300,
      height: 200
    })
    expect(doc.slice(info?.from, info?.to)).toBe('pic.png "подсказка" =300x200')
  })

  it('записывает новый размер, сохраняя подсказку', () => {
    const doc = '![схема](pic.png "подсказка" =300x200)'
    const state = makeState(doc)
    const info = imageAt(state, 4)
    expect(info).not.toBeNull()
    const spec = imageSizeSpec(state, info!, 640, 480)
    expect(spec?.changes[0].insert).toBe('![схема](pic.png "подсказка" =640x480)')
    expect(state.update(spec!).state.doc.toString()).toBe(
      '![схема](pic.png "подсказка" =640x480)'
    )
  })

  it('не пишет пустой или неизменённый размер', () => {
    const state = makeState('![схема](./pic.png =300x200)')
    const info = imageAt(state, 4)!
    expect(imageSizeSpec(state, info, 0, 200)).toBeNull()
    expect(imageSizeSpec(state, info, 300, 200)).toBeNull()
  })
})

describe('inline-расширения §4.1.3', () => {
  it('highlightRanges находит ==выделение==', () => {
    const doc = 'a ==важно== b'
    const state = makeState(doc, 1)
    expect(highlightRanges(state, { from: 0, to: doc.length })).toEqual([[2, 11]])
  })

  it('двойные == не открываются внутри ==', () => {
    const doc = '==a== и ==b=='
    const state = makeState(doc, 1)
    const ranges = highlightRanges(state, { from: 0, to: doc.length })
    expect(ranges).toEqual([[0, 5], [8, 13]])
  })

  it('выделение без пары не находится', () => {
    const doc = 'a ==b'
    const state = makeState(doc, 1)
    expect(highlightRanges(state, { from: 0, to: doc.length })).toEqual([])
  })

  it('sup/sub декорируются содержимым и скрытыми маркерами', () => {
    // Декорации для узлов Superscript/Subscript берутся из TEXT_STYLE_CLASS
    // (стиль текста) и общего скрытия `*Mark`. Проверяем через набор:
    const doc = 'x^2^ y~1~\n'
    const set = buildDecorations(makeState(doc, 1))
    let marks = 0
    let replaced = 0
    const iter = set.iter()
    while (iter.value) {
      if (iter.value.spec.class?.includes('cm-mark-sup')) marks++
      if (iter.value.spec.class?.includes('cm-mark-sub')) marks++
      if (iter.value.point) replaced++
      iter.next()
    }
    expect(marks).toBe(2)
    expect(replaced).toBeGreaterThanOrEqual(4) // по два маркера на каждую пару
  })
})

describe('GitHub Alerts §4.1.3', () => {
  it('тип по маркеру без учёта регистра', () => {
    expect(alertTypeOf('> [!NOTE]')).toBe('note')
    expect(alertTypeOf('> [!tip]')).toBe('tip')
    expect(alertTypeOf('[!WARNING]')).toBe('warning')
  })

  it('неизвестный тип и обычная цитата дают null', () => {
    expect(alertTypeOf('> [!UNKNOWN]')).toBeNull()
    expect(alertTypeOf('> обычная цитата')).toBeNull()
  })

  it('строки алерта получают класс типа', () => {
    const doc = '> [!NOTE]\n> текст\n\nобычный текст\n'
    const set = buildDecorations(makeState(doc, 4))
    const classes: string[] = []
    for (const iter = set.iter(); iter.value; iter.next()) {
      const cls = iter.value.spec.class
      if (typeof cls === 'string' && cls.includes('cm-alert')) classes.push(cls)
    }
    expect(classes).toEqual(['cm-alert cm-alert-note', 'cm-alert cm-alert-note'])
  })
})
