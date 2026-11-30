import { expect, test, type Page } from '@playwright/test'

// 拖入外部文件：模拟 OS 级文件拖放（DataTransfer + DragEvent 派发到 window），
// 断言外部只读页签、专用视图（文本/图片/二进制）与拖放遮罩的出现与消失。
test.use({ viewport: { width: 1100, height: 720 }, reducedMotion: 'reduce' })

interface DropFile {
  name: string
  mime: string
  base64: string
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
      dt.items.add(new File([bytes], p.name, { type: p.mime }))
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

test('dropped text file opens as a read-only external tab', async ({ page }, testInfo) => {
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

  const tab = page.getByRole('tab', { name: 'hello.txt' })
  await expect(tab).toBeVisible()
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('pre')).toContainText('hello from the operating system')
  await expect(page.getByText('外部文件', { exact: true })).toBeVisible()

  // 拖放不得触发 webview 导航。
  expect(new URL(page.url()).pathname).toBe('/')

  // 切回项目文件页签再切回外部页签，验证两类页签可自由切换。
  await page.getByRole('tab', { name: 'README.md' }).click()
  await expect(page.getByRole('tab', { name: 'hello.txt' })).toHaveAttribute(
    'aria-selected',
    'false',
  )
  await page.getByRole('tab', { name: 'hello.txt' }).click()
  await expect(page.locator('pre')).toContainText('hello from the operating system')

  await page.screenshot({ path: testInfo.outputPath('external-text.png'), animations: 'disabled' })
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
