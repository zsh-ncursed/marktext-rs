import './styles.css'
import './themes.css'

import { redo, selectAll, undo } from '@codemirror/commands'
import type { Compartment, EditorState } from '@codemirror/state'

import { blockInsertSpec, QUICK_INSERT_TEMPLATES } from './blocks'
import { showToast } from './toast'
import { setMathEnabled } from './math'
import { setWysiwygDiagramTheme } from './wysiwyg'
import { tabIdAtPoint } from './drop'
import { createEditor, createTabState, type EditorHandle } from './editor'
import { applyFormat, formatSelection, insertLinkSelection, type InlineKind } from './format'
import { setDocumentPath } from './images'
import { LatencyMeter } from './latency'
import { DEFAULT_MODES, normalizeOpenMode, type ViewModes } from './modes'
import { extractOutline } from './outline'
import { flattenCatalog, moveSelection, rankItems, type PaletteItem } from './palette'
import { applyLocale, locale, t } from './i18n'
import { baseName, dirName, parseFiles, quickCandidates, rankCandidates, resolveQuickPath, type QuickCandidate } from './quickopen'
import { projectSearchParams, fileSizeLimit, type ProjectSearchOptions } from './project-search'
import {
  expandReplacement,
  findMatches,
  nextMatchIndex,
  setSearchQuery,
  type MatchRange,
  type SearchQuery
} from './search'
import { absolutePath, normalizeSortBy, parseEntries, sortLabel, visibleRows, type SortBy, type TreeRow, type TreeEntry } from './tree'
import { imageDestination, type ImageTarget } from './wysiwyg'
import { buildShortcutMap, commandForShortcut, eventShortcut } from './keymap'
import { clampMenuPoint } from './menu'
import { setMisspelled, wordAt } from './spell'
import {
  importSummary,
  renderSettings,
  type SettingsSchema,
  type SettingsValues
} from './settings'
import {
  columnAt,
  deleteColumn,
  deleteRow,
  insertColumnLeft,
  insertColumnRight,
  insertRowAbove,
  insertRowBelow,
  insertTableTemplate,
  nextAlign,
  setAlignment,
  tableAt,
  type TableSpec
} from './table'

interface Reply {
  id: number
  ok?: Record<string, unknown>
  error?: { code: string; message: string }
}

interface EventMessage {
  event: string
  payload: Record<string, unknown>
}

declare global {
  interface Window {
    ipc?: { postMessage(message: string): void }
    /** Ставится до импорта модулей; интерфейс ниже и дерево вкладок. */
    send?: (method: string, params?: Record<string, unknown>) => Promise<Reply>
    __mtx_receive?: (message: unknown) => void
    /** Обработчик событий ядра; до его установки события копятся. */
    onEvent?: (event: string, payload: Record<string, unknown>) => void
    takeEarlyEvents?: () => EventMessage[]
  }
}

// Мост IPC ставится до любых импортов модулей: ядро читает файл вскоре после
// page-load-finished и не ждёт, пока кэш-источник разберётся.
(function installBridge(): void {
  const host = window
  if (!host.ipc) return
  const pending = new Map<number, (reply: Reply) => void>()
  let requestId = 0

  host.send = (method, params = {}) => {
    const id = ++requestId
    const message = JSON.stringify({ id, method, params })
    return new Promise<Reply>(resolve => {
      pending.set(id, resolve)
      host.ipc?.postMessage(message)
    })
  }

  // Накопленное до инициализации интерфейса: открытые файлы, команды меню.
  const early: EventMessage[] = []
  host.takeEarlyEvents = () => early.splice(0)

  host.__mtx_receive = (message: unknown) => {
    const envelope = message as Reply & Partial<EventMessage>
    if ('event' in envelope && typeof envelope.event === 'string') {
      const event = { event: envelope.event, payload: envelope.payload ?? {} }
      if (host.onEvent) host.onEvent(event.event, event.payload)
      else early.push(event)
      return
    }
    const waiter = pending.get(envelope.id)
    if (waiter) {
      pending.delete(envelope.id)
      waiter(envelope as Reply)
    }
  }
})()

const send = (method: string, params: Record<string, unknown> = {}): Promise<Reply> => {
  const bridge = window.send
  if (!bridge) {
    return Promise.resolve({ id: 0, error: { code: 'NO_IPC', message: 'нет моста IPC' } })
  }
  return bridge(method, params)
}

const SAMPLE = [
  '# marktext-rs',
  '',
  'Редактор Markdown: ядро на Rust, интерфейс на TypeScript.',
  '',
  '## Возможности',
  '',
  '- **Редактирование**: вся разметка видна для правки',
  '- **Просмотр**: только отформатированный текст без единого символа',
  '- *Курсив*, ~~зачёркнутый~~, `код`, [ссылки](https://example.org)',
  '- Вкладки: Ctrl+T, Ctrl+W, Ctrl+Tab, Ctrl+1…9',
  '- Нативное меню: Файл, Правка, Абзац, Форматирование',
  '',
  '> Кнопка режимов справа переключает Чтение / Редактирование / Фокус.',
  '',
  'Начните печатать…',
  ''
].join('\n')

const describe = (reply: Reply): string =>
  reply.error ? `${reply.error.code}: ${reply.error.message}` : 'готово'

interface Tab {
  id: number
  path: string | null
  name: string
  dirty: boolean
  state: EditorState
  /** Compartment декораций вкладки; режим исходника переключается по вкладке. */
  decorations: Compartment
  /** Compartment режимов §4.3 (read-only, focus, typewriter). */
  modes: Compartment
  /** Режимы вкладки: только чтение, focus, typewriter. */
  viewModes: ViewModes
  /** Закреплённая вкладка: стоит в начале полосы и не закрывается случайно. */
  pinned: boolean
  scrollTop: number
  /** Стартовая вкладка с примером: её заменяет первый открытый файл. */
  initial: boolean
  /** Кодировка файла (FR-FILE-4): по умолчанию utf-8. */
  encoding: string
  /** Переводы строк файла (FR-FILE-5): lf | crlf | cr. */
  lineEnding: string
  /** Был ли BOM в исходном файле. */
  bom: boolean
}

