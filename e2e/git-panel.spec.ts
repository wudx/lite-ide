import { expect, test, type Page } from '@playwright/test'

// Mock-mode demo project opened automatically on a fresh localStorage.
const STAGED_FILE = 'README.md'
const UNSTAGED_FILE = 'src/App.tsx'

test('git panel lists changes, stages files and commits in mock mode', async ({
  page,
}, testInfo) => {
  const consoleErrors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => consoleErrors.push(String(err)))

  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()

  // Switch the sidebar to the Git view.
  await page.getByRole('button', { name: 'Git', exact: true }).click()
  await expect(page.getByTestId('git-branch-name')).toHaveText('main')

  // Demo repo seeds: one staged modification, two unstaged modifications.
  const stagedRow = page.locator(`[data-git-section="staged"][data-git-path="${STAGED_FILE}"]`)
  await expect(stagedRow).toBeVisible()
  const unstagedRow = page.locator(`[data-git-section="unstaged"][data-git-path="${UNSTAGED_FILE}"]`)
  await expect(unstagedRow).toBeVisible()
  await expect(page.getByText('已暂存的更改 (1)')).toBeVisible()
  await expect(page.getByText('更改 (3)', { exact: true })).toBeVisible()

  // Statusbar mirrors the branch of the active project.
  await expect(page.getByTestId('statusbar-git-branch')).toContainText('main')

  await page.screenshot({ path: testInfo.outputPath('git-panel-initial.png'), animations: 'disabled' })

  // Stage the unstaged file via its hover action.
  await unstagedRow.hover()
  await unstagedRow.getByRole('button', { name: `暂存 ${UNSTAGED_FILE}` }).click()
  const restagedRow = page.locator(`[data-git-section="staged"][data-git-path="${UNSTAGED_FILE}"]`)
  await expect(restagedRow).toBeVisible()
  await expect(page.getByText('已暂存的更改 (2)', { exact: true })).toBeVisible()
  // The preset csv/xlsx changes stay unstaged.
  await expect(page.locator(`[data-git-section="unstaged"]`)).toHaveCount(2)
  await expect(page.locator(`[data-git-section="unstaged"][data-git-path="data/metrics.csv"]`)).toBeVisible()
  await expect(page.locator(`[data-git-section="unstaged"][data-git-path="data/metrics.xlsx"]`)).toBeVisible()

  // Commit the staged changes.
  await page.getByPlaceholder('输入提交信息 (Ctrl+Enter 提交)').fill('feat: demo commit')
  await page.screenshot({ path: testInfo.outputPath('git-panel-staged.png'), animations: 'disabled' })
  await page.getByTestId('git-commit-button').click()

  // The commit clears the staged section; the csv/xlsx changes stay unstaged.
  await expect(page.locator(`[data-git-section="staged"]`)).toHaveCount(0)
  await expect(page.getByText('更改 (2)', { exact: true })).toBeVisible()
  await expect(page.getByTestId('statusbar-git-branch')).toContainText('↑1')
  await page.screenshot({ path: testInfo.outputPath('git-panel-committed.png'), animations: 'disabled' })

  // Push the commit via the button to the right of Pull and verify ahead indicator clears.
  const pullBtn = page.getByTestId('git-pull-button')
  const pushBtn = page.getByTestId('git-push-button')
  await expect(pullBtn).toBeVisible()
  await expect(pullBtn).toBeEnabled()
  await expect(pushBtn).toBeVisible()
  await expect(pushBtn).toBeEnabled()
  const pullBox = await pullBtn.boundingBox()
  const pushBox = await pushBtn.boundingBox()
  expect(pullBox).not.toBeNull()
  expect(pushBox).not.toBeNull()
  expect(pullBox!.x + pullBox!.width).toBeLessThanOrEqual(pushBox!.x)
  await pushBtn.click()
  await expect(page.getByTestId('statusbar-git-branch')).not.toContainText('↑1')
  await expect(page.getByTestId('git-branch-switcher')).not.toContainText('↑1')

  expect(consoleErrors).toEqual([])
})

