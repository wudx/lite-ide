import { expect, test, type Page } from '@playwright/test'

// Ctrl+F / F3 are browser-native find accelerators. With no editor focused
// (blank workspace, file tree, terminal) they used to pop the browser's find
// bar. The shell cancels the leftover default on a window bubble-phase
// listener — bubble timing matters: CodeMirror ignores keydowns that are
// already defaultPrevented, so swallowing at capture phase would disable the
// editor's own search panel. By the time the event reaches window in the
// bubble phase, CodeMirror/xterm have handled their own keys; the only
// remaining default is the browser's find bar, which is what gets cancelled.
//
// Headless browsers render no visible find UI, so the page-level behavioral
// proxy is `event.defaultPrevented`: the browser only skips its native find
// bar when the event was cancelled.

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  page.on('pageerror', (err) => errors.push(String(err)))
  return errors
}

function activeWorkspace(page: Page) {
  return page.locator('section[data-active="true"]')
}

// Real key press through the browser input pipeline. A page-level recorder
// installed once per test notes every keydown's defaultPrevented and the
// helper reads the last one: `page.keyboard.press('ControlOrMeta+f')` emits
// two trusted keydowns (bare Control, then f), so a one-shot listener would
// be consumed by the modifier press and record the wrong event.
async function installKeydownRecorder(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as typeof window & { __e2eKeydownPrevented?: boolean }
    window.addEventListener('keydown', (event) => {
      w.__e2eKeydownPrevented = event.defaultPrevented
    })
  })
}

async function lastKeydownDefaultPrevented(page: Page, press: string): Promise<boolean> {
  await page.keyboard.press(press)
  return page.evaluate(
    () =>
      (window as typeof window & { __e2eKeydownPrevented?: boolean }).__e2eKeydownPrevented ??
      false,
  )
}

test('Ctrl+F and F3 are swallowed on the blank workspace instead of opening browser find', async ({
  page,
}, testInfo) => {
  const consoleErrors = trackConsoleErrors(page)
  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()
  await installKeydownRecorder(page) // after goto: navigation wipes page listeners

  // Blank workspace: no editor tab, focus outside any text field.
  await expect(page.locator('.cm-editor')).toHaveCount(0)

  // Find accelerators must cancel their default (native find bar never opens).
  expect(await lastKeydownDefaultPrevented(page, 'ControlOrMeta+f')).toBe(true)
  expect(await lastKeydownDefaultPrevented(page, 'F3')).toBe(true)

  // Plain typing passes through untouched (Ctrl+Shift+F is intentionally
  // handled — and cancelled — by the search plugin's own capture listener).
  expect(await lastKeydownDefaultPrevented(page, 'f')).toBe(false)

  await page.screenshot({
    path: testInfo.outputPath('blank-workspace-ctrl-f.png'),
    animations: 'disabled',
  })

  expect(consoleErrors).toEqual([])
})

test('Ctrl+F still opens the CodeMirror search panel when the editor is focused', async ({
  page,
}, testInfo) => {
  const consoleErrors = trackConsoleErrors(page)
  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()
  await installKeydownRecorder(page) // after goto: navigation wipes page listeners

  // Open a source file through quick open.
  await page.keyboard.press('ControlOrMeta+p')
  const dialog = page.getByRole('dialog', { name: '快速打开' })
  await expect(dialog).toBeVisible()
  await page.keyboard.type('kernel')
  await page.keyboard.press('Enter')
  await expect(activeWorkspace(page).getByRole('tab', { name: 'kernel.ts' })).toBeVisible()

  const editor = activeWorkspace(page).locator('.cm-editor')
  await expect(editor).toBeVisible()

  // Focus inside the editor content, then press Ctrl+F.
  await activeWorkspace(page).locator('.cm-content').click()
  expect(await lastKeydownDefaultPrevented(page, 'ControlOrMeta+f')).toBe(true)

  // Bubble order puts CodeMirror first: its search panel opens with the query
  // field focused, and the shell only cancels the leftover browser default.
  const panel = activeWorkspace(page).locator('.cm-panel.cm-search')
  await expect(panel).toBeVisible()
  await expect(panel.locator('.cm-textfield[name="search"]')).toBeFocused()

  // The panel is functional: searching 'Disposable' (present in the demo
  // kernel.ts stub) highlights matches in the buffer, and find-next marks the
  // current one. Match decorations render inside the editor content, not the
  // panel, so scope them to the editor.
  await page.keyboard.type('Disposable')
  await expect(editor.locator('.cm-searchMatch')).not.toHaveCount(0)
  await page.keyboard.press('Enter')
  await expect(editor.locator('.cm-searchMatch-selected')).not.toHaveCount(0)

  await page.screenshot({
    path: testInfo.outputPath('editor-search-panel.png'),
    animations: 'disabled',
  })

  expect(consoleErrors).toEqual([])
})
