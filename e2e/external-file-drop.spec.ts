import { expect, test, type Page } from '@playwright/test'

// 拖入外部文件：模拟 OS 级文件拖放（DataTransfer + DragEvent 派发到 window），
// 断言文本进入可编辑的代码视图并经另存为落入项目、其余类型走只读视图
// （图片/二进制/超限文本），拖放遮罩的出现与消失，以及桌面端带原始路径的
// 拖入（mock 经 __liteidePath 注入）可直接写回、不弹另存为。
test.use({ viewport: { width: 1100, height: 720 }, reducedMotion: 'reduce' })

const SAVE_AS_PLACEHOLDER = 'notes.md 或 src/notes.md'

function activeWorkspace(page: Page) {
  return page.locator('section[data-active="true"]')
}

interface DropFile {
  name: string
  mime: string
  base64: string
  /** 模拟桌面端 drag-drop 事件提供的绝对路径；浏览器真实拖放没有该值。 */
  osPath?: string
}

const TEXT_FILE: DropFile = {
  name: 'hello.txt',
  mime: 'text/plain',
  base64: btoa('hello from the operating system\nsecond line'),
}

// 1x1 红色 PNG。
const PNG_FILE: DropFile = {
  name: 'dot.png',
  mime: 'image/png',
  base64:
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
}

// "MZ" 开头带 NUL 字节的二进制签名。
const BINARY_FILE: DropFile = {
  name: 'tool.exe',
  mime: '',
  base64: btoa(String.fromCharCode(0x4d, 0x5a, 0x00, 0x90, 0x00, 0x03)),
}

async function dropFromOS(page: Page, files: DropFile[]): Promise<void> {
  await page.evaluate((payloads) => {
    const dt = new DataTransfer()
    for (const p of payloads) {
      const bytes = Uint8Array.from(atob(p.base64), (c) => c.charCodeAt(0))
      const file = new File([bytes], p.name, { type: p.mime })
      if (p.osPath) {
        Object.defineProperty(file, '__liteidePath', { value: p.osPath })
      }
      dt.items.add(file)
    }
    window.dispatchEvent(
      new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }),
    )
  }, files)
}

async function fireDragEvent(page: Page, type: 'dragenter' | 'dragleave'): Promise<void> {
  await page.evaluate((dragType) => {
    const dt = new DataTransfer()
    dt.items.add(new File([new Uint8Array([1])], 'x.txt', { type: 'text/plain' }))
    window.dispatchEvent(
      new DragEvent(dragType, { bubbles: true, cancelable: true, dataTransfer: dt }),
    )
  }, type)
}

