/**
 * Локальные картинки в Markdown.
 *
 * WebView отдаёт ассеты только с `mtx://`, а файлы рядом с документом — через
 * отдельную схему `mtxfile://`, которую ядро регистрирует с whitelist каталогов
 * открытых документов (crates/mtx-platform/src/images.rs). Здесь решаем, можно
 * ли ссылку превратить в такой URL, и рисуем `<img>` виджетом CodeMirror.
 *
 * Сетевые и data:-ссылки не трогаем: NFR-SEC-1 запрещает доступ к сети, а
 * встроенные data: URI не нуждаются в ядре. Они остаются текстом разметки.
 */
import { WidgetType } from '@codemirror/view'

/** Каталог активной вкладки. Меняется при переключении и открытии файла. */
let documentPath: string | null = null

export function setDocumentPath(path: string | null): void {
  documentPath = path
}

/** Убирает `./`, `../` и повторяющиеся разделители, не трогая символические ссылки. */
function normalize(path: string): string {
  const windows = /^[a-zA-Z]:/.test(path)
  const absolute = windows || path.startsWith('/')
  const prefix = windows ? path.slice(0, 2) : ''
  const rest = windows ? path.slice(2) : path
  const parts: string[] = []
  for (const part of rest.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop()
      else if (!absolute) parts.push('..')
      continue
    }
    parts.push(part)
  }
  const joined = parts.join('/')
  if (windows) return `${prefix}/${joined}`
  return `${absolute ? '/' : ''}${joined}`
}

/**
 * Превращает путь из `![](...)` в адрес, который поймёт custom scheme ядра.
 * `null` означает «не локальная картинка» — разметка остаётся как есть.
 */
export function resolveImageUrl(raw: string, docPath: string | null = documentPath): string | null {
  let source = raw.trim()
  if (!source) return null
  // Markdown допускает `<путь с пробелами.png>`.
  if (source.startsWith('<') && source.endsWith('>')) source = source.slice(1, -1)
  // Ресайз хранится суффиксом ` =ШxВ`, путь — это всё, что до него.
  source = source.replace(/\s*=\s*\d+x\d+\s*$/, '').trim()
  if (/^(?:https?:|ftp:|data:|blob:|about:)/i.test(source) || source.startsWith('//')) return null
  if (source.startsWith('mtxfile://')) return source
  // Без открытого документа нет каталога, который ядро разрешило бы читать.
  // Безымянная вкладка показывает разметку, а не битую картинку.
  if (!docPath) return null
  if (source.startsWith('file://')) {
    source = decodeURIComponent(source.replace(/^file:\/\/localhost/i, '').replace(/^file:\/\//i, ''))
  }
  // Query и fragment относятся к URL, а не к имени файла на диске.
  source = source.split(/[?#]/, 1)[0]
  if (!source) return null

  let full: string
  if (/^[a-zA-Z]:[\\/]/.test(source) || source.startsWith('/')) {
    full = normalize(source)
  } else {
    const dir = normalize(docPath).replace(/\/[^/]*$/, '')
    full = normalize(dir ? `${dir}/${source}` : source)
  }
  if (!full) return null
  return `mtxfile://localhost/?p=${encodeURIComponent(full)}`
}

/** Виджет заменяет `![](...)` картинкой; по клику разметка не редактируется. */
export class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
    readonly from: number,
    readonly to: number,
    readonly width?: number,
    readonly height?: number
  ) {
    super()
  }

  override eq(other: ImageWidget): boolean {
    return (
      other.src === this.src &&
      other.alt === this.alt &&
      other.from === this.from &&
      other.to === this.to &&
      other.width === this.width &&
      other.height === this.height
    )
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement('span')
    wrap.className = 'cm-image'
    // Диапазон узла хранится в DOM: posAtCoords внутри replace-декорации может
    // попасть на её границу и не найти Image в дереве.
    wrap.dataset.imageFrom = String(this.from)
    wrap.dataset.imageTo = String(this.to)
    const image = document.createElement('img')
    image.className = 'cm-image-picture'
    image.setAttribute('src', this.src)
    image.alt = this.alt
    image.title = this.alt
    image.loading = 'lazy'
    image.draggable = false
    if (this.width && this.height) {
      image.style.width = `${this.width}px`
      image.style.height = `${this.height}px`
    }
    wrap.append(image)

    // Уголок ресайза: drag меняет размер и пишет суффикс ` =ШxВ` в Markdown.
    const handle = document.createElement('span')
    handle.className = 'cm-image-resize'
    handle.title = 'Изменить размер'
    wrap.append(handle)
    return wrap
  }

  override ignoreEvent(): boolean {
    return true
  }
}