test('git panel shows the not-a-repository state for mock projects without git', async ({
  page,
}, testInfo) => {
  const consoleErrors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => consoleErrors.push(String(err)))

  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()

  // Switch to the second demo project (no git repository in mock mode).
  await page.getByRole('tab', { name: /rust-core-sample/ }).click()
  await page.getByRole('button', { name: 'Git', exact: true }).click()

  await expect(page.getByText('当前目录不是 Git 仓库')).toBeVisible()
  await expect(page.getByTestId('git-pull-button')).toBeDisabled()
  await expect(page.getByTestId('git-push-button')).toBeDisabled()
  // The statusbar branch indicator hides for non-repositories.
  await expect(page.getByTestId('statusbar-git-branch')).toHaveCount(0)

  await page.screenshot({ path: testInfo.outputPath('git-panel-no-repo.png'), animations: 'disabled' })
  expect(consoleErrors).toEqual([])
})

test('git panel discards an unstaged change after confirmation', async ({ page }, testInfo) => {
  const consoleErrors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => consoleErrors.push(String(err)))

  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()

  await page.getByRole('button', { name: 'Git', exact: true }).click()
  const unstagedRow = page.locator(`[data-git-section="unstaged"][data-git-path="${UNSTAGED_FILE}"]`)
  await expect(unstagedRow).toBeVisible()

  await unstagedRow.hover()
  await unstagedRow.getByRole('button', { name: `放弃 ${UNSTAGED_FILE}` }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('git-discard-confirm.png'), animations: 'disabled' })
  await page.getByRole('dialog').getByText('放弃', { exact: true }).click()

  await expect(
    page.locator(`[data-git-path="${UNSTAGED_FILE}"]`),
  ).toHaveCount(0)
  expect(consoleErrors).toEqual([])
})

test('git panel stages all and unstages all changes in mock mode', async ({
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
  await expect(page.getByText('已暂存的更改 (1)')).toBeVisible()
  await expect(page.getByText('更改 (3)', { exact: true })).toBeVisible()

  // Stage all remaining unstaged changes via the section header button.
  await page.getByRole('button', { name: '暂存全部更改', exact: true }).click()
  await expect(page.getByText('已暂存的更改 (4)', { exact: true })).toBeVisible()
  await expect(page.locator('[data-git-section="unstaged"]')).toHaveCount(0)
  await expect(page.locator('[data-git-section="staged"]')).toHaveCount(4)
  await page.screenshot({ path: testInfo.outputPath('git-panel-staged-all.png'), animations: 'disabled' })

  // Unstage all staged changes at once via the Staged Changes header button.
  await page.getByRole('button', { name: '取消暂存全部更改', exact: true }).click()
  await expect(page.locator('[data-git-section="staged"]')).toHaveCount(0)
  await expect(page.getByText('更改 (4)', { exact: true })).toBeVisible()
  await expect(page.locator('[data-git-section="unstaged"]')).toHaveCount(4)
  await page.screenshot({ path: testInfo.outputPath('git-panel-unstaged-all.png'), animations: 'disabled' })

  // Clicking the branch-header pull button (replaced the old refresh button) succeeds cleanly on tracked branches.
  await expect(page.getByRole('button', { name: '刷新状态', exact: true })).toHaveCount(0)
  const pullBtn = page.getByRole('button', { name: '拉取', exact: true })
  await expect(pullBtn).toBeVisible()
  await expect(pullBtn).toBeEnabled()
  await pullBtn.click()
  await expect(pullBtn).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('git-panel-pull-button.png'), animations: 'disabled' })

  // Stage all changes back into Staged Changes in one click.
  await page.getByRole('button', { name: '暂存全部更改', exact: true }).click()
  await expect(page.getByText('已暂存的更改 (4)', { exact: true })).toBeVisible()
  await expect(page.locator('[data-git-section="unstaged"]')).toHaveCount(0)

  expect(consoleErrors).toEqual([])
})

