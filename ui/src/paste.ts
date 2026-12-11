/**
 * Вставка из буфера обмена: HTML → Markdown (FR-EDIT-7, §9.2 п.5).
 *
 * Приоритет источников при вставке:
 * 1. `text/html` — конвертируется в Markdown (Word, браузер, Google Docs);
 * 2. `text/plain` — вставляется как есть, но с нормализацией переводов строк;
 * 3. изображение в буфере — сохраняется через ядро и вставляется ссылкой.
 *
 * Конвертер (turndown) грузится динамически: он нужен только в момент вставки
 * HTML и не должен попадать в стартовый чанк (бюджет NFR-PERF-1).
 */

/** Сколько символов HTML считаем «настоящим» форматированием, а не обёрткой. */
const MIN_HTML_LENGTH = 8

/** Режим вставки (FR-EDIT-7): авто, принудительный Markdown или plain text. */
export type PasteMode = 'auto' | 'markdown' | 'plain'

export interface PastePayload {
  html: string | null
  text: string | null
  hasImage: boolean
}

/** Читает данные буфера из события `paste`. */
export function readPastePayload(data: DataTransfer | null): PastePayload {
  if (!data) return { html: null, text: null, hasImage: false }
  const html = data.getData('text/html') || null
  const text = data.getData('text/plain') || null
  const hasImage = Array.from(data.items ?? []).some(item => item.kind === 'file' && item.type.startsWith('image/'))
  return { html, text, hasImage }
}

/**
 * Нужно ли конвертировать HTML. Пустая обёртка (`<meta>`, `<span>` без
 * форматирования) даёт тот же текст, что и `text/plain`, и конвертировать её
 * незачем: лишняя работа и риск потерять переносы строк.
 */
export function shouldConvertHtml(payload: PastePayload): boolean {
  if (!payload.html) return false
  if (payload.html.length < MIN_HTML_LENGTH) return false
  return /<(p|h[1-6]|ul|ol|li|table|tr|td|th|blockquote|pre|code|strong|b|em|i|a|img|br|hr)\b/i.test(
    payload.html
  )
}

/** Нормализует переносы строк из Windows/старых Mac в `\n`. */
export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

/**
 * Убирает мусор, который оставляют Word и Google Docs: пустые `<style>`,
 * `<meta>`, комментарии условий и невидимые символы.
 */
export function cleanHtml(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(style|script|meta|link|title)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(style|script|meta|link|title)\b[^>]*\/?>/gi, '')
    // Word вставляет неразрывные пробелы и zero-width символы.
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b\u200c\u200d\ufeff]/g, '')
    .trim()
}

type Converter = { turndown(input: string): string }

let converterPromise: Promise<Converter> | null = null

/** Загружает конвертер один раз и настраивает его под Markdown редактора. */
function loadConverter(): Promise<Converter> {
  if (converterPromise) return converterPromise
  converterPromise = (async () => {
    const [{ default: TurndownService }, { gfm }] = await Promise.all([
      import('turndown'),
      import('turndown-plugin-gfm')
    ])
    const service = new TurndownService({
      headingStyle: 'atx',
      hr: '---',
      bulletListMarker: '-',
      codeBlockStyle: 'fenced',
      fence: '```',
      emDelimiter: '*',
      strongDelimiter: '**',
      linkStyle: 'inlined'
    })
    service.use(gfm)
    // turndown-plugin-gfm отдаёт зачёркивание одной тильдой (`~x~`), а GFM и
    // Mark Text используют две (`~~x~~`). Правило перекрывает плагин.
    service.addRule('strikethrough', {
      filter: ['del', 's'],
      replacement: content => (content.trim() ? `~~${content}~~` : content)
    })
    // Turndown по умолчанию экранирует Markdown-символы; в редакторе это лишнее
    // для обычного текста, но обязательно для символов, ломающих разметку.
    service.escape = (value: string): string => value.replace(/([\\`*_[\]])/g, '\\$1')
    return service as unknown as Converter
  })()
  return converterPromise
}

/** Конвертирует HTML в Markdown. Возвращает `null`, если конвертировать нечего. */
export async function htmlToMarkdown(html: string): Promise<string | null> {
  const cleaned = cleanHtml(html)
  if (!cleaned) return null
  const converter = await loadConverter()
  const markdown = converter.turndown(cleaned)
  return markdown.replace(/\n{3,}/g, '\n\n').trim()
}

/** Примитивный HTML → текст без разметки: для режима plain text. */
export function htmlToText(html: string): string {
  const cleaned = cleanHtml(html)
  const plain = cleaned
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return normalizeNewlines(plain)
}

/**
 * Решает, что вставить, и возвращает готовый Markdown.
 * `null` означает «пусть CodeMirror обработает вставку сам».
 */
export async function resolvePaste(
  payload: PastePayload,
  mode: PasteMode = 'auto'
): Promise<string | null> {
  if (mode === 'plain') {
    const text = payload.text ?? (payload.html ? htmlToText(payload.html) : null)
    return text ? normalizeNewlines(text) : null
  }
  if (mode === 'markdown' || shouldConvertHtml(payload)) {
    if (payload.html) {
      const markdown = await htmlToMarkdown(payload.html)
      if (markdown) return markdown
    }
  }
  if (payload.text) return normalizeNewlines(payload.text)
  return null
}