test('dropped text file opens editable and saves into the project on demand', async ({
  page,
}, testInfo) => {
  const consoleErrors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => consoleErrors.push(String(err)))

  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()

  // 混合场景：先打开一个项目文件，再拖入外部文件，两类页签共存。
  await page.getByRole('treeitem', { name: 'README.md' }).click()
  await expect(page.getByRole('tab', { name: 'README.md' })).toBeVisible()

  await dropFromOS(page, [TEXT_FILE])

  const workspace = activeWorkspace(page)
  const tab = workspace.getByRole('tab', { name: 'hello.txt' })
  await expect(tab).toHaveAttribute('aria-selected', 'true')

  // 文本进入代码编辑器而非只读视图；带外部文件徽章，且不算"已保存"。
  const editor = workspace.locator('.cm-content')
  await expect(editor).toContainText('hello from the operating system')
  await expect(workspace.locator('pre')).toHaveCount(0)
  await expect(workspace.getByText('外部文件', { exact: true })).toBeVisible()
  await expect(workspace.getByText('已保存', { exact: true })).toHaveCount(0)
  await expect(workspace.getByTitle('有未保存的更改')).toHaveCount(0)

  // 拖放不得触发 webview 导航。
  expect(new URL(page.url()).pathname).toBe('/')

  // 切到项目文件页签再切回：内容保持，仍是同一个可编辑缓冲。
  await workspace.getByRole('tab', { name: 'README.md' }).click()
  await expect(tab).toHaveAttribute('aria-selected', 'false')
  await tab.click()
  await expect(editor).toContainText('hello from the operating system')
  await page.screenshot({ path: testInfo.outputPath('external-text.png'), animations: 'disabled' })

  // 编辑 → 脏标记；工具栏出现「保存」按钮（虚拟缓冲没有可还原的磁盘副本，故无「还原」），
  // 点击走另存为弹层（预填原文件名），不会直接写盘。
  await editor.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' edited')
  await expect(workspace.getByTitle('有未保存的更改')).toBeVisible()
  await expect(workspace.getByText('未保存', { exact: true })).toBeVisible()
  const saveButton = workspace.getByTitle('保存文件 (Ctrl+S)')
  await expect(saveButton).toBeVisible()
  await expect(workspace.getByTitle('还原未保存的更改')).toHaveCount(0)
  await saveButton.click()
  const saveAsInput = workspace.getByPlaceholder(SAVE_AS_PLACEHOLDER)
  await expect(saveAsInput).toBeVisible()
  await expect(saveAsInput).toHaveValue('hello.txt')
  await expect(workspace.getByText('保存 hello.txt', { exact: true })).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath('external-save-as.png'),
    animations: 'disabled',
  })

  // 存入项目内嵌套路径：页签转为普通项目文件，资源管理器出现新文件。
  await saveAsInput.fill('dropped/hello.txt')
  await saveAsInput.press('Enter')
  await expect(saveAsInput).toBeHidden()
  await expect(workspace.getByText('外部文件', { exact: true })).toHaveCount(0)
  await expect(workspace.getByText('已保存', { exact: true })).toBeVisible()
  await expect(workspace.getByRole('navigation', { name: '文件路径' })).toContainText('dropped')
  await page.getByRole('treeitem', { name: 'dropped', exact: true }).click()
  await expect(page.getByRole('treeitem', { name: 'hello.txt' })).toBeVisible()

  // 之后就是普通文件：出现「还原」，再编辑 Ctrl+S 直接写盘，不再弹另存为。
  await editor.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' again')
  await expect(workspace.getByText('未保存', { exact: true })).toBeVisible()
  await expect(workspace.getByTitle('还原未保存的更改')).toBeVisible()
  await page.keyboard.press('Control+s')
  await expect(workspace.getByText('已保存', { exact: true })).toBeVisible()
  await expect(saveAsInput).toHaveCount(0)

  // 关闭后从资源管理器重新打开，确认内容确实落盘，而不只是留在内存缓冲里。
  await page.keyboard.press('Control+w')
  await expect(tab).toHaveCount(0)
  await page.getByRole('treeitem', { name: 'hello.txt' }).click()
  await expect(workspace.locator('.cm-content')).toContainText('second line edited again')

  expect(consoleErrors).toEqual([])
})

test('a dropped file with an origin path saves straight back without save-as', async ({
  page,
}, testInfo) => {
  const consoleErrors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => consoleErrors.push(String(err)))

  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()

  // 模拟桌面端：拖入时携带原始绝对路径（真实路径由 Tauri drag-drop 事件提供）。
  await dropFromOS(page, [
    { ...TEXT_FILE, osPath: 'C:/Users/demo/Desktop/hello.txt' },
  ])

  const workspace = activeWorkspace(page)
  const tab = workspace.getByRole('tab', { name: 'hello.txt' })
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  await expect(workspace.getByText('外部文件', { exact: true })).toBeVisible()

  // 未修改时与磁盘一致：直接显示"已保存"（无路径的拖入不算已保存）。
  await expect(workspace.getByText('已保存', { exact: true })).toBeVisible()

  // 编辑 → Ctrl+S 直接写回原文件：不弹另存为，脏标记消失回到"已保存"。
  const editor = workspace.locator('.cm-content')
  await editor.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' saved in place')
  await expect(workspace.getByText('未保存', { exact: true })).toBeVisible()
  await page.keyboard.press('Control+s')
  await expect(workspace.getByText('已保存', { exact: true })).toBeVisible()
  await expect(workspace.getByText('未保存', { exact: true })).toHaveCount(0)
  await expect(workspace.getByPlaceholder(SAVE_AS_PLACEHOLDER)).toHaveCount(0)
  await page.screenshot({
    path: testInfo.outputPath('external-direct-save.png'),
    animations: 'disabled',
  })

  // 再编辑后关页签选"保存"：直接写回并关闭，全程不出现另存为弹层。
  await editor.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' again')
  await expect(workspace.getByText('未保存', { exact: true })).toBeVisible()
  await page.keyboard.press('Control+w')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('是否保存对“hello.txt”所做的更改？')
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  await expect(tab).toHaveCount(0)
  await expect(workspace.getByPlaceholder(SAVE_AS_PLACEHOLDER)).toHaveCount(0)
  await expect(dialog).toBeHidden()

  expect(consoleErrors).toEqual([])
})