test('git panel toggles between list and tree views, collapses folders, and persists preference', async ({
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

  // Default mode is list: no folder rows are shown.
  const toggleBtn = page.getByTestId('git-view-mode-toggle')
  await expect(toggleBtn).toHaveAttribute('aria-pressed', 'false')
  await expect(toggleBtn).toHaveAttribute('title', '树形视图')
  await expect(page.locator('[data-git-dir]')).toHaveCount(0)

  // Switch to tree mode: `src` folder row appears above `src/App.tsx`.
  await toggleBtn.click()
  await expect(toggleBtn).toHaveAttribute('aria-pressed', 'true')
  await expect(toggleBtn).toHaveAttribute('title', '列表视图')
  const srcDirRow = page.locator('[data-git-section="unstaged"][data-git-dir="src"]')
  await expect(srcDirRow).toBeVisible()
  await expect(page.locator(`[data-git-section="unstaged"][data-git-path="${UNSTAGED_FILE}"]`)).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('git-panel-tree-view.png'), animations: 'disabled' })

  // Collapsing the folder hides its child file row; expanding restores it.
  await srcDirRow.click()
  await expect(page.locator(`[data-git-section="unstaged"][data-git-path="${UNSTAGED_FILE}"]`)).toHaveCount(0)
  await srcDirRow.click()
  await expect(page.locator(`[data-git-section="unstaged"][data-git-path="${UNSTAGED_FILE}"]`)).toBeVisible()

  // Folder hover action stages files inside the folder.
  await srcDirRow.hover()
  await srcDirRow.getByRole('button', { name: '暂存 src', exact: true }).click()
  const stagedSrcDirRow = page.locator('[data-git-section="staged"][data-git-dir="src"]')
  await expect(stagedSrcDirRow).toBeVisible()
  await expect(page.locator(`[data-git-section="staged"][data-git-path="${UNSTAGED_FILE}"]`)).toBeVisible()

  // Folder hover action unstages files inside the folder back to Changes.
  await stagedSrcDirRow.hover()
  await stagedSrcDirRow.getByRole('button', { name: '取消暂存 src', exact: true }).click()
  await expect(page.locator('[data-git-section="staged"][data-git-dir="src"]')).toHaveCount(0)
  await expect(page.locator(`[data-git-section="unstaged"][data-git-path="${UNSTAGED_FILE}"]`)).toBeVisible()

  // Preference persists across reload.
  await page.reload()
  await expect(page.getByRole('tree')).toBeVisible()
  await page.getByRole('button', { name: 'Git', exact: true }).click()
  await expect(page.getByTestId('git-view-mode-toggle')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('[data-git-section="unstaged"][data-git-dir="src"]')).toBeVisible()

  // Switch back to list mode.
  await page.getByTestId('git-view-mode-toggle').click()
  await expect(page.getByTestId('git-view-mode-toggle')).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('[data-git-dir]')).toHaveCount(0)

  expect(consoleErrors).toEqual([])
})

