import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  COMPLETION_DEBOUNCE_MS,
  createAiCompletion,
  type AiCompletionHandle,
} from '../src/ai-complete'

/**
 * jsdom harness for the CodeMirror integration layer: debounce, seq guards,
 * accept and the Escape × in-flight-request interaction. CM6 needs a
 * ResizeObserver to attach; jsdom has none, so a no-op stub suffices.
 */
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

interface Harness {
  view: EditorView
  handle: AiCompletionHandle
  chat: ReturnType<typeof vi.fn>
  resolveChat(text: string): void
}

let harness: Harness | null = null

function setup(doc: string): Harness {
  let resolveChat!: (text: string) => void
  const chat = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        resolveChat = resolve
      }),
  )
  const handle = createAiCompletion({
    chat,
    isEnabled: () => true,
    isConfigured: () => true,
    fileName: 'test.ts',
    languageLabel: 'TypeScript',
  })
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  const view = new EditorView({
    parent,
    state: EditorState.create({ doc, extensions: [handle.extension] }),
  })
  harness = {
    view,
    handle,
    chat,
    // Method wrapper: the bare closure variable is still undefined at
    // setup time and gets assigned when the first chat call runs.
    resolveChat(text: string) {
      resolveChat(text)
    },
  }
  return harness
}

function typeAtEnd(view: EditorView, text: string): void {
  const end = view.state.doc.length
  view.dispatch({
    changes: { from: end, insert: text },
    selection: { anchor: end + text.length },
    userEvent: 'input.type',
  })
}

function pressKey(view: EditorView, key: string): void {
  view.contentDOM.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
  )
}

function ghostEl(view: EditorView): Element | null {
  return view.dom.querySelector('.cm-ghostText')
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  vi.useFakeTimers()
})

afterEach(() => {
  harness?.handle.dispose()
  harness?.view.destroy()
  harness = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('ai completion editor integration', () => {
  it('requests after the debounce and shows the ghost text', async () => {
    const h = setup('const x = 1\n')
    h.view.focus()

    typeAtEnd(h.view, 'foo')
    expect(h.chat).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(COMPLETION_DEBOUNCE_MS)
    expect(h.chat).toHaveBeenCalledTimes(1)

    h.resolveChat('completeNow()')
    await vi.advanceTimersByTimeAsync(0)
    expect(ghostEl(h.view)?.textContent).toBe('completeNow()')
  })

  it('Tab accepts the suggestion into the document', async () => {
    const h = setup('const x = 1\n')
    h.view.focus()

    typeAtEnd(h.view, 'foo')
    await vi.advanceTimersByTimeAsync(COMPLETION_DEBOUNCE_MS)
    h.resolveChat('finishLine();')
    await vi.advanceTimersByTimeAsync(0)
    expect(ghostEl(h.view)).not.toBeNull()

    pressKey(h.view, 'Tab')
    expect(h.view.state.doc.toString()).toBe('const x = 1\nfoofinishLine();')
    expect(ghostEl(h.view)).toBeNull()
  })

  it('Escape dismisses a visible suggestion', async () => {
    const h = setup('const x = 1\n')
    h.view.focus()

    typeAtEnd(h.view, 'foo')
    await vi.advanceTimersByTimeAsync(COMPLETION_DEBOUNCE_MS)
    h.resolveChat('brief()')
    await vi.advanceTimersByTimeAsync(0)
    expect(ghostEl(h.view)).not.toBeNull()

    pressKey(h.view, 'Escape')
    expect(ghostEl(h.view)).toBeNull()
    // Dismissal never touches the document.
    expect(h.view.state.doc.toString()).toBe('const x = 1\nfoo')
  })

  it('Escape voids an in-flight request so the ghost never appears (P1 regression)', async () => {
    const h = setup('const x = 1\n')
    h.view.focus()

    typeAtEnd(h.view, 'foo')
    await vi.advanceTimersByTimeAsync(COMPLETION_DEBOUNCE_MS)

    // Response lands AFTER the user pressed Escape.
    pressKey(h.view, 'Escape')
    h.resolveChat('lateGhost()')
    await vi.advanceTimersByTimeAsync(0)
    expect(ghostEl(h.view)).toBeNull()
  })

  it('additional typing voids an in-flight request', async () => {
    const h = setup('const x = 1\n')
    h.view.focus()

    typeAtEnd(h.view, 'foo')
    await vi.advanceTimersByTimeAsync(COMPLETION_DEBOUNCE_MS)
    expect(h.chat).toHaveBeenCalledTimes(1)

    // More typing while the first response is in flight invalidates it.
    typeAtEnd(h.view, 'bar')
    h.resolveChat('staleGhost()')
    await vi.advanceTimersByTimeAsync(0)
    expect(ghostEl(h.view)).toBeNull()

    // The new debounce fires and its response is shown.
    await vi.advanceTimersByTimeAsync(COMPLETION_DEBOUNCE_MS)
    expect(h.chat).toHaveBeenCalledTimes(2)
    h.resolveChat('freshGhost()')
    await vi.advanceTimersByTimeAsync(0)
    expect(ghostEl(h.view)?.textContent).toBe('freshGhost()')
  })
})
