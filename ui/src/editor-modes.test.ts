// @vitest-environment jsdom
/**
 * Живая проводка декораций редактора (§4.3): createTabState + setDecorations —
 * ровно тот путь, что в main.ts. jsdom-тесты wysiwyg проверяют чистые функции,
 * здесь — что переключение реально убирает/возвращает маркеры в DOM.
 */
import { describe, expect, it } from 'vitest'
import { createEditor, createTabState } from './editor'

/** Один кадр анимации: DOM CodeMirror обновляется по requestAnimationFrame. */
const frame = (): Promise<void> => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))

describe('декорации редактора через файловый слой (§4.3)', () => {
  it('правка показывает всю разметку, просмотр — ни одного маркера на строке курсора', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const editor = createEditor({ parent: host, doc: '', deferLanguage: false })
    await editor.languageReady

    const tab = createTabState('### Заголовок\n\n**жирный** [ссылка](https://example.com)', {})
    editor.view.setState(tab.state)

    // Редактирование (readOnly=false): декорации выключены — видна вся разметка.
    editor.setDecorations(false, 'view', tab.decorations)
    await frame()
    const editing = editor.view.contentDOM.textContent ?? ''
    expect(editing).toContain('### Заголовок')
    expect(editing).toContain('**жирный**')
    expect(editing).toContain('[ссылка](https://example.com)')

    // Просмотр (readOnly=true): декорации view прячут маркеры, включая
    // маркер заголовка на строке, где стоит курсор.
    editor.setDecorations(true, 'view', tab.decorations)
    await frame()
    const viewing = editor.view.contentDOM.textContent ?? ''
    expect(viewing).not.toContain('###')
    expect(viewing).not.toContain('**')
    expect(viewing).not.toContain('[ссылка]')
    expect(viewing).toContain('Заголовок')
    expect(viewing).toContain('жирный')
    expect(viewing).toContain('ссылка')
    expect(editor.view.dom.querySelectorAll('.cm-mark-active').length).toBe(0)

    // Возврат в правку снова показывает маркер.
    editor.setDecorations(false, 'view', tab.decorations)
    await frame()
    expect(editor.view.contentDOM.textContent ?? '').toContain('### Заголовок')

    editor.view.destroy()
  })

  it('стартовая вкладка: режимы действуют после установки состояния вью', async () => {
    // Баг стартовой страницы: кнопка режимов ничего не меняла, пока состояние
    // стартовой вкладки не устанавливалось во вью (см. bootstrap в main.ts).
    const host = document.createElement('div')
    document.body.append(host)
    const editor = createEditor({ parent: host, doc: '# marktext-rs', deferLanguage: true })
    await editor.languageReady

    const starter = createTabState('### marktext-rs\n\n**жирный**', {})
    editor.view.setState(starter.state) // ровно то, что делает main.ts при старте

    // Чтение: маркеры скрыты даже на строке курсора.
    editor.setDecorations(true, 'view', starter.decorations)
    await frame()
    const viewing = editor.view.contentDOM.textContent ?? ''
    expect(viewing).not.toContain('###')
    expect(viewing).not.toContain('**')

    // Правка: вся разметка снова видна.
    editor.setDecorations(false, 'view', starter.decorations)
    await frame()
    const editing = editor.view.contentDOM.textContent ?? ''
    expect(editing).toContain('### marktext-rs')
    expect(editing).toContain('**жирный**')

    editor.view.destroy()
  })

  it('исходник документа не трогается декорациями', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const editor = createEditor({ parent: host, doc: '', deferLanguage: false })
    await editor.languageReady

    const source = '### А\n\n- [ ] задача'
    const tab = createTabState(source, {})
    editor.view.setState(tab.state)
    editor.setDecorations(true, 'view', tab.decorations)
    await frame()
    expect(editor.view.state.doc.toString()).toBe(source)
    editor.view.destroy()
  })
})