test('git tree view aligns child rows under the parent folder icon column', async ({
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

  // Switch to tree mode: the `src` folder holds the nested App.tsx change.
  await page.getByTestId('git-view-mode-toggle').click()
  const srcDirRow = page.locator('[data-git-section="unstaged"][data-git-dir="src"]')
  await expect(srcDirRow).toBeVisible()
  const appRow = page.locator(`[data-git-section="unstaged"][data-git-path="${UNSTAGED_FILE}"]`)
  await expect(appRow).toBeVisible()

  // Folder icon = 2nd svg of the dir row (after the chevron); file icon = 1st svg.
  const dirIconBox = await srcDirRow.locator('svg').nth(1).boundingBox()
  const fileIconBox = await appRow.locator('svg').first().boundingBox()
  expect(dirIconBox).not.toBeNull()
  expect(fileIconBox).not.toBeNull()
  // The child icon sits exactly one indent step (14px) right of the parent
  // folder icon — never to the LEFT of it.
  expect(fileIconBox!.x - dirIconBox!.x).toBeCloseTo(14, 0)

  // Root-level file rows share the icon column with root-level folders too.
  const readmeRow = page.locator(`[data-git-section="staged"][data-git-path="${STAGED_FILE}"]`)
  await expect(readmeRow).toBeVisible()
  const readmeIconBox = await readmeRow.locator('svg').first().boundingBox()
  expect(readmeIconBox).not.toBeNull()
  expect(readmeIconBox!.x - dirIconBox!.x).toBeCloseTo(0, 0)

  await page.screenshot({ path: testInfo.outputPath('git-tree-align.png'), animations: 'disabled' })
  expect(consoleErrors).toEqual([])
})

test('git panel tree view discards all changes inside a folder after confirmation', async ({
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

  // Switch to tree mode; the unstaged `data` folder holds the csv+xlsx changes.
  await page.getByTestId('git-view-mode-toggle').click()
  const dataDirRow = page.locator('[data-git-section="unstaged"][data-git-dir="data"]')
  await expect(dataDirRow).toBeVisible()

  // Folder hover shows 撤销 to the LEFT of 暂存.
  await dataDirRow.hover()
  const discardBtn = dataDirRow.getByRole('button', { name: '撤销 data 下的更改' })
  const stageBtn = dataDirRow.getByRole('button', { name: '暂存 data', exact: true })
  await expect(discardBtn).toBeVisible()
  await expect(stageBtn).toBeVisible()
  const discardBox = await discardBtn.boundingBox()
  const stageBox = await stageBtn.boundingBox()
  expect(discardBox).not.toBeNull()
  expect(stageBox).not.toBeNull()
  expect(discardBox!.x + discardBox!.width).toBeLessThanOrEqual(stageBox!.x)

  // Confirming the folder discard clears only that folder's changes.
  await discardBtn.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect(page.getByRole('dialog')).toContainText('“data”下的 2 项未暂存更改')
  await page.screenshot({
    path: testInfo.outputPath('git-dir-discard-confirm.png'),
    animations: 'disabled',
  })
  await page.getByRole('dialog').getByText('全部撤销', { exact: true }).click()

  await expect(page.locator('[data-git-section="unstaged"][data-git-dir="data"]')).toHaveCount(0)
  await expect(page.locator('[data-git-section="unstaged"][data-git-path="data/metrics.csv"]')).toHaveCount(0)
  await expect(page.locator('[data-git-section="unstaged"][data-git-path="data/metrics.xlsx"]')).toHaveCount(0)
  await expect(page.locator(`[data-git-section="unstaged"][data-git-path="${UNSTAGED_FILE}"]`)).toBeVisible()
  await expect(page.locator(`[data-git-section="staged"][data-git-path="${STAGED_FILE}"]`)).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath('git-dir-discard-done.png'),
    animations: 'disabled',
  })

  expect(consoleErrors).toEqual([])
})

test('git panel switches branches and creates a new branch in mock mode', async ({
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
  await expect(page.getByTestId('statusbar-git-branch')).toContainText('main')

  // Open the branch picker and switch to `feat/demo`.
  await page.getByTestId('git-branch-switcher').click()
  const popover = page.getByTestId('git-branch-popover')
  await expect(popover).toBeVisible()
  await expect(popover.locator('[data-git-branch="feat/demo"]')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('git-branch-picker.png'), animations: 'disabled' })

  await popover.locator('[data-git-branch="feat/demo"]').click()
  await expect(popover).toHaveCount(0)
  await expect(page.getByTestId('git-branch-name')).toHaveText('feat/demo')
  await expect(page.getByTestId('statusbar-git-branch')).toContainText('feat/demo')

  // Keyboard navigation: ArrowDown + Enter switches branch, Escape & outside click close popover.
  await page.getByTestId('git-branch-switcher').click()
  await expect(popover).toBeVisible()
  const filterInput = popover.getByLabel('筛选或新建分支')
  await expect(filterInput).toBeFocused()
  await filterInput.press('ArrowDown')
  await filterInput.press('Enter')
  await expect(popover).toHaveCount(0)
  await expect(page.getByTestId('git-branch-name')).toHaveText('fix/scroll')

  await page.getByTestId('git-branch-switcher').click()
  await expect(popover).toBeVisible()
  await filterInput.press('Escape')
  await expect(popover).toHaveCount(0)

  await page.getByTestId('git-branch-switcher').click()
  await expect(popover).toBeVisible()
  await page.locator('main').click()
  await expect(popover).toHaveCount(0)

  // Open the picker again, filter and create a brand-new branch.
  await page.getByTestId('git-branch-switcher').click()
  await expect(popover).toBeVisible()
  await popover.getByLabel('筛选或新建分支').fill('feat/e2e-branch')
  await popover.locator('[data-git-create-branch="feat/e2e-branch"]').click()
  await expect(popover).toHaveCount(0)
  await expect(page.getByTestId('git-branch-name')).toHaveText('feat/e2e-branch')
  await expect(page.getByTestId('statusbar-git-branch')).toContainText('feat/e2e-branch')

  // Pulling on a new branch without upstream surfaces the tracking error banner.
  await page.getByTestId('git-pull-button').click()
  await expect(page.getByText('There is no tracking information for the current branch.')).toBeVisible()

  expect(consoleErrors).toEqual([])
})

