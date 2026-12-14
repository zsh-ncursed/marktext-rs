import './styles.css'

import { redo, selectAll, undo } from '@codemirror/commands'
import type { Compartment, EditorState } from '@codemirror/state'

import { blockInsertSpec, QUICK_INSERT_TEMPLATES } from './blocks'
import { tabIdAtPoint } from './drop'
import { createEditor, createTabState, type EditorHandle } from './editor'
import { applyFormat, formatSelection, insertLinkSelection, type InlineKind } from './format'
import { setDocumentPath } from './images'
import { LatencyMeter } from './latency'
import { extractOutline } from './outline'
import { flattenCatalog, moveSelection, rankItems, type PaletteItem } from './palette'
import {
  expandReplacement,
  findMatches,
  nextMatchIndex,
  setSearchQuery,
  type MatchRange,
  type SearchQuery
} from './search'
import { imageDestination, type ImageTarget } from './wysiwyg'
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
  '- **WYSIWYG**: маркеры скрываются вне строки курсора',
  '- *Курсив*, ~~зачёркнутый~~, `код`, [ссылки](https://example.org)',
  '- Вкладки: Ctrl+T, Ctrl+W, Ctrl+Tab, Ctrl+1…9',
  '- Нативное меню: Файл, Правка, Абзац, Форматирование',
  '',
  '> Выделите строку — маркеры появятся.',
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
  sourceMode: boolean
  /** Закреплённая вкладка: стоит в начале полосы и не закрывается случайно. */
  pinned: boolean
  scrollTop: number
  /** Стартовая вкладка с примером: её заменяет первый открытый файл. */
  initial: boolean
}

