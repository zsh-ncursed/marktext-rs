import { t } from './i18n'

/**
 * Toast-уведомления (§7.8): ошибки сохранения, экспорта и внешних изменений
 * показываются всплывающей карточкой внизу окна — строка статуса остаётся для
 * текучих сообщений (вкладки, поиск, ввод), а toast держит важное на виду и
 * несёт действие («Повторить», «Перезагрузить», «Закрыть без сохранения»).
 *
 * Контейнер один, создаётся лениво в `<body>`. Таймер автозакрытия: у ошибки
 * дольше, чем у обычного сообщения, у тоста с действием — без автозакрытия,
 * пока пользователь не решит. ARIA — `role="status"` c `aria-live="polite"`:
 * читатель экрана получает текст, но не прерывает набор.
 */

export interface ToastAction {
  /** Подпись кнопки (уже локализованная — из `t()`). */
  label: string
  onClick: () => void
}

export interface ToastOptions {
  /** `error` красит полосу и не автозакрывается так быстро, как обычное. */
  kind?: 'error' | 'info'
  /** milliseconds до закрытия; по умолчанию 4000 для info, 8000 для error */
  timeout?: number
  /** Кнопка действия (одна: toast — не диалог выбора). */
  action?: ToastAction
}

interface Cue {
  element: HTMLElement
  timer: number | null
}

const KIND_TIMEOUT: Required<Pick<ToastOptions, 'kind'>> = { kind: 'info' }
export const INFO_TIMEOUT_MS = 4000
export const ERROR_TIMEOUT_MS = 8000

const container = (): HTMLElement => {
  const existing = document.getElementById('toast-host')
  if (existing) return existing
  const host = document.createElement('div')
  host.id = 'toast-host'
  host.setAttribute('role', 'status')
  host.setAttribute('aria-live', 'polite')
  document.body.prepend(host)
  return host
}

/** Подпись крестика для читателя экрана; живёт в каталоге локали. */
const closeLabel = (): string => {
  try {
    return t('toast.close')
  } catch {
    return '×'
  }
}

const dismiss = (cue: Cue): void => {
  if (cue.timer !== null) window.clearTimeout(cue.timer)
  // Класс запускает CSS-переход; удаление — по его концу, чтобы карточка не
  // исчезала рывком (prefers-reduced-motion и переход защищены в CSS).
  cue.element.classList.add('toast-leaving')
  cue.element.dataset.leaving = '1'
  window.setTimeout(() => cue.element.remove(), 180)
}

/** Показывает сообщение; возвращает функцию «убрать сейчас» (для тестов). */
export function showToast(message: string, options: ToastOptions = {}): () => void {
  const host = container()
  const element = document.createElement('div')
  element.className = `toast toast-${options.kind ?? KIND_TIMEOUT.kind}`

  const text = document.createElement('span')
  text.className = 'toast-text'
  text.textContent = message
  element.append(text)

  const cue: Cue = { element, timer: null }

  if (options.action) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'toast-action'
    button.textContent = options.action.label
    button.addEventListener('click', () => {
      dismiss(cue)
      options.action?.onClick()
    })
    element.append(button)
  }

  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'toast-close'
  close.setAttribute('aria-label', closeLabel())
  close.textContent = '×'
  close.addEventListener('click', () => dismiss(cue))
  element.append(close)

  host.append(element)

  // Действие держит карточку до решения пользователя, иначе — авторазкрытие.
  if (!options.action) {
    const autoToastTimeout =
      options.timeout ?? (options.kind === 'error' ? ERROR_TIMEOUT_MS : INFO_TIMEOUT_MS)
    cue.timer = window.setTimeout(() => dismiss(cue), autoToastTimeout)
  }
  return () => dismiss(cue)
}