test('git panel stashes selected unstaged changes via the row context menu', async ({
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

  // Shift-click selects the whole unstaged range (App.tsx → metrics.xlsx).
  const firstRow = page.locator(`[data-git-section="unstaged"][data-git-path="${UNSTAGED_FILE}"]`)
  await firstRow.click({ modifiers: ['Control'] })
  const lastRow = page.locator('[data-git-section="unstaged"][data-git-path="data/metrics.xlsx"]')
  await lastRow.click({ modifiers: ['Shift'] })
  await expect(page.locator("[data-git-selected='true']")).toHaveCount(3)

  // Right-click on a selected row opens the context menu acting on the selection.
  await firstRow.click({ button: 'right' })
  const ctxMenu = page.getByTestId('git-context-menu')
  await expect(ctxMenu).toBeVisible()
  await expect(ctxMenu.getByTestId('git-context-stash-selected')).toHaveText(/存储所选文件 \(3\)/)
  await page.screenshot({ path: testInfo.outputPath('git-context-stash.png'), animations: 'disabled' })
  await ctxMenu.getByTestId('git-context-stash-selected').click()

  // The three unstaged changes are stashed; the staged change remains listed.
  await expect(page.locator(`[data-git-section="unstaged"]`)).toHaveCount(0)
  await expect(page.locator(`[data-git-section="staged"][data-git-path="${STAGED_FILE}"]`)).toBeVisible()
  // The menu closed and the selection cleared with it.
  await expect(ctxMenu).toHaveCount(0)
  await expect(page.locator("[data-git-selected='true']")).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('git-stash-selected.png'), animations: 'disabled' })

  expect(consoleErrors).toEqual([])
})