function boot(): void {
  const host = document.getElementById('editor')
  if (!host) return
  if (!window.ipc) {
    document.body.textContent = 'Нет моста IPC: страница открыта вне marktext-rs.'
    return
  }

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

  const editor: EditorHandle = createEditor({
    parent: host,
    doc: SAMPLE,
    deferLanguage: true,
    onChange: () => { if (active) markDirty(active) },
    onUpdate: () => renderOutline()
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
    sourceMode: false,
    pinned: false,
    scrollTop: 0,
    initial: true
  }
  tabs.push(initial)
  active = initial

  const log = (message: string): void => {
    void send('ui.log', { message })
  }

  const basename = (value: string): string => value.split('/').pop() ?? value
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
  }

  const savePrefs = (patch: { theme?: string; tabs?: boolean; outline?: boolean }): void => {
    void send('ui.prefs.set', patch)
  }

  const updateTitle = (): void => {
    if (!active) return
    void send('window.title', { name: displayName(active), dirty: active.dirty })
  }

  /**
   * Картинки резолвятся относительно каталога активной вкладки. После смены
   * пути перестраиваем декорации: виджеты уже созданы со старым base path.
   */
  const repath = (tab: Tab): void => {
    setDocumentPath(tab.path)
    if (tab === active) editor.setDecorations(!tab.sourceMode, tab.decorations)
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
      menuButton('Переименовать…', () => openRename(tab)),
      menuButton(tab.sourceMode ? 'Вернуть разметку' : 'Сменить режим', () => {
        if (tab !== active) switchTo(tab)
        toggleSource()
      })
    )
    tabMenu.hidden = false
    const box = tabMenu.getBoundingClientRect()
    const left = Math.min(x, window.innerWidth - box.width - 6)
    const top = Math.min(y, window.innerHeight - box.height - 6)
    tabMenu.style.left = `${Math.max(4, left)}px`
    tabMenu.style.top = `${Math.max(4, top)}px`
    menuItems()[0]?.focus()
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
    editor.setDecorations(!tab.sourceMode, tab.decorations)
    editor.view.scrollDOM.scrollTop = tab.scrollTop
    renderTabs()
    renderOutline()
    updateTitle()
    showStatus(tab.sourceMode ? 'исходник' : 'готов')
    editor.view.focus()
    scheduleSessionSave()
  }

  const markDirty = (tab: Tab): void => {
    if (tab.dirty) return
    tab.dirty = true
    tab.initial = false
    renderTabs()
    if (tab === active) {
      updateTitle()
      showStatus('изменён')
    }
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
        sourceMode: tab.sourceMode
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

  const addTab = (options: { text?: string; path?: string | null; name?: string }): Tab => {
    const path = options.path ?? null
    const tab: Tab = {
      id: nextId++,
      path,
      name: options.name ?? (path ? basename(path) : 'Без имени'),
      dirty: false,
      state: null as unknown as EditorState,
      decorations: null as unknown as Compartment,
      sourceMode: false,
      pinned: false,
      scrollTop: 0,
      initial: false
    }
    const document = createTabState(options.text ?? '', {
      onChange: () => { markDirty(tab); scheduleSessionSave() }
    })
    tab.state = document.state
    tab.decorations = document.decorations
    rememberActive()
    tabs.push(tab)
    active = tab
    editor.view.setState(tab.state)
    repath(tab)
    editor.view.scrollDOM.scrollTop = 0
    renderTabs()
    updateTitle()
    showStatus('новая вкладка')
    editor.view.focus()
    scheduleSessionSave()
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

  const copyPath = async (tab: Tab): Promise<void> => {
    if (!tab.path) return
    try {
      await navigator.clipboard.writeText(tab.path)
      showStatus('путь скопирован')
    } catch {
      const area = document.createElement('textarea')
      area.value = tab.path
      document.body.append(area)
      area.select()
      document.execCommand('copy')
      area.remove()
      showStatus('путь скопирован')
    }
  }

  const reveal = async (tab: Tab): Promise<void> => {
    if (!tab.path) return
    const reply = await send('file.reveal', { path: tab.path })
    showStatus(reply.error ? describe(reply) : 'каталог открыт')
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
      ? await send('doc.save', { path: tab.path, text })
      : await send('doc.saveAs', { text })
    if (reply.error) {
      if (reply.error.code !== 'CANCELLED') showStatus(describe(reply))
      return false
    }
    tab.path = String(reply.ok?.path ?? tab.path ?? '')
    tab.name = basename(tab.path)
    tab.dirty = false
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

  /**
   * Экспорт в самостоятельный HTML (§4.8). Ядро разбирает текст, спрашивает
   * путь и пишет страницу; тема берётся из текущего оформления окна.
   */
  const exportHtml = async (): Promise<void> => {
    if (!active) return
    const theme = document.documentElement.dataset.theme ?? 'auto'
    const reply = await send('export.html', {
      text: active.state.doc.toString(),
      source: active.path,
      theme
    })
    if (reply.error) {
      if (reply.error.code !== 'CANCELLED') showStatus(describe(reply))
      return
    }
    const path = String(reply.ok?.path ?? '')
    showStatus(`экспортировано: ${basename(path)}`)
  }

  const focusExisting = (path: string): boolean => {
    const found = tabs.find(tab => tab.path === path)
    if (!found) return false
    switchTo(found)
    return true
  }

  const openViaDialog = async (): Promise<void> => {
    const reply = await send('doc.open')
    if (reply.error) {
      if (reply.error.code !== 'CANCELLED') showStatus(describe(reply))
      return
    }
    const path = String(reply.ok?.path ?? '')
    const text = String(reply.ok?.text ?? '')
    if (focusExisting(path)) return
    const replacement = tabs.length === 1 && tabs[0].initial && !tabs[0].dirty
    const loaded = createTabState(text, { onChange: () => { if (active) markDirty(active) } })
    if (replacement) {
      const tab = tabs[0]
      tab.path = path
      tab.name = basename(path)
      tab.dirty = false
      tab.initial = false
      tab.state = loaded.state
      tab.decorations = loaded.decorations
      active = tab
      editor.view.setState(tab.state)
      repath(tab)
      renderTabs()
      updateTitle()
      showStatus('открыт')
      return
    }
    addTab({ text, path })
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
    insertMenu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - box.width - 6))}px`
    insertMenu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - box.height - 6))}px`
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

  const toggleSource = (): void => {
    if (!active) return
    active.sourceMode = !active.sourceMode
    editor.setDecorations(!active.sourceMode, active.decorations)
    showStatus(active.sourceMode ? 'исходник' : 'готов')
    editor.view.focus()
  }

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

  // ---- Команда-палитра (FR-SEARCH-4) ----

  const paletteLayer = document.getElementById('palette')
  const paletteInput = document.getElementById('palette-input') as HTMLInputElement | null
  const paletteList = document.getElementById('palette-list')
  const paletteEmpty = document.getElementById('palette-empty')

  let catalog: PaletteItem[] = []
  let shown: PaletteItem[] = []
  let shownIndex = 0

  /** Каталог запрашивается один раз: из него же строится нативное меню. */
  const loadCatalog = async (): Promise<void> => {
    if (catalog.length > 0) return
    const reply = await send('commands.catalog')
    if (reply.error) {
      showStatus(`каталог команд: ${describe(reply)}`)
      return
    }
    catalog = flattenCatalog(reply.ok)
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
    void send('app.quit')
  }

  const dispatchCommand = (id: string): void => {
    switch (id) {
      case 'tabs.new': addTab({ text: '' }); break
      case 'tabs.close': if (active) void closeTab(active); break
      case 'file.open': void openViaDialog(); break
      case 'file.save': void saveActive(false); break
      case 'file.saveAs': void saveActive(true); break
      case 'export.html': void exportHtml(); break
      case 'app.closeRequested': void requestCloseWindow(); break
      case 'app.quit': void requestCloseWindow(); break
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
      case 'view.source': toggleSource(); break
      case 'view.commandPalette': void openPalette(); break
      case 'view.outline': toggleOutline(); break
      case 'view.tabs':
        document.body.classList.toggle('tabs-hidden')
        savePrefs({ tabs: !document.body.classList.contains('tabs-hidden') })
        break
      case 'theme.light': applyTheme('light'); savePrefs({ theme: 'light' }); break
      case 'theme.dark': applyTheme('dark'); savePrefs({ theme: 'dark' }); break
      case 'theme.system': applyTheme('system'); savePrefs({ theme: 'system' }); break
      case 'window.close': void requestCloseWindow(); break
      default: log(`неизвестная команда: ${id}`)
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

  window.addEventListener(
    'keydown',
    event => {
      const mod = event.ctrlKey || event.metaKey
      if (!mod) return
      const key = event.key
      if (key === 'Tab') {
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
      if (event.shiftKey && key === 'Enter') {
        event.preventDefault()
        openInsertMenu()
        return
      }
      const lower = key.toLowerCase()
      if (lower === 't' && !event.shiftKey) {
        event.preventDefault()
        addTab({ text: '' })
      } else if (lower === 'w' && !event.shiftKey) {
        event.preventDefault()
        if (active) void closeTab(active)
      } else if (lower === 'o' && !event.shiftKey) {
        event.preventDefault()
        void openViaDialog()
      } else if (lower === 's') {
        event.preventDefault()
        void saveActive(event.shiftKey)
      } else if (lower === 'q' && !event.shiftKey) {
        event.preventDefault()
        void requestCloseWindow()
      } else if (lower === 'e' && !event.shiftKey) {
        event.preventDefault()
        toggleSource()
      } else if (/^[1-9]$/.test(key) && !event.shiftKey) {
        const target = tabs[Number(key) - 1]
        if (target) {
          event.preventDefault()
          switchTo(target)
        }
      }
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
    if (!target || target.pinned !== drag.tab.pinned) return
    moveTab(tabs.indexOf(drag.tab), tabs.indexOf(target))
  })
  document.addEventListener('keydown', event => {
    // Палитра перехватывает клавиши раньше редактора и поиска.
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

  void send('ui.prefs.get').then(reply => {
    const prefs = (reply.ok ?? {}) as { theme?: string | null; tabs?: boolean | null; outline?: boolean | null }
    if (prefs.theme) applyTheme(prefs.theme)
    if (prefs.tabs === false) document.body.classList.add('tabs-hidden')
    if (prefs.outline === true) setOutlineVisible(true)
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
      tab.sourceMode = Boolean(item.sourceMode)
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
    tab.sourceMode = false
    tab.scrollTop = 0
    tab.state = document.state
    tab.decorations = document.decorations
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
    if (event !== 'doc.opened') return
    const path = String(payload.path ?? '')
    const text = String(payload.text ?? '')
    if (focusExisting(path)) return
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
    const replacement = tabs.length === 1 && tabs[0].initial && !tabs[0].dirty
    if (replacement) {
      const document = createTabState(text, { onChange: () => { if (active) markDirty(active); scheduleSessionSave() } })
      const tab = tabs[0]
      tab.path = path
      tab.name = basename(path)
      tab.dirty = false
      tab.initial = false
      tab.state = document.state
      tab.decorations = document.decorations
      active = tab
      editor.view.setState(tab.state)
      repath(tab)
      renderTabs()
      updateTitle()
      showStatus('открыт')
      return
    }
    addTab({ text, path })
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