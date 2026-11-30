import { createMockBackend } from '@lite-ide/protocol'
import { createRoot } from 'solid-js'
import { createComponent, render } from 'solid-js/web'
import { afterEach, describe, expect, it } from 'vitest'
import { WorkbenchShell } from '../src/components/WorkbenchShell'
import { createWorkbenchKernel } from '../src/services'

let disposeRender: (() => void) | undefined
let disposeRoot: (() => void) | undefined
let container: HTMLDivElement | undefined

function mountShell() {
  const backend = createMockBackend()
  const kernel = createRoot((d) => {
    disposeRoot = d
    return createWorkbenchKernel(backend)
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  disposeRender = render(() => createComponent(WorkbenchShell, { kernel }), container)
  return { container, kernel }
}

afterEach(() => {
  disposeRender?.()
  disposeRender = undefined
  disposeRoot?.()
  disposeRoot = undefined
  container?.remove()
  container = undefined
})

describe('WorkbenchShell global contextmenu suppression', () => {
  it('prevents native contextmenu on unhandled shell and document areas', () => {
    const { container: root } = mountShell()

    const shellTarget = root.querySelector('main') ?? root
    const shellEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    shellTarget.dispatchEvent(shellEvent)
    expect(shellEvent.defaultPrevented).toBe(true)

    const portalLike = document.createElement('div')
    document.body.appendChild(portalLike)
    try {
      const portalEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      portalLike.dispatchEvent(portalEvent)
      expect(portalEvent.defaultPrevented).toBe(true)
    } finally {
      portalLike.remove()
    }
  })

  it('runs in bubble phase so custom child contextmenu handlers execute first', () => {
    const { container: root } = mountShell()

    const child = document.createElement('div')
    root.appendChild(child)

    let defaultPreventedInChild: boolean | undefined
    child.addEventListener('contextmenu', (e) => {
      defaultPreventedInChild = e.defaultPrevented
    })

    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    child.dispatchEvent(event)

    expect(defaultPreventedInChild).toBe(false)
    expect(event.defaultPrevented).toBe(true)
  })

  it('removes the global contextmenu listener on unmount', () => {
    mountShell()

    disposeRender?.()
    disposeRender = undefined
    container?.remove()
    container = undefined

    const target = document.createElement('div')
    document.body.appendChild(target)
    try {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      target.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
    } finally {
      target.remove()
    }
  })
})

describe('WorkbenchShell native find shortcut suppression', () => {
  function pressKey(target: Element, init: KeyboardEventInit): boolean {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    target.dispatchEvent(event)
    return event.defaultPrevented
  }

  it('swallows Ctrl+F and F3 defaults so the browser find bar never opens', () => {
    const { container: root } = mountShell()
    const target = root.querySelector('main') ?? root

    expect(pressKey(target, { key: 'f', ctrlKey: true })).toBe(true)
    expect(pressKey(target, { key: 'f', metaKey: true })).toBe(true)
    expect(pressKey(target, { key: 'F3' })).toBe(true)
  })

  it('leaves unrelated keys and the global search shortcut untouched', () => {
    const { container: root } = mountShell()
    const target = root.querySelector('main') ?? root

    // 本文件只挂载 shell（无 search 插件监听）：无修饰键的 f（正常输入）、
    // 未登记的 Ctrl+X、Alt+F3、全局搜索 Ctrl+Shift+F 都必须放行，不能被
    // 查找压制分支误伤；完整应用里 Ctrl+Shift+F 由 search 插件自行处理。
    expect(pressKey(target, { key: 'f' })).toBe(false)
    expect(pressKey(target, { key: 'x', ctrlKey: true })).toBe(false)
    expect(pressKey(target, { key: 'F3', altKey: true })).toBe(false)
    expect(pressKey(target, { key: 'f', ctrlKey: true, shiftKey: true })).toBe(false)
  })
})
