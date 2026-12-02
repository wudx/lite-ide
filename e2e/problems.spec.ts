import { expect, test, type Page } from '@playwright/test'

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  page.on('pageerror', (err) => errors.push(String(err)))
  return errors
}

test('problems panel lists heuristic issues and jumps to the source line', async ({
  page,
}, testInfo) => {
  const consoleErrors = trackConsoleErrors(page)

  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()

  const workspace = page.locator('section[data-active="true"]')
  await page.keyboard.press('ControlOrMeta+Shift+M')

  const summary = workspace.getByTestId('problems-summary')
  // src/broken.ts fixture: 1 unterminated string, 1 unclosed bracket, 1 TODO tag.
  await expect(summary).toContainText('2 个错误、1 个提示', { timeout: 15_000 })

  const fileRow = workspace.getByTestId('problems-file-src/broken.ts')
  await expect(fileRow).toBeVisible()
  await expect(workspace.getByTestId('problems-item-src/broken.ts:6:16')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('problems-panel.png'), animations: 'disabled' })

  // Collapse the file group: items hide, the summary stays put.
  await workspace.getByTestId('problems-collapse-all').click()
  await expect(workspace.getByTestId('problems-item-src/broken.ts:6:16')).toHaveCount(0)
  await expect(summary).toContainText('2 个错误、1 个提示')
  await workspace.getByTestId('problems-collapse-all').click()

  // Clicking a problem opens the file and reveals the exact line.
  await workspace.getByTestId('problems-item-src/broken.ts:6:16').click()
  await expect(workspace.getByRole('tab', { name: 'broken.ts' })).toBeVisible()
  await expect(page.locator('footer')).toContainText('第 6 行')

  expect(consoleErrors).toEqual([])
})

test('statusbar block reflects error totals and reopens the panel', async ({ page }, testInfo) => {
  const consoleErrors = trackConsoleErrors(page)

  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()

  // The status bar is a global footer outside the per-project section.
  const statusItem = page.getByTestId('statusbar-problems')
  await expect(statusItem).toBeVisible({ timeout: 15_000 })
  await expect(statusItem).toContainText('2')
  await page.screenshot({ path: testInfo.outputPath('problems-statusbar.png'), animations: 'disabled' })

  // Reopen the panel from the status bar (it starts closed on a fresh page).
  // Panel content lives inside the active section.
  const workspace = page.locator('section[data-active="true"]')
  await statusItem.click()
  await expect(workspace.getByTestId('problems-tree')).toBeVisible()
  await expect(workspace.getByTestId('panel-tab-problems')).toBeVisible()

  expect(consoleErrors).toEqual([])
})