test('git panel stages selected changes via the row context menu', async ({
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

  // Ctrl-click picks two individual unstaged files.
  const appRow = page.locator(`[data-git-section="unstaged"][data-git-path="${UNSTAGED_FILE}"]`)
  const csvRow = page.locator('[data-git-section="unstaged"][data-git-path="data/metrics.csv"]')
  await appRow.click({ modifiers: ['Control'] })
  await csvRow.click({ modifiers: ['Control'] })
  await expect(page.locator("[data-git-selected='true']")).toHaveCount(2)

  // Right-click offers staging exactly the selected files.
  await appRow.click({ button: 'right' })
  const ctxMenu = page.getByTestId('git-context-menu')
  await expect(ctxMenu).toBeVisible()
  await expect(ctxMenu.getByTestId('git-context-stage-selected')).toHaveText(/暂存所选文件 \(2\)/)
  await page.screenshot({ path: testInfo.outputPath('git-context-stage.png'), animations: 'disabled' })
  await ctxMenu.getByTestId('git-context-stage-selected').click()

  // Both files moved to staged; only metrics.xlsx stays unstaged.
  await expect(page.locator(`[data-git-section="staged"][data-git-path="${UNSTAGED_FILE}"]`)).toBeVisible()
  await expect(page.locator(`[data-git-section="staged"][data-git-path="data/metrics.csv"]`)).toBeVisible()
  await expect(page.locator(`[data-git-section="unstaged"]`)).toHaveCount(1)
  await expect(page.locator("[data-git-selected='true']")).toHaveCount(0)

  // Escape closes a reopened menu without acting on the selection.
  const stagedCsvRow = page.locator('[data-git-section="staged"][data-git-path="data/metrics.csv"]')
  await stagedCsvRow.click({ button: 'right' })
  await expect(ctxMenu).toBeVisible()
  await expect(ctxMenu.getByTestId('git-context-unstage-selected')).toHaveText(/取消暂存所选文件 \(1\)/)
  await page.keyboard.press('Escape')
  await expect(ctxMenu).toHaveCount(0)

  expect(consoleErrors).toEqual([])
})

test('git panel header offers discard-all left of stage-all', async ({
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

  // The unstaged section header shows 撤销全部更改 to the LEFT of 暂存全部更改.
  const discardHeaderBtn = page.getByTestId('git-discard-all-header')
  const stageAllBtn = page.getByRole('button', { name: '暂存全部更改', exact: true })
  await expect(discardHeaderBtn).toBeVisible()
  await expect(stageAllBtn).toBeVisible()
  const discardBox = await discardHeaderBtn.boundingBox()
  const stageBox = await stageAllBtn.boundingBox()
  expect(discardBox).not.toBeNull()
  expect(stageBox).not.toBeNull()
  expect(discardBox!.x + discardBox!.width).toBeLessThanOrEqual(stageBox!.x)

  // Clicking it asks for confirmation before discarding.
  await discardHeaderBtn.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath('git-discard-all-header-confirm.png'),
    animations: 'disabled',
  })
  await page.getByRole('dialog').getByText('全部撤销', { exact: true }).click()

  // Unstaged entries are gone (staged ones stay), and the header button
  // hides once nothing is discardable.
  await expect(page.locator(`[data-git-section="unstaged"]`)).toHaveCount(0)
  await expect(page.locator(`[data-git-section="staged"][data-git-path="${STAGED_FILE}"]`)).toBeVisible()
  await expect(discardHeaderBtn).toHaveCount(0)
  await page.screenshot({
    path: testInfo.outputPath('git-discard-all-header-done.png'),
    animations: 'disabled',
  })

  expect(consoleErrors).toEqual([])
})

// AI commit-message generation (mock git backend + intercepted provider API).
const AI_MODEL_STORAGE_KEY = 'lite-ide.ai-model.v1'

function seedAiModelConfig(options?: { apiKey?: string; commitPrompt?: string }) {
  return (page: Page) => {
    const config = {
      providerId: 'deepseek',
      providers: {
        zai: { apiKey: '', baseUrl: 'https://api.z.ai/api/paas/v4', model: 'glm-4.6' },
        deepseek: {
          apiKey: options?.apiKey ?? '',
          baseUrl: 'https://api.deepseek.com',
          model: 'deepseek-chat',
        },
      },
      commitPrompt: options?.commitPrompt ?? '',
    }
    page.addInitScript(
      ([key, value]) => localStorage.setItem(key, value),
      [AI_MODEL_STORAGE_KEY, JSON.stringify(config)] as [string, string],
    )
  }
}

function trackErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  page.on('pageerror', (err) => errors.push(String(err)))
  return errors
}

