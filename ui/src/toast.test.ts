// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ERROR_TIMEOUT_MS, INFO_TIMEOUT_MS, showToast } from './toast'

describe('showToast', () => {
  beforeEach(() => {
    document.body.replaceChildren()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const host = (): HTMLElement => {
    const element = document.getElementById('toast-host')
    expect(element).not.toBeNull()
    return element as HTMLElement
  }

  it('создаёт хост один раз и кладёт в него карточку с текстом', () => {
    showToast('первый')
    expect(host().children).toHaveLength(1)
    showToast('второй')
    expect(host().children).toHaveLength(2)
    expect(host().getElementsByClassName('toast-text')[0].textContent).toBe('первый')
  })

  it('устанавливает role=status и aria-live=polite для читателя экрана', () => {
    showToast('сообщение')
    expect(host().getAttribute('role')).toBe('status')
    expect(host().getAttribute('aria-live')).toBe('polite')
  })

  const LEAVE_MS = 180

  it('обычный тост закрывается сам через 4 секунды', () => {
    showToast('сообщение')
    expect(host().children).toHaveLength(1)
    vi.advanceTimersByTime(INFO_TIMEOUT_MS - 1)
    expect(host().children).toHaveLength(1)
    vi.advanceTimersByTime(1)
    // Элемент уже уходит (класс toast-leaving), но удалён после перехода.
    expect(host().firstElementChild?.classList.contains('toast-leaving')).toBe(true)
    vi.advanceTimersByTime(LEAVE_MS)
    expect(host().children).toHaveLength(0)
  })

  it('ошибка держится дольше сообщения', () => {
    showToast('ошибка', { kind: 'error' })
    vi.advanceTimersByTime(INFO_TIMEOUT_MS + 1)
    expect(host().children).toHaveLength(1)
    vi.advanceTimersByTime(ERROR_TIMEOUT_MS)
    expect(host().children).toHaveLength(0)
  })

  it('тост с действием не закрывается сам — ждёт решения пользователя', () => {
    let acted = false
    showToast('вопрос', { action: { label: 'Повторить', onClick: () => (acted = true) } })
    vi.advanceTimersByTime(ERROR_TIMEOUT_MS * 10)
    expect(host().children).toHaveLength(1)

    const action = host().querySelector<HTMLButtonElement>('.toast-action')
    action?.click()
    expect(acted).toBe(true)
    vi.advanceTimersByTime(LEAVE_MS)
    expect(host().children).toHaveLength(0)
  })

  it('крестик закрывает тост вручную', () => {
    showToast('сообщение', { timeout: 60_000 })
    const close = host().querySelector<HTMLButtonElement>('.toast-close')
    close?.click()
    vi.advanceTimersByTime(LEAVE_MS)
    expect(host().children).toHaveLength(0)
  })

  it('возвращает функцию немедленного закрытия', () => {
    const dismiss = showToast('сообщение', { timeout: 60_000 })
    expect(host().children).toHaveLength(1)
    dismiss()
    vi.advanceTimersByTime(LEAVE_MS)
    expect(host().children).toHaveLength(0)
  })

  it('класс kind отражается в карточке (полоса ошибки)', () => {
    showToast('ошибка', { kind: 'error' })
    expect(host().firstElementChild?.classList.contains('toast-error')).toBe(true)
  })
})