test('closing an edited dropped tab asks to save and discards cleanly', async ({ page }) => {
  const consoleErrors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => consoleErrors.push(String(err)))

  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()

  await dropFromOS(page, [TEXT_FILE])
  const workspace = activeWorkspace(page)
  const tab = workspace.getByRole('tab', { name: 'hello.txt' })
  await workspace.locator('.cm-content').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type('!')
  await expect(workspace.getByTitle('有未保存的更改')).toBeVisible()

  const dialog = page.getByRole('dialog')

  // 关闭脏页签先确认；取消则页签保留（标题栏的关闭叉号同名，按文本定位操作按钮）。
  await page.keyboard.press('Control+w')
  await expect(dialog).toContainText('是否保存对“hello.txt”所做的更改？')
  await dialog.getByText('取消', { exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(tab).toBeVisible()

  // 选"保存"转到另存为弹层并中止关闭（关闭动作留给用户保存后重来）。
  await page.keyboard.press('Control+w')
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  const saveAsInput = workspace.getByPlaceholder(SAVE_AS_PLACEHOLDER)
  await expect(saveAsInput).toBeVisible()
  await expect(tab).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(saveAsInput).toBeHidden()

  // 选"不保存"丢弃更改并关闭页签。
  await page.keyboard.press('Control+w')
  await dialog.getByRole('button', { name: '不保存', exact: true }).click()
  await expect(tab).toHaveCount(0)

  expect(consoleErrors).toEqual([])
})

test('oversized dropped text stays read-only with a truncation notice', async ({ page }) => {
  const consoleErrors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => consoleErrors.push(String(err)))

  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()

  // 超过 2MB 解码上限的文本在页面内构造，避免经测试协议传输大负载。
  await page.evaluate(() => {
    const dt = new DataTransfer()
    dt.items.add(
      new File(['x'.repeat(2 * 1024 * 1024 + 16)], 'big.log', { type: 'text/plain' }),
    )
    window.dispatchEvent(
      new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }),
    )
  })

  const workspace = activeWorkspace(page)
  await expect(workspace.getByRole('tab', { name: 'big.log' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(workspace.getByText('文件较大，仅加载前 2.0 MB')).toBeVisible()
  // 只是截断副本，不进入编辑器。
  await expect(workspace.locator('.cm-editor')).toHaveCount(0)
  await expect(workspace.locator('pre')).toContainText('xxxx')

  expect(consoleErrors).toEqual([])
})

test('dropped image renders via blob url', async ({ page }, testInfo) => {
  const consoleErrors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => consoleErrors.push(String(err)))

  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()

  await dropFromOS(page, [PNG_FILE])

  const img = page.locator('img[alt="dot.png"]')
  await expect(img).toBeVisible()
  const src = await img.getAttribute('src')
  expect(src?.startsWith('blob:')).toBe(true)
  // 图片真实解码加载成功。
  await expect
    .poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth === 1))
    .toBe(true)

  await page.screenshot({ path: testInfo.outputPath('external-image.png'), animations: 'disabled' })
  expect(consoleErrors).toEqual([])
})

test('dropped binary file falls back to a metadata card', async ({ page }, testInfo) => {
  const consoleErrors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => consoleErrors.push(String(err)))

  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()

  await dropFromOS(page, [BINARY_FILE])

  await expect(page.getByText('二进制文件')).toBeVisible()
  // 卡片内的 mono 文件名（页签与面包屑也会出现同名文本，需收窄定位）。
  await expect(page.locator('span.font-mono', { hasText: 'tool.exe' })).toBeVisible()

  await page.screenshot({ path: testInfo.outputPath('external-binary.png'), animations: 'disabled' })
  expect(consoleErrors).toEqual([])
})

test('multiple dropped files open as separate tabs with the last active', async ({ page }) => {
  const consoleErrors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => consoleErrors.push(String(err)))

  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()

  await dropFromOS(page, [TEXT_FILE, PNG_FILE])

  await expect(page.getByRole('tab', { name: 'hello.txt' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'dot.png' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'dot.png' })).toHaveAttribute('aria-selected', 'true')

  expect(consoleErrors).toEqual([])
})

test('drop overlay appears while dragging and hides after the drop', async ({ page }) => {
  const consoleErrors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => consoleErrors.push(String(err)))

  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()

  await fireDragEvent(page, 'dragenter')
  const overlay = page.getByText('释放以打开文件')
  await expect(overlay).toBeVisible()

  // 拖拽离开窗口时遮罩隐藏，且不会误开页签。
  await fireDragEvent(page, 'dragleave')
  await expect(overlay).toBeHidden()
  await expect(page.getByRole('tab', { name: 'hello.txt' })).toHaveCount(0)

  await fireDragEvent(page, 'dragenter')
  await expect(overlay).toBeVisible()

  await dropFromOS(page, [TEXT_FILE])
  await expect(overlay).toBeHidden()
  await expect(page.getByRole('tab', { name: 'hello.txt' })).toBeVisible()

  expect(consoleErrors).toEqual([])
})
