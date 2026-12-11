import { describe, expect, it } from 'vitest'

import {
  cleanHtml,
  htmlToMarkdown,
  normalizeNewlines,
  readPastePayload,
  resolvePaste,
  shouldConvertHtml
} from './paste'

/** Минимальный DataTransfer для тестов: jsdom не даёт конструктора с данными. */
function fakeDataTransfer(data: Record<string, string>, files: string[] = []): DataTransfer {
  return {
    getData: (type: string) => data[type] ?? '',
    items: files.map(type => ({ kind: 'file', type })),
    types: Object.keys(data)
  } as unknown as DataTransfer
}

describe('shouldConvertHtml', () => {
  it('конвертирует HTML с блочной разметкой', () => {
    expect(shouldConvertHtml({ html: '<p>привет</p>', text: 'привет', hasImage: false })).toBe(true)
  })

  it('конвертирует инлайн-форматирование', () => {
    expect(shouldConvertHtml({ html: '<b>жирный</b>', text: 'жирный', hasImage: false })).toBe(true)
  })

  it('не конвертирует пустую обёртку', () => {
    expect(shouldConvertHtml({ html: '<span>x</span>', text: 'x', hasImage: false })).toBe(false)
  })

  it('не конвертирует, когда HTML нет', () => {
    expect(shouldConvertHtml({ html: null, text: 'x', hasImage: false })).toBe(false)
  })

  it('не конвертирует слишком короткий HTML', () => {
    expect(shouldConvertHtml({ html: '<b>', text: 'x', hasImage: false })).toBe(false)
  })
})

describe('cleanHtml', () => {
  it('удаляет style, script и комментарии Word', () => {
    const html = '<!--[if gte mso 9]><xml></xml><![endif]--><style>p{}</style><p>текст</p>'
    expect(cleanHtml(html)).toBe('<p>текст</p>')
  })

  it('заменяет неразрывные пробелы и убирает zero-width', () => {
    expect(cleanHtml('<p>a\u00a0b\u200bc</p>')).toBe('<p>a bc</p>')
  })
})

describe('normalizeNewlines', () => {
  it('приводит CRLF и CR к LF', () => {
    expect(normalizeNewlines('a\r\nb\rc')).toBe('a\nb\nc')
  })
})

describe('htmlToMarkdown', () => {
  it('преобразует заголовки в ATX', async () => {
    expect(await htmlToMarkdown('<h2>Раздел</h2>')).toBe('## Раздел')
  })

  it('преобразует жирный и курсив', async () => {
    expect(await htmlToMarkdown('<p><strong>жирный</strong> и <em>курсив</em></p>')).toBe(
      '**жирный** и *курсив*'
    )
  })

  it('преобразует маркированный список', async () => {
    const markdown = await htmlToMarkdown('<ul><li>один</li><li>два</li></ul>')
    expect(markdown).toBe('-   один\n-   два')
  })

  it('преобразует нумерованный список', async () => {
    const markdown = await htmlToMarkdown('<ol><li>один</li><li>два</li></ol>')
    expect(markdown).toBe('1.  один\n2.  два')
  })

  it('преобразует ссылку', async () => {
    expect(await htmlToMarkdown('<p><a href="https://example.com">сайт</a></p>')).toBe(
      '[сайт](https://example.com)'
    )
  })

  it('преобразует код в fenced-блок', async () => {
    const markdown = await htmlToMarkdown('<pre><code>let x = 1</code></pre>')
    expect(markdown).toBe('```\nlet x = 1\n```')
  })

  it('преобразует цитату', async () => {
    const markdown = await htmlToMarkdown('<blockquote><p>цитата</p></blockquote>')
    expect(markdown).toBe('> цитата')
  })

  it('преобразует таблицу через GFM-плагин', async () => {
    const html =
      '<table><thead><tr><th>a</th><th>b</th></tr></thead>' +
      '<tbody><tr><td>1</td><td>2</td></tr></tbody></table>'
    const markdown = await htmlToMarkdown(html)
    expect(markdown).toContain('| a')
    expect(markdown).toContain('| 1')
  })

  it('преобразует зачёркивание через GFM-плагин', async () => {
    expect(await htmlToMarkdown('<p><del>старое</del></p>')).toBe('~~старое~~')
  })

  it('возвращает null для пустого HTML', async () => {
    expect(await htmlToMarkdown('<style>p{}</style>')).toBeNull()
  })

  it('не оставляет больше двух пустых строк подряд', async () => {
    const markdown = await htmlToMarkdown('<p>a</p><p></p><p></p><p>b</p>')
    expect(markdown).not.toMatch(/\n{3,}/)
  })
})

describe('resolvePaste', () => {
  it('предпочитает HTML, когда он есть с форматированием', async () => {
    const result = await resolvePaste({
      html: '<h1>Заголовок</h1>',
      text: 'Заголовок',
      hasImage: false
    })
    expect(result).toBe('# Заголовок')
  })

  it('падает обратно на plain text без HTML', async () => {
    const result = await resolvePaste({ html: null, text: 'просто текст', hasImage: false })
    expect(result).toBe('просто текст')
  })

  it('нормализует переносы в plain text', async () => {
    const result = await resolvePaste({ html: null, text: 'a\r\nb', hasImage: false })
    expect(result).toBe('a\nb')
  })

  it('возвращает null, когда вставлять нечего', async () => {
    expect(await resolvePaste({ html: null, text: null, hasImage: false })).toBeNull()
  })

  it('не конвертирует пустую обёртку, отдаёт текст как есть', async () => {
    const result = await resolvePaste({
      html: '<span>текст</span>',
      text: 'текст',
      hasImage: false
    })
    expect(result).toBe('текст')
  })
})

describe('readPastePayload', () => {
  it('читает html и text', () => {
    const data = fakeDataTransfer({ 'text/html': '<p>x</p>', 'text/plain': 'x' })
    expect(readPastePayload(data)).toEqual({ html: '<p>x</p>', text: 'x', hasImage: false })
  })

  it('определяет картинку в буфере', () => {
    const data = fakeDataTransfer({}, ['image/png'])
    expect(readPastePayload(data).hasImage).toBe(true)
  })

  it('не падает на пустом буфере', () => {
    expect(readPastePayload(null)).toEqual({ html: null, text: null, hasImage: false })
  })
})

describe('resolvePaste plain text', () => {
  it('вставляет text/plain без конвертации HTML', async () => {
    const result = await resolvePaste(
      { html: '<b>жирный</b>', text: 'жирный', hasImage: false },
      'plain'
    )
    expect(result).toBe('жирный')
  })

  it('снимает разметку, когда есть только HTML', async () => {
    const result = await resolvePaste({ html: '<p>один<br>два</p>', text: null, hasImage: false }, 'plain')
    expect(result).toBe('один\nдва')
  })

  it('режим markdown форсирует конвертацию обёртки', async () => {
    const result = await resolvePaste(
      { html: '<span>текст</span>', text: 'текст', hasImage: false },
      'markdown'
    )
    expect(result).toBe('текст')
  })
})