test('AI generate fills the commit message from staged changes via the provider API', async ({
  page,
}, testInfo) => {
  seedAiModelConfig({ apiKey: 'sk-e2e-test' })(page)
  const consoleErrors = trackErrors(page)

  const chatRequests: Array<Record<string, unknown>> = []
  await page.route('https://api.deepseek.com/chat/completions', async (route) => {
    chatRequests.push(route.request().postDataJSON() as Record<string, unknown>)
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'feat(e2e): AI 生成的提交信息' } }],
      }),
    })
  })

  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()
  await page.getByRole('button', { name: 'Git', exact: true }).click()
  await expect(page.getByTestId('git-branch-name')).toHaveText('main')

  const generateBtn = page.getByTestId('git-ai-generate')
  await expect(generateBtn).toBeVisible()
  await generateBtn.click()

  // The intercepted provider response lands in the commit textarea.
  const textarea = page.getByPlaceholder('输入提交信息 (Ctrl+Enter 提交)')
  await expect(textarea).toHaveValue('feat(e2e): AI 生成的提交信息')
  await page.screenshot({
    path: testInfo.outputPath('git-ai-generated.png'),
    animations: 'disabled',
  })

  // The prompt carries the staged file overview and its mock diff patch.
  expect(chatRequests).toHaveLength(1)
  const body = chatRequests[0] as {
    model: string
    messages: Array<{ role: string; content: string }>
  }
  expect(body.model).toBe('deepseek-chat')
  expect(body.messages[0].role).toBe('system')
  expect(body.messages[0].content).toContain('Git 提交信息')
  const userContent = body.messages[body.messages.length - 1].content
  expect(userContent).toContain('[M] README.md')
  expect(userContent).toContain('文件：README.md')
  expect(userContent).toContain('diff --git a/README.md b/README.md')
  expect(userContent).not.toContain('src/App.tsx')

  expect(consoleErrors).toEqual([])
})

test('AI generate surfaces a friendly error when the API key is missing', async ({ page }) => {
  seedAiModelConfig()(page)
  const consoleErrors = trackErrors(page)

  let apiCalled = false
  await page.route('https://api.deepseek.com/chat/completions', async (route) => {
    apiCalled = true
    await route.fulfill({ status: 200, body: '{}' })
  })

  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()
  await page.getByRole('button', { name: 'Git', exact: true }).click()
  await expect(page.getByTestId('git-branch-name')).toHaveText('main')

  await page.getByTestId('git-ai-generate').click()
  await expect(
    page.getByText('未配置模型 API Key，请在「设置 → 模型」中填写。'),
  ).toBeVisible()
  expect(apiCalled).toBe(false)

  expect(consoleErrors).toEqual([])
})

test('AI generate uses the custom commit prompt as the system instruction', async ({ page }) => {
  seedAiModelConfig({ apiKey: 'sk-e2e-test', commitPrompt: '用一句话英文描述变更' })(page)
  const consoleErrors = trackErrors(page)

  const chatRequests: Array<Record<string, unknown>> = []
  await page.route('https://api.deepseek.com/chat/completions', async (route) => {
    chatRequests.push(route.request().postDataJSON() as Record<string, unknown>)
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'Update demo files' } }],
      }),
    })
  })

  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()
  await page.getByRole('button', { name: 'Git', exact: true }).click()
  await expect(page.getByTestId('git-branch-name')).toHaveText('main')

  await page.getByTestId('git-ai-generate').click()
  await expect(page.getByPlaceholder('输入提交信息 (Ctrl+Enter 提交)')).toHaveValue(
    'Update demo files',
  )

  const body = chatRequests[0] as {
    messages: Array<{ role: string; content: string }>
  }
  expect(body.messages[0]).toEqual({ role: 'system', content: '用一句话英文描述变更' })
  // The default instruction must not leak into the request.
  expect(body.messages[0].content).not.toContain('Conventional Commits')

  expect(consoleErrors).toEqual([])
})

test('AI generate surfaces readable error detail when completion is truncated before output', async ({
  page,
}, testInfo) => {
  seedAiModelConfig({ apiKey: 'sk-e2e-test' })(page)
  const consoleErrors = trackErrors(page)

  await page.route('https://api.deepseek.com/chat/completions', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        choices: [{ finish_reason: 'length', message: { role: 'assistant', content: '' } }],
      }),
    })
  })

  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()
  await page.getByRole('button', { name: 'Git', exact: true }).click()
  await expect(page.getByTestId('git-branch-name')).toHaveText('main')

  await page.getByTestId('git-ai-generate').click()
  await expect(page.getByText(/AI 生成失败：.*finish_reason=length/)).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath('git-ai-truncated-error.png'),
    animations: 'disabled',
  })

  expect(consoleErrors).toEqual([])
})
