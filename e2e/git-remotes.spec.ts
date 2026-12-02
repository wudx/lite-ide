import { expect, test } from '@playwright/test'

// Mock-mode demo project opened automatically on a fresh localStorage.
// The seed repo carries one remote `origin`; these specs exercise the
// remote-endpoint popover: listing, adding (with validation), targeted
// push, and the two-step delete flow.

test('git remote popover lists, adds, pushes to and deletes endpoints', async ({
  page,
}, testInfo) => {
  const consoleErrors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => consoleErrors.push(String(err)))

  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()

  await page.getByRole('button', { name: 'Git', exact: true }).click()
  await expect(page.getByTestId('git-branch-name')).toHaveText('main')

  // Open the remote endpoints popover; the seeded origin shows up.
  await page.getByTestId('git-remote-menu-button').click()
  const popover = page.getByTestId('git-remote-popover')
  await expect(popover).toBeVisible()
  await expect(page.getByTestId('git-remote-row-origin')).toBeVisible()
  await expect(page.getByText('https://github.com/lite-ide/demo.git')).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath('git-remotes-popover.png'),
    animations: 'disabled',
  })

  // Add a second remote endpoint (name + URL form).
  await page.getByTestId('git-remote-add').click()
  await page.getByTestId('git-remote-name-input').fill('gitee')
  await page.getByTestId('git-remote-url-input').fill('https://gitee.com/lite-ide/demo.git')
  await page.getByTestId('git-remote-add-confirm').click()
  await expect(page.getByTestId('git-remote-row-gitee')).toBeVisible()

  // Duplicate names are rejected and surfaced inside the popover (the global
  // error banner underneath is covered by the open popover).
  await page.getByTestId('git-remote-add').click()
  await page.getByTestId('git-remote-name-input').fill('origin')
  await page.getByTestId('git-remote-url-input').fill('https://example.com/x.git')
  await page.getByTestId('git-remote-add-confirm').click()
  await expect(page.getByTestId('git-remote-popover-error')).toContainText('already exists')
  await page.keyboard.press('Escape')
  await expect(popover).toHaveCount(0)
  await page.getByTestId('git-error-dismiss').click()
  await expect(page.getByTestId('git-error-dismiss')).toHaveCount(0)

  // Commit the staged change so the branch is ahead, then push to gitee.
  await page.getByPlaceholder('输入提交信息 (Ctrl+Enter 提交)').fill('feat: remote push demo')
  await page.getByTestId('git-commit-button').click()
  await expect(page.getByTestId('statusbar-git-branch')).toContainText('↑1')

  await page.getByTestId('git-remote-menu-button').click()
  await page.getByTestId('git-remote-push-gitee').click()
  await expect(page.getByTestId('git-remote-popover')).toHaveCount(0)
  await expect(page.getByTestId('statusbar-git-branch')).toContainText('main')
  await expect(page.getByTestId('statusbar-git-branch')).not.toContainText('↑1')
  await expect(page.getByTestId('git-error-dismiss')).toHaveCount(0)

  // Two-step delete: first click arms, second click removes.
  await page.getByTestId('git-remote-menu-button').click()
  await page.getByTestId('git-remote-delete-gitee').click()
  await expect(page.getByTestId('git-remote-row-gitee')).toBeVisible()
  await page.getByTestId('git-remote-delete-gitee').click()
  await expect(page.getByTestId('git-remote-row-gitee')).toHaveCount(0)
  await expect(page.getByTestId('git-remote-row-origin')).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath('git-remotes-after-delete.png'),
    animations: 'disabled',
  })

  expect(consoleErrors).toEqual([])
})
