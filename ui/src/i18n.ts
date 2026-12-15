/**
 * Локализация интерфейса (§4.11): единый каталог живёт в ядре
 * (`resources/locales/*.json`), UI получает его через `ui.locale` и применяет
 * без перезапуска. Статичные строки помечены `data-i18n="ключ"` (текст),
 * `data-i18n-placeholder` и `data-i18n-title` для атрибутов; динамические
 * идут через `t(key)` — всё читает один и тот же словарь.
 */

/** Ключ → текст текущей локали; пусто — каталог ещё не пришёл из ядра. */
let strings: Record<string, string> = {}
let current = 'ru'

/** Передаёт текст по ключу; отсутствующий ключ возвращает сам ключ. */
export function t(key: string): string {
  return strings[key] ?? key
}

/** Устанавливает каталог языка и обновляет все помеченные элементы. */
export function applyLocale(
  language: string,
  catalog: Record<string, string>
): void {
  current = language
  strings = catalog
  document.documentElement.lang = language
  document.documentElement.dataset.locale = language
  for (const element of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
    element.textContent = t(element.dataset.i18n ?? '')
  }
  for (const element of document.querySelectorAll<HTMLElement>('[data-i18n-placeholder]')) {
    element.setAttribute('placeholder', t(element.dataset.i18nPlaceholder ?? ''))
  }
  for (const element of document.querySelectorAll<HTMLElement>('[data-i18n-title]')) {
    element.title = t(element.dataset.i18nTitle ?? '')
  }
}

/** Текущий язык для запроса в ядро. */
export function locale(): string {
  return current
}

/** Самоназвание языка (stays in that language). */
export function languageName(code: string): string {
  const names: Record<string, string> = {
    ru: 'Русский',
    en: 'English'
  }
  return names[code] ?? code
}