function boot(): void {
  const host = document.getElementById('editor')
  if (!host) return
  if (!window.ipc) {
    document.body.textContent = 'Нет моста IPC: страница открыта вне marktext-rs.'
    return
  }

  // Каталог локалей (§4.11): применяется сразу, пока идут остальные инициализации.
  void send('ui.locale').then(reply => {
    if (!reply.error && reply.ok) {
      const payload = reply.ok as { language: string; strings: Record<string, string> }
      applyLocale(payload.language, payload.strings)
    }
  })

  // Диагностические режимы грузятся динамически и не попадают в стартовый чанк.
  const mode = new URLSearchParams(location.search)
  const report = (payload: Record<string, unknown>): void => {
    void send('bench.report', payload)
  }
  if (mode.get('bench') === '1') {
    void import('./bench').then(({ runBench }) => runBench(host, report))
    return
  }
  if (mode.get('imecheck') === '1') {
    void import('./imecheck').then(({ runImeCheck }) => runImeCheck(host, report))
    return
  }
  if (mode.get('modescheck') === '1') {
    void import('./modescheck').then(({ runModesCheck }) => runModesCheck(host, report))
    return
  }
  if (mode.get('pastecheck') === '1') {
    void import('./pastecheck').then(({ runPasteCheck }) => runPasteCheck(host, report))
    return
  }

  const status = document.getElementById('status')
  const tabsEl = document.getElementById('tabs')
  const outlineEl = document.getElementById('outline')
  const tabMenu = document.getElementById('tab-menu')

  const renderOutline = (): void => {
    if (!outlineEl || !editor) return
    const items = extractOutline(editor.view.state)
    outlineEl.replaceChildren()
    const title = document.createElement('h2')
    title.textContent = 'Оглавление'
    outlineEl.append(title)
    for (const item of items) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = `ol-h${item.level}`
      button.textContent = item.text || `Заголовок ${item.level}`
      button.title = `К ${item.text || `заголовку ${item.level}`}`
      button.addEventListener('click', () => {
        editor.view.dispatch({ selection: { anchor: item.from }, scrollIntoView: true })
        editor.view.focus()
      })
      outlineEl.append(button)
    }
  }

  const setOutlineVisible = (visible: boolean): void => {
    if (!outlineEl) return
    outlineEl.hidden = !visible
    if (visible) renderOutline()
  }

  const toggleOutline = (): void => {
    if (!outlineEl) return
    setOutlineVisible(outlineEl.hidden)
    savePrefs({ outline: !outlineEl.hidden })
  }
  const insertMenu = document.getElementById('insert-menu')
  const renameLayer = document.getElementById('rename') as HTMLDivElement | null
  const renameForm = document.getElementById('rename-form') as HTMLFormElement | null
  const renameInput = document.getElementById('rename-input') as HTMLInputElement | null
  const imageDialog = document.getElementById('image-dialog')
  const imageForm = document.getElementById('image-form') as HTMLFormElement | null
  const imageInput = document.getElementById('image-input') as HTMLInputElement | null
  const imagePick = document.getElementById('image-pick')
  let imageTarget: ImageTarget | null = null
  let nextId = 1
  let active: Tab | null = null
  const tabs: Tab[] = []
  /**
   * Отложенная проверка орфографии (§4.12). Заглушка до инициализации настроек:
   * первый кадр редактора обновляет состояния раньше, чем пришёл снимок.
   */
  let scheduleSpelling: () => void = () => undefined
  /** Сочетание → команда: встроенная таблица плюс `keybindings.json` (§4.13). */
  let shortcutMap = new Map<string, string>()

  const editor: EditorHandle = createEditor({
    parent: host,
    doc: SAMPLE,
    deferLanguage: true,
    onChange: () => { if (active) markDirty(active) },
    onUpdate: () => { renderOutline(); scheduleSpelling() }
  })
  const meter = new LatencyMeter()

  // Стартовая вкладка показывает пример; первый открытый файл занимает её место.
  const initialDocument = createTabState(SAMPLE, { onChange: () => { if (active) markDirty(active); scheduleSessionSave() } })
  const initial: Tab = {
    id: nextId++,
    path: null,
    name: 'untitled.md',
    dirty: false,
    state: initialDocument.state,
    decorations: initialDocument.decorations,
    modes: initialDocument.modes,
    viewModes: { ...DEFAULT_MODES },
    pinned: false,
    scrollTop: 0,
    initial: true,
    encoding: 'utf-8',
    lineEnding: 'lf',
    bom: false
  }
  tabs.push(initial)
  active = initial
  // Стартовую вкладку ставим в состояние редактора сразу (как addTab): без
  // этого её компартменты декораций/режимов не в текущем состоянии вью, и
  // переключение режимов кнопкой (§4.3) на стартовой странице ничего не меняет.
  editor.view.setState(initialDocument.state)

  const log = (message: string): void => {
    void send('ui.log', { message })
  }

  const basename = baseName
  const displayName = (tab: Tab): string => tab.path ? basename(tab.path) : tab.name

  const showStatus = (note: string): void => {
    if (!status || !active) return
    const mark = active.dirty ? ' •' : ''
    const { p95, count } = meter.summary()
    const latency = count > 0 ? ` · ввод p95 ${p95.toFixed(1)} мс` : ''
    status.textContent = `${displayName(active)}${mark} · ${note}${latency}`
  }

  const applyTheme = (theme: string): void => {
    if (theme === 'system') delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = theme
    // Тема диаграмм §4.1.3: тёмная/светлая mermaid-тема из настроек.
    const dark = theme === 'system'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : document.documentElement.dataset.theme === 'dark' || isDarkPreset(theme)
    setWysiwygDiagramTheme(dark ? darkTheme : lightTheme)
  }
  interface PrefsPatch {
    theme?: string
    tabs?: boolean
    outline?: boolean
    sidebar?: boolean
    /** Путь к папке проекта; пустая строка закрывает проект. */
    project?: string
    [key: string]: unknown
  }

  const savePrefs = (patch: PrefsPatch): void => {
    void send('ui.prefs.set', patch)
  }

  // §4.10: пользовательский CSS, масштаб, скрытие полос прокрутки и стиль
  // заголовка применяются локально и хранятся в настройках ядра.
  let customSheet: CSSStyleSheet | null = null

  /** Разрешает только безопасный CSS: без `@import`, внешних `url()` и скриптов. */
  const sanitizeCss = (css: string): string => {
    const lines = css.split('\n').filter(line => !/^\s*@import\b/.test(line))
    const blocked =
      /url\(\s*(?:"|')?(?:https?:)?\/\/|\bjavascript:\s*\(?\s*"|url\(\s*"?data:\s*text\/html|expression\s*\(/i
    return lines.filter(line => !blocked.test(line)).join('\n')
  }

  const applyCustomCss = (css: string): void => {
    if (customSheet) {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
        sheet => sheet !== customSheet
      )
      customSheet = null
    }
    const safe = sanitizeCss(css ?? '')
    if (!safe.trim()) return
    try {
      const sheet = new CSSStyleSheet()
      sheet.replaceSync(safe) // сам отклоняет @import и неисполнимые правила
      customSheet = sheet
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
    } catch {
      // Сломанный CSS тихо игнорируется: хуже не сделать.
    }
  }

  const applyAppearance = (prefs: SettingsValues): void => {
    if (typeof prefs.customCss === 'string') applyCustomCss(prefs.customCss)
    if (typeof prefs.zoom === 'number' && prefs.zoom >= 50 && prefs.zoom <= 200) {
      document.documentElement.style.zoom = String(prefs.zoom / 100)
    }
    document.body.classList.toggle('hide-scrollbar', prefs.hideScrollbar === true)
    document.body.classList.toggle('native-titlebar', prefs.titleBarStyle === 'native')
  }

  /** Масштаб интерфейса (§4.10): 50–200%, по умолчанию 100. */
  let zoomLevel = 100

  const setZoom = (level: number): void => {
    zoomLevel = Math.max(50, Math.min(200, level))
    document.documentElement.style.zoom = String(zoomLevel / 100)
    savePrefs({ zoom: zoomLevel })
  }

  const updateTitle = (): void => {
    if (!active) return
    void send('window.title', { name: displayName(active), dirty: active.dirty })
  }

  /**
   * Декорации вкладки (§4.3): в просмотре (readOnly) прячется вся разметка —
   * ни одного символа; при правке декораций нет — видны все символы
   * форматирования. Определяется только состоянием просмотра; «Сменить
   * режим» больше нет, редактирование и есть разметка.
   */
  const applyDecorations = (tab: Tab): void => {
    if (tab !== active) return
    editor.setDecorations(tab.viewModes.readOnly, 'view', tab.decorations)
  }

  /**
   * Картинки резолвятся относительно каталога активной вкладки. После смены
   * пути перестраиваем декорации: виджеты уже созданы со старым base path.
   */
  const repath = (tab: Tab): void => {
    setDocumentPath(tab.path)
    applyDecorations(tab)
  }

  interface TabDrag {
    tab: Tab
    x: number
    y: number
    moved: boolean
  }

  let tabDrag: TabDrag | null = null
  let dropTabId: number | null = null

  const moveTab = (from: number, to: number): void => {
    if (from === to || from < 0 || to < 0) return
    const [tab] = tabs.splice(from, 1)
    tabs.splice(to, 0, tab)
    renderTabs()
  }

  const renderTabs = (): void => {
    if (!tabsEl) return
    tabsEl.replaceChildren()
    for (const tab of tabs) {
      const el = document.createElement('div')
      const classes = ['tab']
      if (tab === active) classes.push('active')
      if (tab.dirty) classes.push('dirty')
      if (tab.pinned) classes.push('pinned')
      el.className = classes.join(' ')
      el.setAttribute('role', 'tab')
      el.setAttribute('aria-selected', tab === active ? 'true' : 'false')
      el.dataset.tabId = String(tab.id)
      el.title = tab.path ?? displayName(tab)
      if (tab.pinned) {
        const pin = document.createElement('span')
        pin.className = 'tab-pin'
        pin.textContent = '📌'
        pin.setAttribute('aria-label', 'Закреплена')
        el.append(pin)
      }
      const name = document.createElement('span')
      name.className = 'tab-name'
      name.textContent = displayName(tab)
      const dot = document.createElement('span')
      dot.className = 'tab-dirty'
      dot.textContent = '•'
      const close = document.createElement('button')
      close.type = 'button'
      close.className = 'tab-close'
      close.title = 'Закрыть вкладку'
      close.setAttribute('aria-label', `Закрыть ${displayName(tab)}`)
      close.textContent = '×'
      close.addEventListener('click', event => {
        event.stopPropagation()
        void closeTab(tab)
      })
      el.addEventListener('mousedown', event => {
        if (event.button === 1) {
          event.preventDefault()
          if (!tab.pinned) void closeTab(tab)
        } else if (event.button === 0) {
          switchTo(tab)
          tabDrag = { tab, x: event.clientX, y: event.clientY, moved: false }
        }
      })
      el.addEventListener('contextmenu', event => {
        event.preventDefault()
        openTabMenu(tab, event.clientX, event.clientY)
      })

      el.append(dot, name, close)
      tabsEl.append(el)
    }
  }

  const hideTabMenu = (): void => {
    if (tabMenu) tabMenu.hidden = true
  }

  const menuButton = (
    label: string,
    action: () => void,
    disabled = false
  ): HTMLButtonElement => {
    const button = document.createElement('button')
    button.type = 'button'
    button.setAttribute('role', 'menuitem')
    button.textContent = label
    button.disabled = disabled
    button.addEventListener('click', () => {
      hideTabMenu()
      action()
    })
    return button
  }

  /** Ставит меню у точки вызова, не выпуская его за край окна. */
  const placeMenu = (menu: HTMLElement, x: number, y: number): void => {
    menu.hidden = false
    // Сначала фиксируем нулевую позицию: до неё меню лежит в потоке после
    // всех блоков, и getBoundingClientRect() мерял бы его «потоковую» точку.
    menu.style.left = '0px'
    menu.style.top = '0px'
    const box = menu.getBoundingClientRect()
    const { left, top } = clampMenuPoint(
      x,
      y,
      window.innerWidth,
      window.innerHeight,
      box.width,
      box.height
    )
    menu.style.left = `${left}px`
    menu.style.top = `${top}px`
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }

  const openTabMenu = (tab: Tab, x: number, y: number): void => {
    if (!tabMenu) return
    tabMenu.replaceChildren()
    tabMenu.append(
      menuButton('Закрыть', () => void closeTab(tab), tab.pinned),
      menuButton(
        'Закрыть остальные',
        () => {
          for (const other of [...tabs]) {
            if (other !== tab && !other.pinned) void closeTab(other)
          }
        },
        tabs.filter(other => other !== tab && !other.pinned).length === 0
      )
    )
    const divider = document.createElement('hr')
    tabMenu.append(
      divider,
      menuButton(tab.pinned ? 'Открепить' : 'Закрепить', () => togglePin(tab)),
      menuButton('Скопировать путь', () => void copyPath(tab), !tab.path),
      menuButton('Показать в проводнике', () => void reveal(tab), !tab.path),
      menuButton('Переименовать…', () => openRename(tab))
    )
    tabMenu.hidden = false
    placeMenu(tabMenu, x, y)
  }


  const menuItems = (): HTMLButtonElement[] =>
    tabMenu ? [...tabMenu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')] : []

  tabMenu?.addEventListener('keydown', event => {
    const items = menuItems()
    if (items.length === 0) return
    const index = items.findIndex(item => item === document.activeElement)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      items[(index + step + items.length) % items.length].focus()
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      const current = items[index < 0 ? 0 : index]
      current?.click()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      hideTabMenu()
      editor.view.focus()
    }
  })

  const switchTo = (tab: Tab): void => {
    hideTabMenu()
    hideInsertMenu()
    if (tab === active) return
    if (active) {
      active.state = editor.view.state
      active.scrollTop = editor.view.scrollDOM.scrollTop
    }
    active = tab
    editor.view.setState(tab.state)
    setDocumentPath(tab.path)
    applyDecorations(tab)
    editor.setModes(tab.viewModes, tab.modes)
    editor.view.scrollDOM.scrollTop = tab.scrollTop
    renderTabs()
    renderOutline()
    updateTitle()
    showStatus(tab.viewModes.readOnly ? 'только чтение' : 'готов')
    editor.view.focus()
    scheduleSpelling()
    scheduleSessionSave()
  }

  /**
   * Метки файлов на диске (FR-FILE-9): после открытия и сохранения запоминаем
   * размер и mtime, опрос раз в 2 секунды ловит внешние правки.
   */
  interface FileStamp {
    len: number
    modified: number | null
  }
  const fileStamps = new Map<number, FileStamp>()

  const captureStamp = async (tab: Tab): Promise<void> => {
    if (!tab.path) return
    const reply = await send('doc.stamp', { path: tab.path })
    if (reply.error) return
    fileStamps.set(tab.id, {
      len: Number(reply.ok?.len ?? 0),
      modified: reply.ok?.modified === null || reply.ok?.modified === undefined
        ? null
        : Number(reply.ok?.modified)
    })
  }

  /** Перезагружает вкладку с диска (FR-FILE-9); из диалога и из toast-действия. */
  const reloadTabFromDisk = async (tab: Tab): Promise<void> => {
    const fresh = await send('doc.openPath', { path: tab.path })
    if (fresh.error) {
      showToast(`${t('toast.reloadFailed')} «${displayName(tab)}»: ${describe(fresh)}`, {
        kind: 'error'
      })
      return
    }
    const text = String(fresh.ok?.text ?? '')
    const state = tab.state.update({
      changes: { from: 0, to: tab.state.doc.length, insert: text }
    })
    tab.state = state.state
    if (tab === active) {
      editor.view.setState(tab.state)
      repath(tab)
    }
    tab.dirty = false
    renderTabs()
    showStatus('перезагружен')
  }

  /** Проверяет, изменился ли файл на диске; если да — спрашивает о перезагрузке. */
  const checkExternalChanges = async (): Promise<void> => {
    for (const tab of [...tabs]) {
      if (!tab.path) continue
      const before = fileStamps.get(tab.id)
      if (!before) continue
      const reply = await send('doc.stamp', { path: tab.path })
      if (reply.error) continue
      const now: FileStamp = {
        len: Number(reply.ok?.len ?? 0),
        modified: reply.ok?.modified === null || reply.ok?.modified === undefined
          ? null
          : Number(reply.ok?.modified)
      }
      if (now.len === before.len && now.modified === before.modified) continue
      // Файл изменился снаружи: не затираем правки молча (§7.8 — toast с действием).
      fileStamps.set(tab.id, now)
      if (tab.dirty) {
        showStatus(`файл изменён на диске: ${displayName(tab)}`)
        showToast(`${t('toast.externalChange')} «${displayName(tab)}»`, {
          kind: 'error',
          action: {
            label: t('toast.reload'),
            onClick: () => {
              void reloadTabFromDisk(tab)
            }
          }
        })
        continue
      }
      const choice = await askClose(`Файл «${displayName(tab)}» изменён на диске. Перезагрузить?`)
      if (choice === 'cancel') continue
      await reloadTabFromDisk(tab)
    }
  }

  /** Автосохранение (FR-FILE-2): настройка и таймер отложенной записи. */
  let autoSave = false
  let autoSaveDelay = 5000
  let autoSaveTimer: number | null = null

  /** Рендер математики §4.1.3 (настройка `texMathDollars`). */
  let mathEnabled = true
  /** Темы mermaid §4.1.3 из настроек. */
  let lightTheme = 'default'
  let darkTheme = 'dark'

  /** Тёмная ли тема по имени пресета (токены `dark`, `night` и др.). */
  const isDarkPreset = (theme: string): boolean =>
    /dark|night|monokai|dracula|gruvbox-dark|kanagawa|obsidian|synthwave/.test(theme)

  const scheduleAutoSave = (): void => {
    if (!autoSave) return
    if (autoSaveTimer !== null) window.clearTimeout(autoSaveTimer)
    autoSaveTimer = window.setTimeout(() => {
      autoSaveTimer = null
      void autoSaveDirty()
    }, autoSaveDelay)
  }

  /** Сохраняет все изменённые вкладки с путём; без пути — не трогает. */
  const autoSaveDirty = async (): Promise<void> => {
    for (const tab of tabs) {
      if (!tab.dirty || !tab.path) continue
      await saveTab(tab)
    }
  }

  const markDirty = (tab: Tab): void => {
    if (tab.dirty) {
      scheduleAutoSave()
      return
    }
    tab.dirty = true
    tab.initial = false
    renderTabs()
    if (tab === active) {
      updateTitle()
      showStatus('изменён')
    }
    scheduleAutoSave()
  }

  const rememberActive = (): void => {
    if (!active) return
    active.state = editor.view.state
    active.scrollTop = editor.view.scrollDOM.scrollTop
  }

  let sessionTimer: number | null = null

  /** Снимок всех вкладок: после аварии ядро вернёт его при следующем запуске. */
  const sessionSnapshot = (): Record<string, unknown> => {
    rememberActive()
    return {
      active: active ? tabs.indexOf(active) : 0,
      tabs: tabs.map(tab => ({
        path: tab.path,
        name: tab.name,
        text: tab.state.doc.toString(),
        dirty: tab.dirty,
        pinned: tab.pinned,
        viewModes: tab.viewModes
      }))
    }
  }

  const scheduleSessionSave = (): void => {
    if (sessionTimer !== null) window.clearTimeout(sessionTimer)
    sessionTimer = window.setTimeout(() => {
      sessionTimer = null
      void send('session.save', sessionSnapshot())
    }, 1200)
  }

  const addTab = (options: {
    text?: string
    path?: string | null
    name?: string
    encoding?: string
    lineEnding?: string
    bom?: boolean
  }): Tab => {
    const path = options.path ?? null
    const tab: Tab = {
      id: nextId++,
      path,
      name: options.name ?? (path ? basename(path) : 'Без имени'),
      dirty: false,
      state: null as unknown as EditorState,
      decorations: null as unknown as Compartment,
      modes: null as unknown as Compartment,
      viewModes: { ...DEFAULT_MODES },
      pinned: false,
      scrollTop: 0,
      initial: false,
      encoding: options.encoding ?? 'utf-8',
      lineEnding: options.lineEnding ?? 'lf',
      bom: options.bom ?? false
    }
    const document = createTabState(options.text ?? '', {
      onChange: () => { markDirty(tab); scheduleSessionSave() }
    })
    tab.state = document.state
    tab.decorations = document.decorations
    tab.modes = document.modes
    tab.viewModes = { ...DEFAULT_MODES, readOnly: defaultOpenMode === 'read' }
    rememberActive()
    tabs.push(tab)
    active = tab
    editor.view.setState(tab.state)
    repath(tab)
    editor.setModes(tab.viewModes, tab.modes)
    editor.view.scrollDOM.scrollTop = 0
    renderTabs()
    updateTitle()
    showStatus('новая вкладка')
    editor.view.focus()
    scheduleSessionSave()
    void captureStamp(tab)
    return tab
  }

  const removeTab = (tab: Tab): void => {
    const index = tabs.indexOf(tab)
    if (index < 0) return
    tabs.splice(index, 1)
    if (tabs.length === 0) {
      // Последняя вкладка закрыта: остаётся пустая, окно не завершается.
      const fresh = addTab({ text: '' })
      fresh.name = 'Без имени'
      renderTabs()
      return
    }
    if (tab === active) {
      const neighbour = tabs[Math.min(index, tabs.length - 1)]
      active = null
      switchTo(neighbour)
    } else {
      renderTabs()
    }
  }

  const togglePin = (tab: Tab): void => {
    tab.pinned = !tab.pinned
    const index = tabs.indexOf(tab)
    if (index >= 0) tabs.splice(index, 1)
    if (tab.pinned) {
      const pinnedCount = tabs.filter(other => other.pinned).length
      tabs.splice(pinnedCount, 0, tab)
    } else {
      tabs.push(tab)
    }
    renderTabs()
    showStatus(tab.pinned ? 'закреплена' : 'откреплена')
  }

  let renameTarget: Tab | null = null

  const openRename = (tab: Tab): void => {
    if (!renameLayer || !renameInput) return
    renameTarget = tab
    renameInput.value = displayName(tab)
    renameLayer.hidden = false
    renameInput.focus()
    renameInput.select()
  }

  const closeRename = (): void => {
    renameTarget = null
    if (renameLayer) renameLayer.hidden = true
    editor.view.focus()
  }

  const applyRename = async (): Promise<void> => {
    const tab = renameTarget
    if (!tab) return
    const name = renameInput?.value.trim() ?? ''
    if (!name || name === displayName(tab)) {
      closeRename()
      return
    }
    if (tab.path) {
      const reply = await send('doc.rename', { path: tab.path, name })
      if (reply.error) {
        showStatus(describe(reply))
        return
      }
      tab.path = String(reply.ok?.path ?? tab.path)
      tab.name = basename(tab.path)
    } else {
      tab.name = name
    }
    closeRename()
    renderTabs()
    if (tab === active) {
      repath(tab)
      updateTitle()
    }
    showStatus('переименован')
  }

  /** Копирует путь в буфер; `navigator.clipboard` есть не всегда. */
  const copyPathValue = async (path: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(path)
      showStatus('путь скопирован')
    } catch {
      const area = document.createElement('textarea')
      area.value = path
      document.body.append(area)
      area.select()
      document.execCommand('copy')
      area.remove()
      showStatus('путь скопирован')
    }
  }

  const revealPath = async (path: string): Promise<void> => {
    const reply = await send('file.reveal', { path })
    showStatus(reply.error ? describe(reply) : 'каталог открыт')
  }

  const copyPath = async (tab: Tab): Promise<void> => {
    if (tab.path) await copyPathValue(tab.path)
  }

  const reveal = async (tab: Tab): Promise<void> => {
    if (tab.path) await revealPath(tab.path)
  }

  const askClose = async (message: string): Promise<string> => {
    const reply = await send('app.closeDecision', { message })
    if (reply.error) return 'cancel'
    return String(reply.ok?.choice ?? 'cancel')
  }

  const closeTab = async (tab: Tab): Promise<void> => {
    if (tab.pinned) {
      showStatus('вкладка закреплена')
      return
    }
    if (tab.dirty) {
      const choice = await askClose(`Вкладка «${displayName(tab)}» изменена.`)
      if (choice === 'cancel') return
      if (choice === 'save' && !(await saveTab(tab))) return
    }
    removeTab(tab)
    log(`tabs: осталось ${tabs.length}`)
  }

  const saveTab = async (tab: Tab): Promise<boolean> => {
    const state = tab === active ? editor.view.state : tab.state
    const text = state.doc.toString()
    const reply = tab.path
      ? await send('doc.save', {
          path: tab.path,
          text,
          encoding: tab.encoding,
          lineEnding: tab.lineEnding,
          bom: tab.bom
        })
      : await send('doc.saveAs', { text })
    if (reply.error) {
      if (reply.error.code !== 'CANCELLED') {
        showStatus(describe(reply))
        showToast(`${t('toast.saveFailed')} «${displayName(tab)}»: ${describe(reply)}`, {
          kind: 'error',
          action: { label: t('toast.retry'), onClick: () => void saveTab(tab) }
        })
      }
      return false
    }
    tab.path = String(reply.ok?.path ?? tab.path ?? '')
    tab.name = basename(tab.path)
    tab.dirty = false
    void rememberRecent(tab.path)
    void captureStamp(tab)
    if (autoSaveTimer !== null) {
      window.clearTimeout(autoSaveTimer)
      autoSaveTimer = null
    }
    renderTabs()
    if (tab === active) {
      repath(tab)
      updateTitle()
      showStatus('сохранён')
    }
    return true
  }

  const saveActive = async (saveAs: boolean): Promise<void> => {
    if (!active) return
    if (saveAs && active.path) active.path = null
    if (saveAs) active.name = 'Без имени'
    await saveTab(active)
  }

  /** «Сохранить все» (FR-FILE-2): изменённые вкладки с путём. */
  const saveAll = async (): Promise<void> => {
    const dirty = tabs.filter(tab => tab.dirty && tab.path)
    if (dirty.length === 0) {
      showStatus('нечего сохранять')
      return
    }
    let saved = 0
    for (const tab of dirty) {
      if (await saveTab(tab)) saved += 1
    }
    showStatus(`сохранено вкладок: ${saved}`)
  }

  /**
   * Экспорт в самостоятельный HTML (§4.8). Ядро разбирает текст, спрашивает
   * путь и пишет страницу. Параметры задаёт диалог экспорта (§7.7): `theme`
   * и `plain`.
   */
  /** Ошибка экспорта (§7.8): статус + toast без автозакрытия, повтор по кнопке. */
  const exportFailed = (kind: string, retry: () => void): void => {
    showToast(`${t('toast.exportFailed')} (${kind})`, {
      kind: 'error',
      action: { label: t('toast.retry'), onClick: retry }
    })
  }

  const exportHtml = async (theme: string, plain: boolean): Promise<void> => {
    if (!active) return
    const reply = await send('export.html', {
      text: active.state.doc.toString(),
      source: active.path,
      theme,
      plain
    })
    if (reply.error) {
      if (reply.error.code !== 'CANCELLED') {
        showStatus(describe(reply))
        exportFailed('html', () => void exportHtml(theme, plain))
      }
      return
    }
    const path = String(reply.ok?.path ?? '')
    showStatus(`экспортировано: ${basename(path)}`)
  }

  /** Системный диалог печати (§7.12): ядро печатает текущую страницу окна. */
  const printDocument = async (): Promise<void> => {
    if (!active) return
    const reply = await send('print.dialog')
    if (reply.error && reply.error.code !== 'CANCELLED') showStatus(describe(reply))
  }

  /** Экспорт в PDF (§4.8): ядро печатает страницу WebKit в выбранный файл. */
  const exportPdf = async (
    theme: string,
    pageSize: string,
    orientation: string,
    marginMm: number
  ): Promise<void> => {
    if (!active) return
    const reply = await send('export.pdf', {
      text: active.state.doc.toString(),
      source: active.path,
      theme,
      pageSize,
      orientation,
      marginMm
    })
    if (reply.error) {
      if (reply.error.code !== 'CANCELLED') {
        showStatus(describe(reply))
        exportFailed('pdf', () => void exportPdf(theme, pageSize, orientation, marginMm))
      }
      return
    }
    const path = String(reply.ok?.path ?? '')
    showStatus(`экспортировано: ${basename(path)}`)
  }

  /** Растровый экспорт PNG/JPEG (§4.8): страницу рисует движок WebView. */
  const exportImage = async (theme: string, format: string): Promise<void> => {
    if (!active) return
    showStatus(t('status.exporting'))
    const reply = await send('export.image', {
      text: active.state.doc.toString(),
      source: active.path,
      theme,
      format
    })
    if (reply.error) {
      if (reply.error.code !== 'CANCELLED') {
        showStatus(describe(reply))
        exportFailed(format, () => void exportImage(theme, format))
      }
      return
    }
    const path = String(reply.ok?.path ?? '')
    showStatus(`${t('status.exported')}: ${basename(path)}`)
  }

  /** Экспорт через pandoc (§4.8): формат выбирается в диалоге. */
  const exportPandoc = async (format: string): Promise<void> => {
    if (!active || !format) return
    const reply = await send('export.pandoc', {
      text: active.state.doc.toString(),
      source: active.path,
      format
    })
    if (reply.error) {
      showStatus(describe(reply))
      exportFailed(format, () => void exportPandoc(format))
      return
    }
    const path = String(reply.ok?.path ?? '')
    showStatus(`${t('status.exported')}: ${basename(path)}`)
  }

  // ---- «О программе» (§7.9): диагностика и ссылки ----
  const aboutDialog = document.getElementById('about')
  const aboutFacts = document.getElementById('about-facts')

  /** Подписи фактов диагностики: ключ ядра → строка локали. */
  const ABOUT_FACT_LABELS: Array<[string, string]> = [
    ['coreVersion', 'about.coreVersion'],
    ['os', 'about.os'],
    ['engine', 'about.engine'],
    ['engineVersion', 'about.engineVersion'],
    ['ipcSchema', 'about.ipcSchema'],
    ['theme', 'about.theme'],
    ['language', 'about.language'],
    ['configPath', 'about.configPath']
  ]

  const closeAbout = (): void => {
    if (aboutDialog) aboutDialog.hidden = true
    editor.view.focus()
  }

  const openAbout = async (): Promise<void> => {
    if (!aboutDialog || !aboutFacts) return
    const reply = await send('sys.diagnostics')
    if (reply.error || !reply.ok) {
      showStatus(describe(reply))
      return
    }
    const facts = reply.ok as Record<string, unknown>
    const version = document.getElementById('about-version')
    if (version) version.textContent = String(facts.appVersion ?? '')
    aboutFacts.replaceChildren(
      ...ABOUT_FACT_LABELS.filter(([key]) => facts[key] !== '' && facts[key] != null).map(
        ([key, label]) => {
          const row = document.createElement('div')
          const dt = document.createElement('dt')
          dt.textContent = t(label)
          const dd = document.createElement('dd')
          dd.textContent = String(facts[key])
          row.append(dt, dd)
          return row
        }
      )
    )
    aboutDialog.hidden = false
  }

  document.getElementById('about-close')?.addEventListener('click', closeAbout)
  document.getElementById('about-done')?.addEventListener('click', closeAbout)
  aboutDialog?.addEventListener('mousedown', event => {
    if (event.target === aboutDialog) closeAbout()
  })
  document.getElementById('about-logs')?.addEventListener('click', () => {
    void (async () => {
      const reply = await send('sys.diagnostics')
      const configPath = String(reply.ok?.configPath ?? '')
      if (configPath.length === 0) return
      // Журнал приложения — stderr (journald под .desktop); открываем каталог
      // конфигурации, где лежат preferences/session/window.
      void send('file.reveal', { path: configPath }).then(r => {
        if (r.error) showStatus(describe(r))
      })
    })()
  })
  document.getElementById('about-repo')?.addEventListener('click', () => {
    void (async () => {
      const reply = await send('sys.diagnostics')
      const url = String(reply.ok?.repository ?? '')
      if (url.length === 0) return
      void send('app.openUrl', { url }).then(r => {
        if (r.error) showStatus(describe(r))
      })
    })()
  })

  // ---- Настройки (§4.9, §7.6): окно, схема и применение без перезапуска ----
  const settingsDialog = document.getElementById('settings')
  const settingsFieldsHost = document.getElementById('settings-fields')
  /** Снимок всех 90 ключей из ядра: значения по умолчанию уже подставлены. */
  let settingsValues: SettingsValues = {}
  let settingsSchema: SettingsSchema | null = null
  let themeCatalog: Array<{ id: string; name: string }> = []
  /** Пользовательские сочетания (§4.13): показываются в своём разделе. */
  let keymapView: {
    bindings: Record<string, string>
    issues: Array<{ command: string; reason: string }>
  } | null = null

  /** Вид редактора: шрифт, размер, интервал и ширина колонки (§4.9). */
  const applyEditorAppearance = (values: SettingsValues): void => {
    const style = document.documentElement.style
    const set = (name: string, value: string): void => {
      if (value) style.setProperty(name, value)
      else style.removeProperty(name)
    }
    const text = (key: string): string =>
      typeof values[key] === 'string' ? String(values[key]).trim() : ''
    const number = (key: string): number | null =>
      typeof values[key] === 'number' ? Number(values[key]) : null
    set('--mtx-font-family', text('editorFontFamily'))
    set('--mtx-code-font-family', text('codeFontFamily'))
    const size = number('fontSize')
    set('--mtx-font-size', size ? `${size}px` : '')
    const codeSize = number('codeFontSize')
    set('--mtx-code-font-size', codeSize ? `${codeSize}px` : '')
    const lineHeight = number('lineHeight')
    set('--mtx-line-height', lineHeight ? String(lineHeight) : '')
    set('--mtx-line-width', text('editorLineWidth'))
  }

  /** Одно значение изменили в окне настроек: сохранить и применить сразу. */
  const applySetting = (key: string, value: unknown): void => {
    switch (key) {
      case 'theme':
        if (typeof value === 'string') dispatchCommand(`theme.${value}`)
        break
      case 'language':
        if (typeof value === 'string') dispatchCommand(`language.${value}`)
        break
      case 'zoom':
        if (typeof value === 'number') {
          zoomLevel = Math.max(50, Math.min(200, value))
          document.documentElement.style.zoom = String(zoomLevel / 100)
        }
        break
      case 'customCss':
        if (typeof value === 'string') applyCustomCss(value)
        break
      case 'hideScrollbar':
        document.body.classList.toggle('hide-scrollbar', value === true)
        break
      case 'titleBarStyle':
        document.body.classList.toggle('native-titlebar', value === 'native')
        break
      case 'autoSave':
        autoSave = value === true
        break
      case 'texMathDollars':
        mathEnabled = value !== false
        editor.view.dispatch({ effects: setMathEnabled.of(mathEnabled) })
        break
      case 'mermaidLightTheme':
        if (typeof value === 'string' && value) {
          lightTheme = value
          applyTheme(typeof settingsValues.theme === 'string' ? settingsValues.theme : 'system')
        }
        break
      case 'mermaidDarkTheme':
        if (typeof value === 'string' && value) {
          darkTheme = value
          applyTheme(typeof settingsValues.theme === 'string' ? settingsValues.theme : 'system')
        }
        break
      case 'autoSaveDelay':
        if (typeof value === 'number' && value >= 500) autoSaveDelay = value
        break
      case 'defaultOpenMode':
        defaultOpenMode = normalizeOpenMode(typeof value === 'string' ? value : 'edit')
        break
      case 'fileSortBy':
        treeSortBy = normalizeSortBy(typeof value === 'string' ? value : 'title')
        break
      case 'fileSortOrder':
        treeSortDesc = value === 'desc'
        break
      case 'spellcheckerEnabled':
      case 'spellcheckerNoUnderline':
      case 'spellcheckerLanguage':
        applySpellSettings()
        break
      case 'editorFontFamily':
      case 'codeFontFamily':
      case 'fontSize':
      case 'codeFontSize':
      case 'lineHeight':
      case 'editorLineWidth':
        applyEditorAppearance({ ...settingsValues, [key]: value })
        break
      default:
        break
    }
  }

  /** Применяет снимок настроек целиком: запуск, сброс, импорт. */
  const applySettingsSnapshot = (options: { project?: boolean } = {}): void => {
    const prefs = settingsValues
    defaultOpenMode = normalizeOpenMode(
      typeof prefs.defaultOpenMode === 'string' ? prefs.defaultOpenMode : null
    )
    autoSave = prefs.autoSave === true
    treeSortBy = normalizeSortBy(typeof prefs.fileSortBy === 'string' ? prefs.fileSortBy : null)
    treeSortDesc = prefs.fileSortOrder === 'desc'
    applyAppearance(prefs)
    applyEditorAppearance(prefs)
    if (typeof prefs.autoSaveDelay === 'number' && prefs.autoSaveDelay >= 500) {
      autoSaveDelay = prefs.autoSaveDelay
    }
    if (typeof prefs.theme === 'string') applyTheme(prefs.theme)
    if (typeof prefs.zoom === 'number' && prefs.zoom >= 50 && prefs.zoom <= 200) {
      zoomLevel = prefs.zoom
    }
    document.body.classList.toggle('tabs-hidden', prefs.tabs === false)
    document.body.classList.toggle('spell-off', prefs.spellcheckerEnabled === false)
    document.body.classList.toggle(
      'spell-no-underline',
      prefs.spellcheckerNoUnderline === true
    )
    scheduleSpelling()
    if (prefs.outline === true) setOutlineVisible(true)
    if (prefs.sidebar === true) setSidebarVisible(true)
    if (options.project && typeof prefs.project === 'string' && prefs.project) {
      void restoreProject(prefs.project)
    }
  }

  /** Читает снимок настроек из ядра и применяет его. */
  const loadPreferences = (options: { project?: boolean } = {}): Promise<void> =>
    send('ui.prefs.get').then(reply => {
      settingsValues = { ...((reply.ok ?? {}) as SettingsValues) }
      applySettingsSnapshot(options)
    })

  const setSettingsStatus = (text: string): void => {
    const status = document.getElementById('settings-status')
    if (!status) return
    status.textContent = text
    status.hidden = !text
  }

  /** Читает действующие сочетания клавиш из ядра. */
  const loadKeymap = async (): Promise<void> => {
    const reply = await send('keymap.get')
    if (reply.error || !reply.ok) return
    const bindings = (reply.ok.bindings ?? {}) as Record<string, string>
    const issues = Array.isArray(reply.ok.issues)
      ? (reply.ok.issues as Array<Record<string, unknown>>).map(issue => ({
          command: String(issue.command ?? ''),
          reason: String(issue.reason ?? '')
        }))
      : []
    keymapView = { bindings, issues }
  }

  /** Пересобирает таблицу сочетаний: каталог команд плюс замены из файла. */
  const rebuildShortcutMap = (): void => {
    shortcutMap = buildShortcutMap(catalog, keymapView?.bindings ?? {})
  }

  /** Перерисовывает поля формы по текущему разделу и снимку значений. */
  const renderSettingsDialog = (): void => {
    if (!settingsFieldsHost || !settingsSchema) return
    renderSettings({
      host: settingsFieldsHost,
      schema: settingsSchema,
      values: settingsValues,
      themes: themeCatalog,
      keymap: keymapView,
      commandTitle: (id: string) => catalog.find(item => item.id === id)?.title ?? id,
      onChange: (key, value) => {
        settingsValues[key] = value
        savePrefs({ [key]: value })
        applySetting(key, value)
      }
    })
  }

  const closeSettings = (): void => {
    if (settingsDialog) settingsDialog.hidden = true
    setSettingsStatus('')
  }

  /** Окно настроек: схема и список тем запрашиваются один раз. */
  const openSettings = async (): Promise<void> => {
    if (!settingsDialog) return
    if (!settingsSchema) {
      const reply = await send('settings.schema')
      if (reply.error || !reply.ok) {
        showStatus(describe(reply))
        return
      }
      settingsSchema = reply.ok as unknown as SettingsSchema
    }
    if (!keymapView) await loadKeymap()
    if (themeCatalog.length === 0) {
      const reply = await send('theme.list')
      const items = Array.isArray(reply.ok?.themes) ? (reply.ok?.themes as Array<Record<string, unknown>>) : []
      themeCatalog = items
        .map(theme => ({
          id: String(theme.id ?? ''),
          name: String(theme.title ?? theme.name ?? theme.id ?? '')
        }))
        .filter(theme => theme.id.length > 0)
    }
    renderSettingsDialog()
    settingsDialog.hidden = false
  }

  document.getElementById('settings-close')?.addEventListener('click', closeSettings)
  document.getElementById('settings-done')?.addEventListener('click', closeSettings)
  settingsDialog?.addEventListener('mousedown', event => {
    if (event.target === settingsDialog) closeSettings()
  })

  document.getElementById('settings-import')?.addEventListener('click', () => {
    void (async () => {
      const reply = await send('settings.importMarkText')
      if (reply.error) {
        setSettingsStatus(describe(reply))
        return
      }
      setSettingsStatus(importSummary((reply.ok ?? {}) as Record<string, unknown>))
      await loadPreferences()
      await loadKeymap()
      rebuildShortcutMap()
      renderSettingsDialog()
    })()
  })

  document.getElementById('settings-reset')?.addEventListener('click', () => {
    void (async () => {
      const reply = await send('settings.reset')
      if (reply.error) {
        setSettingsStatus(describe(reply))
        return
      }
      settingsValues = { ...((reply.ok ?? {}) as SettingsValues) }
      applySettingsSnapshot()
      renderSettingsDialog()
      setSettingsStatus('')
    })()
  })

  // ---- Проверка орфографии (§4.12): подсветка, «в словарь», отключение ----
  let spellTimer: number | null = null
  /** Есть ли системный словарь: без него подсвечивать нечего. */
  let spellDictionary = false

  const spellLanguage = (): string =>
    typeof settingsValues.spellcheckerLanguage === 'string'
      ? settingsValues.spellcheckerLanguage
      : 'en'

  const spellEnabled = (): boolean => settingsValues.spellcheckerEnabled !== false

  /** Настройки орфографии применяются сразу: классы тела и новая проверка. */
  const applySpellSettings = (): void => {
    document.body.classList.toggle('spell-off', !spellEnabled())
    document.body.classList.toggle(
      'spell-no-underline',
      settingsValues.spellcheckerNoUnderline === true
    )
    if (!spellEnabled()) editor.view.dispatch({ effects: setMisspelled.of([]) })
    scheduleSpelling()
  }

  scheduleSpelling = (): void => {
    if (spellTimer !== null) window.clearTimeout(spellTimer)
    spellTimer = window.setTimeout(() => {
      spellTimer = null
      void runSpelling()
    }, 800)
  }

  /** Спрашивает ядро о неизвестных словах и ставит декорации активной вкладке. */
  const runSpelling = async (): Promise<void> => {
    if (!active || !spellEnabled()) return
    const text = editor.view.state.doc.toString()
    // Очень длинные документы не проверяем: ответ придёт позже ввода.
    if (text.length > 400_000) return
    const reply = await send('spell.check', { text, language: spellLanguage() })
    if (reply.error) return
    spellDictionary = reply.ok?.dictionary === true
    const words = Array.isArray(reply.ok?.words)
      ? (reply.ok?.words as unknown[]).filter((word): word is string => typeof word === 'string')
      : []
    editor.view.dispatch({ effects: setMisspelled.of(spellDictionary ? words : []) })
    active.state = editor.view.state
  }

  /** Пункт «В словарь»: слово под курсором или первое слово выделения. */
  const addWordToDictionary = async (): Promise<void> => {
    const selection = editor.view.state.selection.main
    const text = editor.view.state.doc.toString()
    const word =
      selection.empty
        ? wordAt(text, selection.head)
        : wordAt(text.slice(selection.from, selection.to), 0)
    if (!word) {
      showStatus(t('status.noWord'))
      return
    }
    const reply = await send('spell.add', { word, language: spellLanguage() })
    if (reply.error) {
      showStatus(describe(reply))
      return
    }
    showStatus(`${t('status.wordAdded')}: ${word}`)
    await runSpelling()
  }

  // Диалог экспорта (§7.7): формат, параметры PDF, тема страницы.
  const exportDialog = document.getElementById('export-dialog')
  const exportForm = document.getElementById('export-form') as HTMLFormElement | null
  const exportSelect = (id: string): HTMLSelectElement | null =>
    document.getElementById(id) as HTMLSelectElement | null

  const closeExportDialog = (): void => {
    if (exportDialog) exportDialog.hidden = true
  }

  /** Блоки диалога зависят от формата: у PDF — лист, у pandoc — его форматы. */
  const syncExportBlocks = (): void => {
    const format = valueOf('export-format', 'html')
    const pdfBlock = document.getElementById('export-pdf-options')
    if (pdfBlock) pdfBlock.hidden = format !== 'pdf'
    const pandocBlock = document.getElementById('export-pandoc-block')
    if (pandocBlock) pandocBlock.hidden = format !== 'pandoc'
  }

  /**
   * Список форматов pandoc (§7.7): спрашивается один раз, доступность
   * проверяется запуском `pandoc --version` в ядре.
   */
  let pandocCatalogLoaded = false
  const loadPandocFormats = async (): Promise<void> => {
    if (pandocCatalogLoaded) return
    pandocCatalogLoaded = true
    const select = exportSelect('export-pandoc')
    const reply = await send('export.pandocCatalog')
    const formats = Array.isArray(reply.ok?.formats)
      ? (reply.ok?.formats as Array<Record<string, unknown>>)
      : []
    if (select) {
      select.replaceChildren()
      for (const item of formats) {
        const option = document.createElement('option')
        option.value = String(item.id ?? '')
        option.textContent = String(item.title ?? option.value)
        select.append(option)
      }
    }
    const missing = document.getElementById('export-pandoc-missing')
    if (missing) missing.hidden = reply.ok?.available === true
    if (select) select.disabled = reply.ok?.available !== true
  }

  const openExportDialog = (format: string): void => {
    if (!active) return
    // Тема по умолчанию — текущее оформление окна.
    const theme = document.documentElement.dataset.theme ?? 'auto'
    const set = (id: string, value: string): void => {
      const select = exportSelect(id)
      if (select) select.value = value
    }
    set('export-format', format)
    set('export-theme', theme)
    syncExportBlocks()
    void loadPandocFormats()
    if (exportDialog) exportDialog.hidden = false
  }

  const valueOf = (id: string, fallback: string): string =>
    exportSelect(id)?.value ?? fallback

  exportForm?.addEventListener('submit', event => {
    event.preventDefault()
    closeExportDialog()
    const format = valueOf('export-format', 'html')
    const theme = valueOf('export-theme', 'auto')
    if (format === 'png' || format === 'jpeg') {
      void exportImage(theme, format)
    } else if (format === 'pandoc') {
      void exportPandoc(valueOf('export-pandoc', ''))
    } else if (format === 'pdf') {
      void exportPdf(
        theme,
        valueOf('export-page', 'a4'),
        valueOf('export-orientation', 'portrait'),
        Number(valueOf('export-margin', '10'))
      )
    } else {
      void exportHtml(theme, format === 'plain')
    }
  })

  document.getElementById('export-format')?.addEventListener('change', syncExportBlocks)
  document.getElementById('export-cancel')?.addEventListener('click', closeExportDialog)
  exportDialog?.addEventListener('mousedown', event => {
    if (event.target === exportDialog) closeExportDialog()
  })

  const focusExisting = (path: string): boolean => {
    const found = tabs.find(tab => tab.path === path)
    if (!found) return false
    switchTo(found)
    return true
  }

  /** Режим открытия нового документа: `edit` или `read` (настройка defaultOpenMode). */
  let defaultOpenMode: 'edit' | 'read' = 'edit'

  /** Недавние документы (FR-FILE-7): список путей, свежие сверху. */
  let recentDocuments: string[] = []

  const rememberRecent = async (path: string): Promise<void> => {
    if (!path) return
    const reply = await send('recent.add', { path })
    if (!reply.error && Array.isArray(reply.ok?.items)) {
      recentDocuments = (reply.ok?.items as unknown[]).filter(
        (item): item is string => typeof item === 'string'
      )
    }
  }

  /** Открывает недавний документ по пути из списка. */
  const openRecent = async (path: string): Promise<void> => {
    await openPath(path)
  }

  /** Меню «Недавние»: до 12 путей, свежие сверху (FR-FILE-7). */
  const openRecentMenu = (): void => {
    if (!tabMenu) return
    tabMenu.replaceChildren()
    if (recentDocuments.length === 0) {
      tabMenu.append(menuButton('Недавних документов нет', () => undefined, true))
    } else {
      for (const path of recentDocuments.slice(0, 12)) {
        tabMenu.append(menuButton(basename(path), () => void openRecent(path)))
      }
    }
    const rect = tabMenu.getBoundingClientRect()
    placeMenu(tabMenu, 24, 60)
    void rect
  }

  /**
   * Кладёт прочитанный документ в интерфейс: стартовую вкладку-пример заменяет,
   * иначе открывает новую. Общий путь для диалога, дерева, quick open и броска.
   */
  const insertDocument = (
    path: string,
    text: string,
    meta: { encoding?: string; lineEnding?: string; bom?: boolean } = {}
  ): void => {
    if (focusExisting(path)) return
    const replacement = tabs.length === 1 && tabs[0].initial && !tabs[0].dirty
    if (!replacement) {
      addTab({ text, path, ...meta })
      return
    }
    const document = createTabState(text, {
      onChange: () => { if (active) markDirty(active); scheduleSessionSave() }
    })
    const tab = tabs[0]
    tab.path = path
    tab.name = basename(path)
    tab.dirty = false
    tab.initial = false
    tab.state = document.state
    tab.decorations = document.decorations
    tab.modes = document.modes
    tab.viewModes = { ...DEFAULT_MODES, readOnly: defaultOpenMode === 'read' }
    tab.encoding = meta.encoding ?? 'utf-8'
    tab.lineEnding = meta.lineEnding ?? 'lf'
    tab.bom = meta.bom ?? false
    void captureStamp(tab)
    active = tab
    editor.view.setState(tab.state)
    repath(tab)
    editor.setModes(tab.viewModes, tab.modes)
    renderTabs()
    updateTitle()
    showStatus('открыт')
  }

  /** Открывает файл по известному пути: без диалога, как из дерева проекта. */
  const openPath = async (path: string): Promise<void> => {
    if (focusExisting(path)) return
    const reply = await send('doc.openPath', { path })
    if (reply.error) {
      showStatus(describe(reply))
      return
    }
    insertDocument(String(reply.ok?.path ?? path), String(reply.ok?.text ?? ''), {
      encoding: String(reply.ok?.encoding ?? 'utf-8'),
      lineEnding: String(reply.ok?.lineEnding ?? 'lf'),
      bom: Boolean(reply.ok?.bom)
    })
    void rememberRecent(String(reply.ok?.path ?? path))
    log(`tabs: открыт ${path}`)
  }

  const openViaDialog = async (): Promise<void> => {
    const reply = await send('doc.open')
    if (reply.error) {
      if (reply.error.code !== 'CANCELLED') showStatus(describe(reply))
      return
    }
    const path = String(reply.ok?.path ?? '')
    insertDocument(path, String(reply.ok?.text ?? ''), {
      encoding: String(reply.ok?.encoding ?? 'utf-8'),
      lineEnding: String(reply.ok?.lineEnding ?? 'lf'),
      bom: Boolean(reply.ok?.bom)
    })
    log(`tabs: открыт ${path}`)
  }

  const formatBlock = (kind: 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'paragraph' | 'quote' | 'ul' | 'ol' | 'task'): void => {
    const view = editor.view
    const { from, to } = view.state.selection.main
    const first = view.state.doc.lineAt(from).number
    const last = view.state.doc.lineAt(to).number
    const changes: { from: number; to: number; insert: string }[] = []
    let listIndex = 1
    for (let number = first; number <= last; number += 1) {
      const line = view.state.doc.line(number)
      const match = line.text.match(/^(\s*)(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ x]\]\s+)?|\d+\.\s+)?/)
      const indent = match?.[1] ?? ''
      const body = line.text.slice(match?.[0].length ?? 0)
      let prefix = ''
      if (kind === 'paragraph') prefix = ''
      else if (kind === 'quote') prefix = '> '
      else if (kind === 'ul') prefix = '- '
      else if (kind === 'task') prefix = '- [ ] '
      else if (kind === 'ol') prefix = `${listIndex++}. `
      else prefix = `${'#'.repeat(Number(kind.slice(1)))} `
      changes.push({ from: line.from, to: line.to, insert: indent + prefix + body })
    }
    view.dispatch({ changes, scrollIntoView: true })
    editor.view.focus()
    if (active) markDirty(active)
  }

  const applyInline = (kind: InlineKind): void => {
    applyFormat(editor.view, formatSelection(editor.view.state, kind))
    editor.view.focus()
    if (active) markDirty(active)
  }

  /**
   * Применяет операцию таблицы (FR-EDIT-11). Операции возвращают `null`, когда
   * применить их нельзя (курсор не в таблице, последний столбец, последняя
   * строка данных) — тогда просто ничего не делаем и говорим об этом в статусе.
   */
  const applyTable = (
    build: (state: EditorState, line: number, column: number) => TableSpec | null
  ): void => {
    const state = editor.view.state
    const line = state.doc.lineAt(state.selection.main.head).number
    const column = columnAt(state, line)
    const spec = build(state, line, column)
    if (!spec) {
      showStatus('не таблица или операция неприменима')
      return
    }
    applyFormat(editor.view, spec)
    editor.view.focus()
    if (active) markDirty(active)
  }

  const applyTableAlignment = (): void => {
    const state = editor.view.state
    const line = state.doc.lineAt(state.selection.main.head).number
    const column = columnAt(state, line)
    const table = tableAt(state, line)
    if (!table) {
      showStatus('не таблица')
      return
    }
    const align = nextAlign(table.aligns[column] ?? 'default')
    const spec = setAlignment(state, line, column, align)
    if (!spec) return
    applyFormat(editor.view, spec)
    editor.view.focus()
    if (active) markDirty(active)
    showStatus(`выравнивание: ${align}`)
  }

  const applyLink = (image: boolean): void => {
    applyFormat(editor.view, insertLinkSelection(editor.view.state, image))
    editor.view.focus()
    if (active) markDirty(active)
  }

  const insertBlock = (template: string, caret: number): void => {
    const view = editor.view
    view.dispatch({
      ...blockInsertSpec(view.state, template, caret),
      userEvent: 'input.insert',
      scrollIntoView: true
    })
    view.focus()
    if (active) markDirty(active)
  }

  const hideInsertMenu = (): void => {
    if (insertMenu) insertMenu.hidden = true
  }

  const openInsertMenu = (): void => {
    if (!insertMenu) return
    insertMenu.replaceChildren()
    for (const template of QUICK_INSERT_TEMPLATES) {
      const button = document.createElement('button')
      button.type = 'button'
      button.setAttribute('role', 'menuitem')
      button.textContent = template.label
      button.addEventListener('click', () => {
        hideInsertMenu()
        insertBlock(template.template, template.caret)
      })
      insertMenu.append(button)
    }
    insertMenu.hidden = false

    const coords = editor.view.coordsAtPos(editor.view.state.selection.main.head)
    const box = insertMenu.getBoundingClientRect()
    const x = coords?.left ?? 90
    const y = coords?.bottom ?? 70
    const { left, top } = clampMenuPoint(x, y, window.innerWidth, window.innerHeight, box.width, box.height)
    insertMenu.style.left = `${left}px`
    insertMenu.style.top = `${top}px`
    insertMenu.querySelector<HTMLButtonElement>('button')?.focus()
  }

  insertMenu?.addEventListener('keydown', event => {
    const items = [...insertMenu.querySelectorAll<HTMLButtonElement>('button')]
    if (items.length === 0) return
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      items[(index + step + items.length) % items.length].focus()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      hideInsertMenu()
      editor.view.focus()
    }
  })

  const copySelection = async (cut: boolean): Promise<void> => {
    const view = editor.view
    const { from, to } = view.state.selection.main
    const text = view.state.doc.sliceString(from, to)
    try {
      await navigator.clipboard.writeText(text)
      if (cut && text) view.dispatch({ changes: { from, to, insert: '' }, selection: { anchor: from } })
      if (cut && active) markDirty(active)
    } catch {
      showStatus('буфер обмена недоступен')
    }
  }

  /** Копирует выделение как HTML (FR-EDIT-8); rich text добавляет plain-фолбэк. */
  const copyHtmlSelection = async (rich: boolean): Promise<void> => {
    const view = editor.view
    const { from, to } = view.state.selection.main
    const text = view.state.doc.sliceString(from, to)
    if (!text) {
      showStatus('выделите текст')
      return
    }
    const reply = await send('markdown.toHtml', { text })
    if (reply.error) {
      showStatus(describe(reply))
      return
    }
    const html = String(reply.ok?.html ?? '')
    try {
      const items: Record<string, Blob> = {
        'text/html': new Blob([html], { type: 'text/html' })
      }
      if (rich) items['text/plain'] = new Blob([text], { type: 'text/plain' })
      await navigator.clipboard.write([new ClipboardItem(items)])
    } catch {
      await navigator.clipboard.writeText(html)
    }
    showStatus('скопировано как HTML')
  }

  const pasteFromClipboard = async (): Promise<void> => {
    try {
      const text = await navigator.clipboard.readText()
      if (!text) return
      const view = editor.view
      const { from, to } = view.state.selection.main
      view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length } })
      if (active) markDirty(active)
    } catch {
      showStatus('буфер обмена недоступен')
    }
  }

  /** Применяет режимы §4.3 к активной вкладке и сохраняет их в снимке сессии. */
  const applyViewModes = (patch: Partial<ViewModes>): void => {
    if (!active) return
    active.viewModes = { ...active.viewModes, ...patch }
    editor.setModes(active.viewModes, active.modes)
    applyDecorations(active)
    const labels: string[] = []
    if (active.viewModes.readOnly) labels.push('только чтение')
    if (active.viewModes.focus) labels.push('focus')
    if (active.viewModes.typewriter) labels.push('typewriter')
    showStatus(labels.length > 0 ? labels.join(', ') : 'готов')
    scheduleSessionSave()
  }

  const toggleReadOnly = (): void => applyViewModes({ readOnly: !active?.viewModes.readOnly })
  const toggleFocus = (): void => applyViewModes({ focus: !active?.viewModes.focus })
  const toggleTypewriter = (): void => applyViewModes({ typewriter: !active?.viewModes.typewriter })

  // Кнопка режимов (§4.3): цикл Чтение → Редактирование → Фокус, по
  // умолчанию — чтение. Иконки копируют паттерн Obsidian — одна кнопка,
  // клик переключает состояние.
  const modeBtn = document.getElementById('mode-btn')
  const MODE_ICON: Record<string, string> = {
    editing:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
    reading:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8 11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
    focus:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>'
  }
  const MODE_STATES: Array<'editing' | 'reading' | 'focus'> = ['reading', 'editing', 'focus']
  let modeIndex = 0
  const applyMode = (mode: 'editing' | 'reading' | 'focus'): void => {
    if (!modeBtn) return
    modeBtn.innerHTML = MODE_ICON[mode]
    modeBtn.title = t(
      mode === 'editing' ? 'view.mode.edit' : mode === 'reading' ? 'view.mode.read' : 'view.mode.focus'
    )
    if (mode === 'editing') applyViewModes({ readOnly: false, focus: false })
    else if (mode === 'reading') applyViewModes({ readOnly: true, focus: false })
    else applyViewModes({ readOnly: false, focus: true })
  }
  modeBtn?.addEventListener('click', () => {
    modeIndex = (modeIndex + 1) % MODE_STATES.length
    applyMode(MODE_STATES[modeIndex])
  })
  applyMode(MODE_STATES[modeIndex])

  // ---- Поиск и замена по документу (FR-SEARCH-1) ----

  const findBar = document.getElementById('find')
  const findInput = document.getElementById('find-input') as HTMLInputElement | null
  const findCount = document.getElementById('find-count')
  const findReplacement = document.getElementById('find-replacement') as HTMLInputElement | null
  const findReplaceRow = document.getElementById('find-replace-row')

  const findOptions = { caseSensitive: false, regexp: false, wholeWord: false }
  let found: MatchRange[] = []
  let foundIndex = -1

  const currentQuery = (): SearchQuery => ({
    text: findInput?.value ?? '',
    ...findOptions
  })

  const updateFindCount = (): void => {
    if (!findCount) return
    if (!findInput?.value) {
      findCount.textContent = ''
      findCount.classList.remove('empty')
      return
    }
    if (found.length === 0) {
      findCount.textContent = 'нет'
      findCount.classList.add('empty')
      return
    }
    findCount.classList.remove('empty')
    findCount.textContent = `${foundIndex + 1}/${found.length}`
  }

  const selectMatch = (index: number): void => {
    const match = found[index]
    if (!match) return
    foundIndex = index
    editor.view.dispatch({
      selection: { anchor: match.from, head: match.to },
      scrollIntoView: true
    })
    updateFindCount()
  }

  /** Пересчитывает совпадения и подсветку; курсор остаётся на месте. */
  const applySearch = (): void => {
    const query = currentQuery()
    found = findMatches(editor.view.state.doc.toString(), query)
    editor.view.dispatch({ effects: setSearchQuery.of(query.text ? query : null) })
    const cursor = editor.view.state.selection.main
    foundIndex = found.length > 0 ? nextMatchIndex(found, cursor.from, 1) : -1
    updateFindCount()
  }

  const findStep = (direction: 1 | -1): void => {
    if (!findBar || findBar.hidden) {
      openFind('find')
      return
    }
    if (found.length === 0) {
      applySearch()
      return
    }
    const selection = editor.view.state.selection.main
    const cursor = direction === 1 ? selection.to : selection.from
    selectMatch(nextMatchIndex(found, cursor, direction))
  }

  const openFind = (mode: 'find' | 'replace' = 'find'): void => {
    if (!findBar || !findInput) return
    findBar.hidden = false
    if (findReplaceRow) findReplaceRow.hidden = mode !== 'replace'
    // Выделенный текст в пределах строки подставляется в запрос.
    const selection = editor.view.state.selection.main
    if (!findInput.value && !selection.empty) {
      const selected = editor.view.state.sliceDoc(selection.from, selection.to)
      if (selected && !selected.includes('\n')) findInput.value = selected
    }
    applySearch()
    findInput.focus()
    findInput.select()
    if (mode === 'replace') findReplacement?.focus()
  }

  const closeFind = (): void => {
    if (!findBar || findBar.hidden) return
    findBar.hidden = true
    found = []
    foundIndex = -1
    editor.view.dispatch({ effects: setSearchQuery.of(null) })
    editor.view.focus()
  }

  const replaceCurrent = (): void => {
    const match = found[foundIndex]
    if (!match) return
    const text = expandReplacement(findReplacement?.value ?? '', match)
    editor.view.dispatch({
      changes: { from: match.from, to: match.to, insert: text },
      userEvent: 'input.replace'
    })
    applySearch()
    findInput?.focus()
  }

  const replaceAll = (): void => {
    const all = findMatches(editor.view.state.doc.toString(), currentQuery())
    if (all.length === 0) {
      showStatus('нет совпадений')
      return
    }
    const replacement = findReplacement?.value ?? ''
    editor.view.dispatch({
      changes: all.map(match => ({
        from: match.from,
        to: match.to,
        insert: expandReplacement(replacement, match)
      })),
      userEvent: 'input.replace'
    })
    showStatus(`заменено: ${all.length}`)
    applySearch()
    findInput?.focus()
  }

  findInput?.addEventListener('input', applySearch)
  findInput?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault()
      findStep(event.shiftKey ? -1 : 1)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      closeFind()
    }
  })
  findReplacement?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault()
      replaceCurrent()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      closeFind()
    }
  })
  document.getElementById('find-next')?.addEventListener('click', () => findStep(1))
  document.getElementById('find-prev')?.addEventListener('click', () => findStep(-1))
  document.getElementById('find-close')?.addEventListener('click', closeFind)
  document.getElementById('find-replace')?.addEventListener('click', replaceCurrent)
  document.getElementById('find-replace-all')?.addEventListener('click', replaceAll)
  for (const [id, option] of [
    ['find-case', 'caseSensitive'],
    ['find-word', 'wholeWord'],
    ['find-regex', 'regexp']
  ] as const) {
    const button = document.getElementById(id)
    button?.addEventListener('click', () => {
      findOptions[option] = !findOptions[option]
      button.setAttribute('aria-pressed', String(findOptions[option]))
      applySearch()
      findInput?.focus()
    })
  }

  // ---- Боковая панель: дерево проекта (§4.6) ----

  const sidebarEl = document.getElementById('sidebar')
  const filesTab = document.getElementById('sidebar-files-tab')
  const searchTab = document.getElementById('sidebar-search-tab')
  const sortButton = document.getElementById('sidebar-sort')
  const filesPanel = document.getElementById('sidebar-files')
  const searchPanel = document.getElementById('sidebar-search')
  const treeEl = document.getElementById('tree')
  const treeRootEl = document.getElementById('tree-root')
  const treeEmptyEl = document.getElementById('tree-empty')
  const projectSearchInput = document.getElementById('project-search-input') as HTMLInputElement | null
  const projectSearchResults = document.getElementById('project-search-results')
  const projectSearchStatus = document.getElementById('project-search-status')
  const projectSearchSummary = document.getElementById('project-search-summary')
  const projectSearchCancel = document.getElementById('project-search-cancel')

  /** Корень открытой папки; `null` — проект не открыт. */
  let projectRoot: string | null = null
  /** Скрытые файлы и служебные каталоги в дереве не показываем. */
  const treeOptions = { showHidden: false }
  /** Сортировка дерева (§4.6): режим кнопки в шапке панели; живёт в prefs. */
  let treeSortBy: SortBy = 'title'
  let treeSortDesc = false
  /** Загруженные каталоги по относительному пути; `''` — корень проекта. */
  const treeChildren = new Map<string, TreeEntry[]>()
  /** Раскрытые каталоги: раскрытие живёт до смены проекта. */
  const treeExpanded = new Set<string>()
  /** Плоский список файлов для quick open; `null` — ещё не запрашивали. */
  let quickFiles: string[] | null = null

  const treeRow = (row: TreeRow): HTMLElement => {
    const { entry, depth } = row
    const element = document.createElement('div')
    const open = treeExpanded.has(entry.path)
    element.className = entry.dir ? 'tree-row tree-dir' : 'tree-row tree-file'
    element.dataset.path = entry.path
    element.setAttribute('role', 'treeitem')
    element.title = entry.path
    element.style.paddingLeft = `${4 + depth * 12}px`
    if (entry.dir) element.setAttribute('aria-expanded', String(open))

    const twisty = document.createElement('span')
    twisty.className = 'tree-twisty'
    twisty.textContent = entry.dir ? (open ? '▾' : '▸') : ''
    const name = document.createElement('span')
    name.className = 'tree-name'
    name.textContent = entry.name
    element.append(twisty, name)

    element.addEventListener('click', () => {
      if (entry.dir) void toggleDir(entry.path)
      else void openTreeFile(entry.path)
    })
    element.addEventListener('contextmenu', event => {
      event.preventDefault()
      openTreeMenu(entry, event.clientX, event.clientY)
    })
    return element
  }

  const renderTree = (): void => {
    if (!treeEl) return
    treeEl.replaceChildren()
    if (treeEmptyEl) treeEmptyEl.hidden = projectRoot !== null
    if (sortButton) sortButton.textContent = sortLabel(treeSortBy, treeSortDesc)
    if (!projectRoot) return
    treeEl.append(...visibleRows(treeChildren, treeExpanded, projectRoot).map(treeRow))
  }

  /** Дочитывает один каталог: дерево раскрывается по уровням, а не целиком. */
  const loadDir = async (rel: string): Promise<void> => {
    if (!projectRoot) return
    const reply = await send('project.tree', {
      root: projectRoot,
      path: rel,
      showHidden: treeOptions.showHidden
    })
    if (reply.error) {
      showStatus(`дерево: ${describe(reply)}`)
      treeExpanded.delete(rel)
      return
    }
    treeChildren.set(rel, parseEntries(reply.ok))
  }

  const toggleDir = async (rel: string): Promise<void> => {
    if (treeExpanded.has(rel)) {
      treeExpanded.delete(rel)
      renderTree()
      return
    }
    treeExpanded.add(rel)
    renderTree()
    if (!treeChildren.has(rel)) await loadDir(rel)
    renderTree()
  }

  const openTreeFile = async (rel: string): Promise<void> => {
    if (!projectRoot) return
    await openPath(absolutePath(projectRoot, rel))
  }

  /** Удаляет файл или папку дерева в корзину (FR-FILE-6). */
  const trashTreeEntry = async (entry: TreeEntry, path: string): Promise<void> => {
    const choice = await askClose(`Удалить «${entry.name}» в корзину?`)
    if (choice === 'cancel') return
    const reply = await send('file.trash', { path })
    if (reply.error) {
      showStatus(`удаление: ${describe(reply)}`)
      return
    }
    // Вкладки, открытые на удалённом файле, закрываем.
    for (const tab of [...tabs]) {
      if (tab.path === path) removeTab(tab)
    }
    if (projectRoot) void reloadTree()
    showStatus('удалено в корзину')
  }

  /** Переименовывает файл дерева в его каталоге. */
  const renameTreeEntry = async (entry: TreeEntry, path: string): Promise<void> => {
    const name = window.prompt('Новое имя', entry.name)
    if (!name || name === entry.name) return
    const reply = await send('doc.rename', { path, name })
    if (reply.error) {
      showStatus(`переименование: ${describe(reply)}`)
      return
    }
    const target = String(reply.ok?.path ?? path)
    for (const tab of tabs) {
      if (tab.path === path) {
        tab.path = target
        tab.name = basename(target)
        repath(tab)
      }
    }
    if (projectRoot) void reloadTree()
    showStatus('переименовано')
  }

  const openTreeMenu = (entry: TreeEntry, x: number, y: number): void => {
    if (!tabMenu || !projectRoot) return
    const path = absolutePath(projectRoot, entry.path)
    tabMenu.replaceChildren(
      menuButton(entry.dir ? 'Раскрыть' : 'Открыть', () => {
        if (entry.dir) void toggleDir(entry.path)
        else void openPath(path)
      }),
      menuButton('Показать в проводнике', () => void revealPath(path)),
      menuButton('Скопировать путь', () => void copyPathValue(path)),
      menuButton('Переименовать…', () => void renameTreeEntry(entry, path)),
      menuButton('Удалить в корзину', () => void trashTreeEntry(entry, path))
    )
    placeMenu(tabMenu, x, y)
  }

  // Правая кнопка в редакторе: пункт «Форматирование» с основными командами
  // (те же id, что в меню и палитре — §4.11). Внутрь добавляем «Назад».
  const openEditorMenu = (x: number, y: number): void => {
    if (!tabMenu) return
    const renderFormat = (): void => {
      if (!tabMenu) return
      const items: Array<[string, () => void]> = [
        [t('cmd.format.bold'), () => applyInline('bold')],
        [t('cmd.format.italic'), () => applyInline('italic')],
        [t('cmd.format.strike'), () => applyInline('strike')],
        [t('cmd.format.code'), () => applyInline('code')],
        [t('cmd.format.highlight'), () => applyInline('highlight')],
        [t('cmd.paragraph.h1'), () => formatBlock('h1')],
        [t('cmd.paragraph.h2'), () => formatBlock('h2')],
        [t('cmd.paragraph.h3'), () => formatBlock('h3')],
        [t('cmd.paragraph.quote'), () => formatBlock('quote')],
        [t('cmd.paragraph.ul'), () => formatBlock('ul')],
        [t('cmd.paragraph.ol'), () => formatBlock('ol')]
      ]
      tabMenu.replaceChildren(
        menuButton('← Назад', () => openEditorMenu(x, y)),
        ...items.map(([label, run]) => menuButton(label, run))
      )
      tabMenu.hidden = false
      placeMenu(tabMenu, x, y)
    }
    tabMenu.replaceChildren(
      menuButton('Форматирование ▸', renderFormat)
    )
    if (spellEnabled()) {
      tabMenu.append(menuButton(t('cmd.edit.addToDictionary'), () => void addWordToDictionary()))
    }
    tabMenu.hidden = false
    placeMenu(tabMenu, x, y)
  }
  host.addEventListener('contextmenu', event => {
    event.preventDefault()
    openEditorMenu(event.clientX, event.clientY)
  })


  const setSidebarVisible = (visible: boolean): void => {
    if (!sidebarEl) return
    sidebarEl.hidden = !visible
  }

  const selectSidebarTab = (which: 'files' | 'search'): void => {
    const files = which === 'files'
    filesTab?.setAttribute('aria-selected', String(files))
    searchTab?.setAttribute('aria-selected', String(!files))
    if (filesPanel) filesPanel.hidden = !files
    if (searchPanel) searchPanel.hidden = files
    if (files) renderTree()
    else projectSearchInput?.focus()
  }

  const toggleSidebar = (): void => {
    if (!sidebarEl) return
    setSidebarVisible(sidebarEl.hidden)
    savePrefs({ sidebar: !sidebarEl.hidden })
  }

  /** Открывает панель поиска по папке — команда «Поиск по проекту». */
  const showProjectSearch = (): void => {
    setSidebarVisible(true)
    selectSidebarTab('search')
    savePrefs({ sidebar: true })
  }

  /** Забывает проект: панель остаётся, дерево показывает «Папка не открыта». */
  const applyProject = (root: string, entries: TreeEntry[]): void => {
    projectRoot = root
    treeChildren.clear()
    treeExpanded.clear()
    treeChildren.set('', entries)
    quickFiles = null
    if (treeRootEl) {
      treeRootEl.textContent = basename(root) || root
      treeRootEl.title = root
    }
    renderTree()
  }

  /** Перечитывает дерево проекта с диска после изменения файлов (FR-FILE-6). */
  const reloadTree = async (): Promise<void> => {
    if (!projectRoot) return
    const reply = await send('project.tree', {
      root: projectRoot,
      path: '',
      showHidden: treeOptions.showHidden
    })
    if (reply.error) return
    const expanded = [...treeExpanded]
    treeChildren.clear()
    treeExpanded.clear()
    treeChildren.set('', parseEntries(reply.ok))
    for (const rel of expanded) {
      const dirReply = await send('project.tree', {
        root: projectRoot,
        path: rel,
        showHidden: treeOptions.showHidden
      })
      if (!dirReply.error) {
        treeChildren.set(rel, parseEntries(dirReply.ok))
        treeExpanded.add(rel)
      }
    }
    renderTree()
  }

  const openProject = async (): Promise<void> => {
    const reply = await send('project.open')
    if (reply.error) {
      if (reply.error.code !== 'CANCELLED') showStatus(describe(reply))
      return
    }
    const root = String(reply.ok?.root ?? '')
    if (!root) return
    applyProject(root, parseEntries(reply.ok))
    setSidebarVisible(true)
    selectSidebarTab('files')
    savePrefs({ project: root, sidebar: true })
    showStatus(`папка: ${basename(root) || root}`)
  }

  /** Возвращает проект из настроек; удалённую папку тихо забывает. */
  const restoreProject = async (root: string): Promise<void> => {
    const reply = await send('project.tree', {
      root,
      path: '',
      showHidden: treeOptions.showHidden
    })
    if (reply.error) {
      savePrefs({ project: '' })
      return
    }
    applyProject(root, parseEntries(reply.ok))
  }

  // ---- Поиск по папке (FR-SEARCH-2) ----

  const projectSearchOptions: ProjectSearchOptions = {
    caseSensitive: false,
    wholeWord: false,
    includeHidden: false,
    respectIgnore: true,
    followSymlinks: false,
    maxFileSize: 2 * 1024 * 1024,
    exclusions: ''
  }
  let searchDebounce: number | null = null
  let searching = false
  let searchHitCount = 0
  let searchFileCount = 0

  const setSearchStatus = (text: string, busy = false): void => {
    if (projectSearchStatus) projectSearchStatus.hidden = false
    if (projectSearchSummary) projectSearchSummary.textContent = text
    // Кнопку остановки показываем только во время обхода.
    if (projectSearchCancel) projectSearchCancel.hidden = !busy
  }

  const cancelProjectSearch = (): void => {
    if (!searching) return
    void send('search.cancel')
    setSearchStatus('остановлено')
  }

  const runProjectSearch = (): void => {
    projectSearchResults?.replaceChildren()
    searchHitCount = 0
    searchFileCount = 0
    const text = projectSearchInput?.value.trim() ?? ''
    if (!projectRoot) {
      setSearchStatus('папка не открыта')
      return
    }
    if (!text) {
      if (projectSearchStatus) projectSearchStatus.hidden = true
      return
    }
    setSearchStatus('поиск…', true)
    searching = true
    void send('search.start', {
      root: projectRoot,
      text,
      ...projectSearchParams(projectSearchOptions)
    }).then(reply => {
      if (!reply.error) return
      searching = false
      setSearchStatus(describe(reply))
    })
  }

  /** Ввод не должен запускать обход на каждую букву: ждём паузу. */
  const scheduleProjectSearch = (): void => {
    if (searchDebounce !== null) window.clearTimeout(searchDebounce)
    searchDebounce = window.setTimeout(() => {
      searchDebounce = null
      runProjectSearch()
    }, 220)
  }

  /** Прокручивает документ к совпадению; строка и столбец считаются с единицы. */
  const placeCursor = (line: number, column: number): void => {
    const state = editor.view.state
    if (!Number.isFinite(line) || line < 1 || line > state.doc.lines) return
    const target = state.doc.line(line)
    const position = Math.min(target.to, target.from + Math.max(0, column - 1))
    editor.view.dispatch({ selection: { anchor: position }, scrollIntoView: true })
    editor.view.focus()
  }

  const jumpTo = async (path: string, line: number, column: number): Promise<void> => {
    if (!focusExisting(path)) {
      const reply = await send('doc.openPath', { path })
      if (reply.error) {
        showStatus(describe(reply))
        return
      }
      insertDocument(String(reply.ok?.path ?? path), String(reply.ok?.text ?? ''))
    }
    placeCursor(line, column)
  }

  const appendSearchResults = (payload: Record<string, unknown>): void => {
    if (!projectSearchResults) return
    const files = Array.isArray(payload.files)
      ? payload.files as Array<Record<string, unknown>>
      : []
    for (const file of files) {
      const rel = String(file.path ?? '')
      if (!rel) continue
      const hits = Array.isArray(file.hits) ? file.hits as Array<Record<string, unknown>> : []
      const path = projectRoot ? absolutePath(projectRoot, rel) : rel
      const group = document.createElement('div')
      group.className = 'search-file'

      const head = document.createElement('button')
      head.type = 'button'
      head.className = 'search-file-name'
      head.textContent = rel
      head.title = path
      head.addEventListener('click', () => void jumpTo(path, 1, 1))
      group.append(head)

      for (const hit of hits) {
        const line = Number(hit.line ?? 0)
        const row = document.createElement('button')
        row.type = 'button'
        row.className = 'search-hit'
        row.textContent = `${line}: ${String(hit.text ?? '')}`
        row.title = `Строка ${line}`
        row.addEventListener('click', () => void jumpTo(path, line, Number(hit.column ?? 0)))
        group.append(row)
        searchHitCount += 1
      }
      searchFileCount += 1
      projectSearchResults.append(group)
    }
    if (searching) {
      setSearchStatus(`${searchHitCount} совпадений · ${searchFileCount} файлов…`, true)
    }
  }

  const finishSearch = (payload: Record<string, unknown>): void => {
    searching = false
    const cancelled = payload.cancelled === true
    const hits = Number(payload.hits ?? searchHitCount)
    const files = Number(payload.matched ?? searchFileCount)
    const scanned = Number(payload.scanned ?? 0)
    const head = cancelled ? 'остановлено' : 'готово'
    setSearchStatus(`${head}: ${hits} совп. · ${files} файлов`)
    if (projectSearchSummary) {
      projectSearchSummary.title = `Совпадений: ${hits}. Файлов: ${files}. Просмотрено: ${scanned}.`
    }
  }

  // ---- Быстрое открытие файла (FR-SEARCH-3) ----

  const quickLayer = document.getElementById('quickopen')
  const quickInput = document.getElementById('quickopen-input') as HTMLInputElement | null
  const quickList = document.getElementById('quickopen-list')
  const quickEmpty = document.getElementById('quickopen-empty')

  let quickShown: QuickCandidate[] = []
  let quickIndex = 0

  const markQuickSelection = (): void => {
    quickList?.querySelectorAll<HTMLElement>('.palette-row').forEach((row, index) => {
      row.setAttribute('aria-selected', String(index === quickIndex))
    })
    quickList?.querySelector<HTMLElement>(`#quickopen-row-${quickIndex}`)
      ?.scrollIntoView({ block: 'nearest' })
    quickInput?.setAttribute(
      'aria-activedescendant',
      quickShown.length > 0 ? `quickopen-row-${quickIndex}` : ''
    )
  }

  const quickRow = (candidate: QuickCandidate, index: number): HTMLButtonElement => {
    const { path } = candidate
    const row = document.createElement('button')
    row.type = 'button'
    row.className = 'palette-row'
    row.id = `quickopen-row-${index}`
    row.dataset.path = path
    row.setAttribute('role', 'option')
    row.setAttribute('aria-selected', String(index === quickIndex))

    const name = document.createElement('span')
    name.className = 'palette-title'
    name.textContent = basename(path)
    const dir = document.createElement('span')
    dir.className = 'palette-group'
    dir.textContent = dirName(path)
    if (candidate.recent) {
      const badge = document.createElement('span')
      badge.className = 'palette-badge'
      badge.textContent = '★'
      badge.title = 'недавние'
      name.prepend(badge)
    }
    row.append(name, dir)

    row.addEventListener('click', () => void openQuick(candidate))
    row.addEventListener('mousemove', () => {
      if (quickIndex === index) return
      quickIndex = index
      markQuickSelection()
    })
    return row
  }

  const renderQuick = (): void => {
    if (!quickList) return
    const candidates = quickCandidates(quickFiles ?? [], recentDocuments, projectRoot)
    quickShown = rankCandidates(candidates, quickInput?.value ?? '')
    quickIndex = 0
    quickList.replaceChildren(...quickShown.map((candidate, index) => quickRow(candidate, index)))
    if (quickEmpty) quickEmpty.hidden = quickShown.length > 0
    markQuickSelection()
  }

  const closeQuick = (): void => {
    if (!quickLayer || quickLayer.hidden) return
    quickLayer.hidden = true
    editor.view.focus()
  }

  const openQuick = async (candidate: QuickCandidate): Promise<void> => {
    closeQuick()
    const path = resolveQuickPath(projectRoot, candidate.path)
    if (!path) {
      showStatus('нечего открывать')
      return
    }
    await openPath(path)
  }

  const loadQuickFiles = async (): Promise<void> => {
    if (quickFiles || !projectRoot) return
    const reply = await send('project.files', { root: projectRoot, limit: 5000 })
    if (reply.error) {
      showStatus(`файлы проекта: ${describe(reply)}`)
      return
    }
    quickFiles = parseFiles(reply.ok)
  }

  const openQuickOpen = async (): Promise<void> => {
    if (!quickLayer || !quickInput) return
    await loadQuickFiles()
    const hasAnything = (quickFiles?.length ?? 0) > 0 || recentDocuments.length > 0
    if (!projectRoot && !hasAnything) {
      showStatus('нечего открывать')
      return
    }
    quickInput.value = ''
    quickLayer.hidden = false
    renderQuick()
    quickInput.focus()
  }

  const moveQuick = (delta: number): void => {
    quickIndex = moveSelection(quickIndex, delta, quickShown.length)
    markQuickSelection()
  }

  const runQuick = (): void => {
    const candidate = quickShown[quickIndex]
    if (candidate) void openQuick(candidate)
  }

  quickInput?.addEventListener('input', renderQuick)
  quickLayer?.addEventListener('mousedown', event => {
    if (event.target === quickLayer) closeQuick()
  })
  projectSearchInput?.addEventListener('input', scheduleProjectSearch)
  projectSearchInput?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault()
      if (searchDebounce !== null) {
        window.clearTimeout(searchDebounce)
        searchDebounce = null
      }
      runProjectSearch()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      projectSearchInput.blur()
      editor.view.focus()
    }
  })
  projectSearchCancel?.addEventListener('click', cancelProjectSearch)
  document.getElementById('sidebar-files-tab')?.addEventListener('click', () => selectSidebarTab('files'))
  document.getElementById('sidebar-search-tab')?.addEventListener('click', () => selectSidebarTab('search'))
  document.getElementById('sidebar-open')?.addEventListener('click', () => void openProject())

  // Кнопка сортировки дерева (§4.6): шесть состояний по кругу —
  // (имя/изменён/создан) × (вверх/вниз). Ядро читает prefs при каждом
  // запросе дерева, поэтому достаточно перечитать его.
  const SORT_CYCLES: ReadonlyArray<readonly [SortBy, boolean]> = [
    ['title', false],
    ['title', true],
    ['modified', false],
    ['modified', true],
    ['created', false],
    ['created', true]
  ]
  sortButton?.addEventListener('click', () => {
    const index = SORT_CYCLES.findIndex(([by, desc]) => by === treeSortBy && desc === treeSortDesc)
    const [nextBy, nextDesc] = SORT_CYCLES[(index + 1) % SORT_CYCLES.length]
    treeSortBy = nextBy
    treeSortDesc = nextDesc
    savePrefs({ fileSortBy: nextBy, fileSortOrder: nextDesc ? 'desc' : 'asc' })
    void reloadTree()
  })
  for (const [id, option] of [
    ['project-search-case', 'caseSensitive'],
    ['project-search-word', 'wholeWord'],
    ['project-search-hidden', 'includeHidden'],
    ['project-search-ignore', 'respectIgnore'],
    ['project-search-symlink', 'followSymlinks']
  ] as const) {
    const button = document.getElementById(id)
    button?.addEventListener('click', () => {
      projectSearchOptions[option] = !projectSearchOptions[option]
      button.setAttribute('aria-pressed', String(projectSearchOptions[option]))
      runProjectSearch()
    })
  }
  const projectSearchSize = document.getElementById('project-search-size') as HTMLSelectElement | null
  projectSearchSize?.addEventListener('change', () => {
    projectSearchOptions.maxFileSize = fileSizeLimit(Number(projectSearchSize.value))
    runProjectSearch()
  })
  const projectSearchExclusions = document.getElementById('project-search-exclusions') as HTMLInputElement | null
  projectSearchExclusions?.addEventListener('input', () => {
    projectSearchOptions.exclusions = projectSearchExclusions.value
    scheduleProjectSearch()
  })

  // ---- Команда-палитра (FR-SEARCH-4) ----

  const paletteLayer = document.getElementById('palette')
  const paletteInput = document.getElementById('palette-input') as HTMLInputElement | null
  const paletteList = document.getElementById('palette-list')
  const paletteEmpty = document.getElementById('palette-empty')

  let catalog: PaletteItem[] = []
  let catalogLocale = ''
  let shown: PaletteItem[] = []
  let shownIndex = 0

  /** Каталог запрашивается один раз на язык: из него же строится нативное меню. */
  const loadCatalog = async (): Promise<void> => {
    const language = locale()
    if (catalog.length > 0 && catalogLocale === language) return
    const reply = await send('commands.catalog')
    if (reply.error) {
      showStatus(`каталог команд: ${describe(reply)}`)
      return
    }
    catalog = flattenCatalog(reply.ok)
    catalogLocale = language
  }

  const markPaletteSelection = (): void => {
    paletteList?.querySelectorAll<HTMLElement>('.palette-row').forEach((row, index) => {
      row.setAttribute('aria-selected', String(index === shownIndex))
    })
    paletteList
      ?.querySelector<HTMLElement>(`#palette-row-${shownIndex}`)
      ?.scrollIntoView({ block: 'nearest' })
    paletteInput?.setAttribute(
      'aria-activedescendant',
      shown.length > 0 ? `palette-row-${shownIndex}` : ''
    )
  }

  const paletteRow = (entry: PaletteItem, index: number): HTMLButtonElement => {
    const row = document.createElement('button')
    row.type = 'button'
    row.className = 'palette-row'
    row.id = `palette-row-${index}`
    row.dataset.commandId = entry.id
    row.setAttribute('role', 'option')
    row.setAttribute('aria-selected', String(index === shownIndex))

    const title = document.createElement('span')
    title.className = 'palette-title'
    title.textContent = entry.title
    const group = document.createElement('span')
    group.className = 'palette-group'
    group.textContent = entry.group
    row.append(title, group)
    if (entry.shortcut) {
      const shortcut = document.createElement('kbd')
      shortcut.className = 'palette-shortcut'
      shortcut.textContent = entry.shortcut
      row.append(shortcut)
    }

    row.addEventListener('click', () => void runCommand(entry.id))
    row.addEventListener('mousemove', () => {
      if (shownIndex === index) return
      shownIndex = index
      markPaletteSelection()
    })
    return row
  }

  const renderPalette = (): void => {
    if (!paletteList) return
    shown = rankItems(catalog, paletteInput?.value ?? '')
    shownIndex = 0
    paletteList.replaceChildren(...shown.map((entry, index) => paletteRow(entry, index)))
    if (paletteEmpty) paletteEmpty.hidden = shown.length > 0
    markPaletteSelection()
  }

  const openPalette = async (): Promise<void> => {
    if (!paletteLayer || !paletteInput) return
    await loadCatalog()
    paletteInput.value = ''
    paletteLayer.hidden = false
    renderPalette()
    paletteInput.focus()
  }

  const closePalette = (): void => {
    if (!paletteLayer || paletteLayer.hidden) return
    paletteLayer.hidden = true
    editor.view.focus()
  }

  const movePalette = (delta: number): void => {
    shownIndex = moveSelection(shownIndex, delta, shown.length)
    markPaletteSelection()
  }

  /**
   * Запуск идёт через ядро: оно решает, исполнить команду само (окно, диалоги)
   * или вернуть её интерфейсу событием `command.execute` — как из меню.
   */
  const runCommand = async (id: string): Promise<void> => {
    closePalette()
    const reply = await send('command.run', { id })
    if (reply.error) showStatus(`команда ${id}: ${describe(reply)}`)
  }

  const runPalette = (): void => {
    const entry = shown[shownIndex]
    if (entry) void runCommand(entry.id)
  }

  paletteInput?.addEventListener('input', renderPalette)
  paletteLayer?.addEventListener('mousedown', event => {
    if (event.target === paletteLayer) closePalette()
  })

  const requestCloseWindow = async (): Promise<void> => {
    try {
      const dirty = tabs.filter(tab => tab.dirty)
      if (dirty.length > 0) {
        const choice = await askClose(
          dirty.length === 1
            ? `Вкладка «${displayName(dirty[0])}» изменена. Закрыть окно?`
            : `Несохранённых вкладок: ${dirty.length}. Закрыть окно?`
        )
        if (choice === 'cancel') return
        if (choice === 'save') {
          for (const tab of dirty) {
            if (!(await saveTab(tab))) return
          }
        }
      }
    } catch (error) {
      // Спросить не удалось (нет моста, диалог не ответил): выходим всё равно,
      // иначе окно остаётся живым, но незакрываемым.
      log(`close: ${String(error)}`)
    }
    // §4.5: закрывается только это окно; процесс завершится, когда окон не останется.
    void send('window.close')
  }

  /** Выход из всего приложения (Ctrl+Q): проверяет это окно и завершает процесс. */
  const requestQuitApp = async (): Promise<void> => {
    try {
      const dirty = tabs.filter(tab => tab.dirty)
      if (dirty.length > 0) {
        const choice = await askClose(
          dirty.length === 1
            ? `Вкладка «${displayName(dirty[0])}» изменена. Выйти из приложения?`
            : `Несохранённых вкладок: ${dirty.length}. Выйти из приложения?`
        )
        if (choice === 'cancel') return
        if (choice === 'save') {
          for (const tab of dirty) {
            if (!(await saveTab(tab))) return
          }
        }
      }
    } catch (error) {
      log(`quit: ${String(error)}`)
    }
    void send('app.quit')
  }

  const dispatchCommand = (id: string): void => {
    switch (id) {
      case 'tabs.new': addTab({ text: '' }); break
      case 'tabs.close': if (active) void closeTab(active); break
      case 'file.open': void openViaDialog(); break
      case 'file.openRecent': void openRecentMenu(); break
      case 'project.open': void openProject(); break
      case 'file.quickOpen': void openQuickOpen(); break
      case 'search.project': showProjectSearch(); break
      case 'view.sidebar': toggleSidebar(); break
      case 'file.save': void saveActive(false); break
      case 'file.saveAs': void saveActive(true); break
      case 'file.saveAll': void saveAll(); break
      case 'export.html': openExportDialog('html'); break
      case 'export.pdf': openExportDialog('pdf'); break
      case 'file.print': void printDocument(); break
      case 'file.settings': void openSettings(); break
      case 'help.about': void openAbout(); break
      case 'app.closeRequested': void requestCloseWindow(); break
      case 'app.quit': void requestQuitApp(); break
      case 'edit.undo': undo(editor.view); editor.view.focus(); break
      case 'edit.redo': redo(editor.view); editor.view.focus(); break
      case 'edit.selectAll': selectAll(editor.view); editor.view.focus(); break
      case 'edit.quickInsert': openInsertMenu(); break
      case 'edit.cut': void copySelection(true); break
      case 'edit.copy': void copySelection(false); break
      case 'edit.copyHtml': void copyHtmlSelection(false); break
      case 'edit.copyRich': void copyHtmlSelection(true); break
      case 'edit.paste': void pasteFromClipboard(); break
      case 'edit.pastePlain': void pasteFromClipboard(); break
      case 'edit.find': openFind('find'); break
      case 'edit.replace': openFind('replace'); break
      case 'edit.findNext': findStep(1); break
      case 'edit.findPrevious': findStep(-1); break
      case 'format.bold': applyInline('bold'); break
      case 'format.italic': applyInline('italic'); break
      case 'format.underline': applyInline('underline'); break
      case 'format.strike': applyInline('strike'); break
      case 'format.highlight': applyInline('highlight'); break
      case 'format.code': applyInline('code'); break
      case 'format.math': applyInline('math'); break
      case 'format.superscript': applyInline('superscript'); break
      case 'format.subscript': applyInline('subscript'); break
      case 'format.link': applyLink(false); break
      case 'format.image': applyLink(true); break
      case 'paragraph.paragraph': formatBlock('paragraph'); break
      case 'paragraph.quote': formatBlock('quote'); break
      case 'paragraph.ul': formatBlock('ul'); break
      case 'paragraph.ol': formatBlock('ol'); break
      case 'paragraph.task': formatBlock('task'); break
      case 'paragraph.h1': formatBlock('h1'); break
      case 'paragraph.h2': formatBlock('h2'); break
      case 'paragraph.h3': formatBlock('h3'); break
      case 'paragraph.h4': formatBlock('h4'); break
      case 'paragraph.h5': formatBlock('h5'); break
      case 'paragraph.h6': formatBlock('h6'); break
      case 'table.insert': {
        const spec = insertTableTemplate(editor.view.state)
        applyFormat(editor.view, spec)
        editor.view.focus()
        if (active) markDirty(active)
        break
      }
      case 'table.row.above': applyTable((state, line) => insertRowAbove(state, line)); break
      case 'table.row.below': applyTable((state, line) => insertRowBelow(state, line)); break
      case 'table.row.delete': applyTable((state, line) => deleteRow(state, line)); break
      case 'table.column.left': applyTable((state, line, column) => insertColumnLeft(state, line, column)); break
      case 'table.column.right': applyTable((state, line, column) => insertColumnRight(state, line, column)); break
      case 'table.column.delete': applyTable((state, line, column) => deleteColumn(state, line, column)); break
      case 'table.align': applyTableAlignment(); break
      case 'view.readOnly': toggleReadOnly(); break
      case 'view.focus': toggleFocus(); break
      case 'view.typewriter': toggleTypewriter(); break
      case 'view.commandPalette': void openPalette(); break
      case 'view.outline': toggleOutline(); break
      case 'view.tabs':
        document.body.classList.toggle('tabs-hidden')
        savePrefs({ tabs: !document.body.classList.contains('tabs-hidden') })
        break
      case 'zoom.in': setZoom(zoomLevel + 10); break
      case 'zoom.out': setZoom(zoomLevel - 10); break
      case 'theme.light': applyTheme('light'); savePrefs({ theme: 'light' }); break
      case 'theme.dark': applyTheme('dark'); savePrefs({ theme: 'dark' }); break
      case 'theme.system': applyTheme('system'); savePrefs({ theme: 'system' }); break
      case 'language.ru':
      case 'language.en': {
        const language = id.slice('language.'.length)
        savePrefs({ language })
        // Новый каталог применяется сразу; пункты нативного меню — при запуске.
        void send('ui.locale', { language }).then(reply => {
          if (!reply.error && reply.ok) {
            const payload = reply.ok as { language: string; strings: Record<string, string> }
            applyLocale(payload.language, payload.strings)
            // Подписи сочетаний переведены каталогом — таблица строится заново.
            void loadCatalog().then(rebuildShortcutMap)
            showStatus(t('status.langChanged'))
          }
        })
        break
      }
      case 'window.new': void send('window.new', { paths: [] }); break
      case 'window.close': void requestCloseWindow(); break
      default:
        if (/^theme\./.test(id)) {
          // Любая из встроенных тем (§4.10): остальные 33 идут сюда.
          applyTheme(id.slice('theme.'.length))
          savePrefs({ theme: id.slice('theme.'.length) })
        } else {
          log(`неизвестная команда: ${id}`)
        }
    }
  }

  window.addEventListener('marktext:command', event => {
    dispatchCommand((event as CustomEvent<string>).detail)
  })

  window.addEventListener('marktext:open-url', event => {
    const url = (event as CustomEvent<string>).detail
    void send('app.openUrl', { url }).then(reply => {
      if (reply.error) showStatus(describe(reply))
    })
  })

  // §4.13: команду выбирает таблица сочетаний — встроенная или из
  // keybindings.json. Служебные клавиши без команды (Ctrl+Tab, Ctrl+1…9,
  // Shift+Enter) обрабатываются здесь же.
  window.addEventListener(
    'keydown',
    event => {
      const mod = event.ctrlKey || event.metaKey
      const key = event.key
      if (mod && key === 'Tab') {
        event.preventDefault()
        event.stopPropagation()
        if (!active || tabs.length < 2) return
        const index = tabs.indexOf(active)
        const step = event.shiftKey ? -1 : 1
        switchTo(tabs[(index + step + tabs.length) % tabs.length])
        return
      }
      if (event.ctrlKey && event.shiftKey && key.toLowerCase() === 'm' && active) {
        event.preventDefault()
        const element = tabsEl?.querySelector('.tab.active')
        const rect = element?.getBoundingClientRect()
        openTabMenu(active, rect ? rect.left + 24 : 90, rect ? rect.bottom : 70)
        return
      }
      if (event.shiftKey && !mod && key === 'Enter') {
        event.preventDefault()
        openInsertMenu()
        return
      }
      if (mod && !event.shiftKey && /^[1-9]$/.test(key)) {
        const target = tabs[Number(key) - 1]
        if (target) {
          event.preventDefault()
          switchTo(target)
        }
        return
      }
      // Ctrl+Shift+N не имеет пункта в каталоге: новое окно (§4.5).
      if (event.ctrlKey && event.shiftKey && key.toLowerCase() === 'n') {
        event.preventDefault()
        void send('window.new', { paths: [] })
        return
      }
      const shortcut = eventShortcut({
        key,
        code: event.code,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey
      })
      if (!shortcut) return
      // Одиночная клавиша без модификаторов — это ввод текста, а не команда.
      if (!shortcut.includes('+')) return
      const command = commandForShortcut(shortcutMap, shortcut)
      if (!command) return
      // Правка текста в поле и в редакторе остаётся за движком: undo, cut,
      // copy, paste и selectAll не перехватываем, иначе теряется ввод.
      const target = event.target as HTMLElement | null
      const typing =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable === true
      if (typing && /^edit\.(undo|redo|cut|copy|paste|pastePlain|copyHtml|copyRich|selectAll)$/.test(command)) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      dispatchCommand(command)
    },
    { capture: true }
  )

  document.getElementById('new-tab')?.addEventListener('click', () => addTab({ text: '' }))

  document.addEventListener('mousedown', event => {
    const target = event.target as Node | null
    if (tabMenu && !tabMenu.hidden && target && !tabMenu.contains(target)) hideTabMenu()
    if (insertMenu && !insertMenu.hidden && target && !insertMenu.contains(target)) hideInsertMenu()
  })

  const dropTarget = (x: number, y: number): Tab | null => {
    const element = document.elementFromPoint(x, y)?.closest<HTMLElement>('.tab')
    const id = Number(element?.dataset.tabId)
    return tabs.find(tab => tab.id === id) ?? null
  }

  const clearDropTarget = (): void => {
    dropTabId = null
    tabsEl?.querySelectorAll('.drop-target').forEach(node => node.classList.remove('drop-target'))
  }

  document.addEventListener('mousemove', event => {
    if (!tabDrag) return
    if (!tabDrag.moved && Math.hypot(event.clientX - tabDrag.x, event.clientY - tabDrag.y) < 5) return
    tabDrag.moved = true
    document.body.classList.add('tab-dragging')
    const target = dropTarget(event.clientX, event.clientY)
    if (!target || target.pinned !== tabDrag.tab.pinned) {
      clearDropTarget()
      return
    }
    if (dropTabId === target.id) return
    clearDropTarget()
    dropTabId = target.id
    tabsEl?.querySelector(`[data-tab-id="${target.id}"]`)?.classList.add('drop-target')
  })

  document.addEventListener('mouseup', event => {
    if (!tabDrag) return
    const drag = tabDrag
    tabDrag = null
    document.body.classList.remove('tab-dragging')
    if (!drag.moved) {
      clearDropTarget()
      return
    }
    const target = dropTarget(event.clientX, event.clientY)
    clearDropTarget()
    if (target && target.pinned === drag.tab.pinned) {
      moveTab(tabs.indexOf(drag.tab), tabs.indexOf(target))
      return
    }
    // §4.5: вкладку вытащили за пределы полосы — открываем её в новом окне.
    const bar = tabsEl?.getBoundingClientRect()
    const insideBar =
      bar &&
      event.clientY >= bar.top - 8 &&
      event.clientY <= bar.bottom + 8 &&
      event.clientX >= bar.left &&
      event.clientX <= bar.right
    if (insideBar) return
    void detachTabToWindow(drag.tab)
  })

  /** Открывает вкладку в новом окне и закрывает её в текущем (§4.5). */
  const detachTabToWindow = async (tab: Tab): Promise<void> => {
    const path = tab.path
    // В новое окно передаём файл, если он сохранён. Несохранённую вкладку
    // переносить нечем: у неё нет пути, а текст через границу окон не передать.
    if (!path || tab.dirty) {
      showStatus('вкладка с несохранёнными правками осталась здесь')
      return
    }
    await send('window.new', { paths: [path] })
    removeTab(tab)
    showStatus('вкладка перенесена в новое окно')
  }
  document.addEventListener('keydown', event => {
    // Палитра и быстрое открытие перехватывают клавиши раньше редактора и поиска.
    if (quickLayer && !quickLayer.hidden) {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeQuick()
        return
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        moveQuick(event.key === 'ArrowDown' ? 1 : -1)
        return
      }
      if (event.key === 'Enter') {
        event.preventDefault()
        runQuick()
        return
      }
    }
    if (paletteLayer && !paletteLayer.hidden) {
      if (event.key === 'Escape') {
        event.preventDefault()
        closePalette()
        return
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        movePalette(event.key === 'ArrowDown' ? 1 : -1)
        return
      }
      if (event.key === 'Enter') {
        event.preventDefault()
        runPalette()
        return
      }
    }
    const mod = event.ctrlKey || event.metaKey
    if (mod && event.shiftKey && event.key.toLowerCase() === 'p') {
      event.preventDefault()
      void openPalette()
      return
    }
    // Сочетания ниже дублируют нативное меню: в окне без меню (проверка в
    // браузере) они остаются единственным способом вызвать команду.
    if (mod && event.shiftKey && event.key.toLowerCase() === 'o') {
      event.preventDefault()
      void openProject()
      return
    }
    if (mod && event.shiftKey && event.key.toLowerCase() === 'f') {
      event.preventDefault()
      showProjectSearch()
      return
    }
    if (mod && event.shiftKey && event.key.toLowerCase() === 'b') {
      event.preventDefault()
      toggleSidebar()
      return
    }
    if (mod && !event.shiftKey && event.key.toLowerCase() === 'p') {
      event.preventDefault()
      void openQuickOpen()
      return
    }
    if (mod && event.key.toLowerCase() === 'f') {
      event.preventDefault()
      openFind('find')
      return
    }
    if (mod && event.key.toLowerCase() === 'h') {
      event.preventDefault()
      openFind('replace')
      return
    }
    if (event.key === 'F3') {
      event.preventDefault()
      findStep(event.shiftKey ? -1 : 1)
      return
    }
    if (event.key === 'Escape' && tabMenu && !tabMenu.hidden) {
      event.preventDefault()
      hideTabMenu()
    }
    if (event.key === 'Escape' && insertMenu && !insertMenu.hidden) {
      event.preventDefault()
      hideInsertMenu()
    }
    if (event.key === 'Escape' && imageDialog && !imageDialog.hidden) {
      event.preventDefault()
      closeImageDialog()
      editor.view.focus()
    }
    if (event.key === 'Escape' && exportDialog && !exportDialog.hidden) {
      event.preventDefault()
      closeExportDialog()
      editor.view.focus()
    }
  }, { capture: true })
  window.addEventListener('blur', hideTabMenu)
  window.addEventListener('resize', hideTabMenu)
  window.addEventListener('blur', hideInsertMenu)
  window.addEventListener('resize', hideInsertMenu)

  renameForm?.addEventListener('submit', event => {
    event.preventDefault()
    void applyRename()
  })
  document.getElementById('rename-cancel')?.addEventListener('click', closeRename)
  renameLayer?.addEventListener('mousedown', event => {
    if (event.target === renameLayer) closeRename()
  })

  const closeImageDialog = (): void => {
    if (imageDialog) imageDialog.hidden = true
    imageTarget = null
  }

  const openImageDialog = (info: ImageTarget): void => {
    imageTarget = info
    if (imageInput) {
      imageInput.value = info.target
      imageInput.focus()
      imageInput.select()
    }
    if (imageDialog) imageDialog.hidden = false
  }

  window.addEventListener('marktext:image', event => {
    openImageDialog((event as CustomEvent<ImageTarget>).detail)
  })

  imageForm?.addEventListener('submit', event => {
    event.preventDefault()
    if (!imageTarget) return
    const value = (imageInput?.value ?? '').trim()
    if (!value) {
      showStatus('пустой путь картинки')
      return
    }
    // Меняем только путь: подсказка и уже заданный размер остаются на месте.
    const angle = imageTarget.angle || /\s/.test(value)
    const insert = imageDestination({ ...imageTarget, target: value, angle })
    const view = editor.view
    view.dispatch({
      changes: { from: imageTarget.from, to: imageTarget.to, insert },
      userEvent: 'input.image',
      scrollIntoView: true
    })
    view.focus()
    if (active) markDirty(active)
    closeImageDialog()
  })

  imagePick?.addEventListener('click', () => {
    void send('img.pick').then(reply => {
      if (reply.error) {
        if (reply.error.code !== 'CANCELLED') showStatus(describe(reply))
        return
      }
      if (imageInput) imageInput.value = String(reply.ok?.path ?? '')
    })
  })

  document.getElementById('image-cancel')?.addEventListener('click', closeImageDialog)
  imageDialog?.addEventListener('mousedown', event => {
    if (event.target === imageDialog) closeImageDialog()
  })

  // Автосохранение при удалении фокуса из окна (FR-FILE-2).
  window.addEventListener('blur', () => {
    if (autoSave) void autoSaveDirty()
  })

  // Опрос внешних правок раз в 2 секунды (FR-FILE-9).
  window.setInterval(() => {
    void checkExternalChanges()
  }, 2000)

  editor.view.dom.addEventListener('keydown', () => {
    const start = performance.now()
    requestAnimationFrame(() => {
      meter.record(performance.now() - start)
      if (active && !active.dirty) showStatus('ввод')
    })
  })

  renderTabs()
  showStatus('готов')
  updateTitle()

  document.getElementById('win-min')?.addEventListener('click', () => void send('window.minimize'))
  document.getElementById('win-max')?.addEventListener('click', () => void send('window.toggleMaximize'))
  document.getElementById('win-close')?.addEventListener('click', () => { void requestCloseWindow() })

  void loadPreferences({ project: true })
  // §4.13: сочетания из keybindings.json нужны до первого нажатия клавиш.
  void loadKeymap().then(() => loadCatalog()).then(rebuildShortcutMap)

  void send('recent.list').then(reply => {
    if (!reply.error && Array.isArray(reply.ok?.items)) {
      recentDocuments = (reply.ok?.items as unknown[]).filter(
        (item): item is string => typeof item === 'string'
      )
    }
  })

  const restoreSession = (payload: Record<string, unknown>): void => {
    const items = Array.isArray(payload.tabs) ? payload.tabs as Array<Record<string, unknown>> : []
    if (items.length === 0) return
    tabs.length = 0
    active = null
    for (const item of items) {
      const tab = addTab({
        text: String(item.text ?? ''),
        path: typeof item.path === 'string' ? item.path : null,
        name: String(item.name ?? 'Без имени')
      })
      tab.dirty = Boolean(item.dirty)
      tab.pinned = Boolean(item.pinned)
      const savedModes = item.viewModes as Partial<ViewModes> | undefined
      tab.viewModes = {
        readOnly: Boolean(savedModes?.readOnly),
        focus: Boolean(savedModes?.focus),
        typewriter: Boolean(savedModes?.typewriter)
      }
      tab.initial = false
    }
    const index = Number(payload.active ?? 0)
    const target = tabs[Number.isInteger(index) && index >= 0 && index < tabs.length ? index : 0]
    tabDrag = null
    if (target && target !== active) {
      switchTo(target)
    } else {
      renderTabs()
      updateTitle()
    }
    showStatus('восстановлено')
    scheduleSessionSave()
  }

  /** Файл, брошенный на вкладку, открывается в ней (FR-FILE-1). */
  const openDroppedAt = async (tab: Tab, dropped: { path: string; text: string }): Promise<void> => {
    if (tab.dirty) {
      const choice = await askClose(`Вкладка «${displayName(tab)}» изменена. Заменить её файлом?`)
      if (choice === 'cancel') {
        // Бросок не теряем: файл открывается отдельной вкладкой.
        addTab({ text: dropped.text, path: dropped.path })
        return
      }
      if (choice === 'save' && !(await saveTab(tab))) return
    }
    const document = createTabState(dropped.text, {
      onChange: () => { markDirty(tab); scheduleSessionSave() }
    })
    tab.path = dropped.path
    tab.name = basename(dropped.path)
    tab.dirty = false
    tab.initial = false
    tab.scrollTop = 0
    tab.state = document.state
    tab.decorations = document.decorations
    tab.modes = document.modes
    if (tab === active) {
      editor.view.setState(tab.state)
      // `repath` задаёт путь активному документу: для чужой вкладки его
      // трогать нельзя, путь применится при переключении.
      repath(tab)
      renderOutline()
    }
    renderTabs()
    updateTitle()
    showStatus('открыт во вкладке')
    scheduleSessionSave()
  }

  const onKernelEvent = (event: string, payload: Record<string, unknown>): void => {
    if (event === 'command.execute') {
      dispatchCommand(String(payload.id ?? ''))
      return
    }
    if (event === 'session.restore') {
      restoreSession(payload)
      return
    }
    // Результаты поиска приходят порциями: обход идёт в фоновой нити ядра.
    if (event === 'search.results') {
      appendSearchResults(payload)
      return
    }
    if (event === 'search.done') {
      finishSearch(payload)
      return
    }
    if (event !== 'doc.opened') return
    const path = String(payload.path ?? '')
    const text = String(payload.text ?? '')
    const meta = {
      encoding: typeof payload.encoding === 'string' ? payload.encoding : undefined,
      lineEnding: typeof payload.lineEnding === 'string' ? payload.lineEnding : undefined,
      bom: Boolean(payload.bom)
    }
    // Точка сброса приходит только для файлов, брошенных в окно.
    const at = payload.at as { x?: unknown; y?: unknown } | undefined
    if (at && typeof at.x === 'number' && typeof at.y === 'number') {
      const id = tabIdAtPoint(at.x, at.y)
      const target = id === null ? null : tabs.find(tab => tab.id === id) ?? null
      // Закреплённую вкладку не подменяем: файл откроется отдельной.
      if (target && !target.pinned) {
        void openDroppedAt(target, { path, text })
        return
      }
    }
    insertDocument(path, text, meta)
  }


  // Первый кадр подтверждает, что WebView действительно рисует. Если окно
  // перекрыто или свёрнуто, WebKit душит requestAnimationFrame, поэтому
  // сигнал готовности опирается ещё и на таймер.
  let signalled = false
  const signalReady = (): void => {
    if (signalled) return
    signalled = true
    const rendererMs = Math.round(performance.now())
    void send('app.ready', { rendererMs })
    void editor.languageReady.then(() => {
      void send('app.languageReady', { rendererMs: Math.round(performance.now()) })
    })
  }
  requestAnimationFrame(() => requestAnimationFrame(signalReady))
  window.setTimeout(signalReady, 250)

  // Только теперь интерфейс принимает события: забираем накопленное мостом.
  window.onEvent = onKernelEvent
  for (const event of window.takeEarlyEvents?.() ?? []) onKernelEvent(event.event, event.payload)
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true })
} else {
  boot()
}