import { expect, test, type Page } from '@playwright/test'

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  page.on('pageerror', (err) => errors.push(String(err)))
  return errors
}

test('video preview loads webm metadata, resolution pill, loop and speed controls', async ({
  page,
}, testInfo) => {
  const consoleErrors = trackConsoleErrors(page)

  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()

  // Expand assets/ and open the demo clip video asset.
  await page.getByRole('treeitem', { name: 'assets' }).click()
  const webmItem = page.getByRole('treeitem', { name: 'demo-clip.webm' })
  await expect(webmItem).toBeVisible()
  await webmItem.click()

  const region = page.getByRole('region', { name: '视频预览：demo-clip.webm' })
  await expect(region).toBeVisible()
  await expect(region.getByText('video/webm')).toBeVisible()

  // Wait for video metadata: 192x108, 2s duration.
  const video = region.locator('video')
  await expect
    .poll(() => video.evaluate((el: HTMLVideoElement) => el.readyState))
    .toBeGreaterThanOrEqual(1)
  await expect(region.getByText('192 × 108 px')).toBeVisible()
  await expect(region.getByText('0:02')).toBeVisible()

  await page.screenshot({ path: testInfo.outputPath('video-preview.png'), animations: 'disabled' })

  // Frame stepping: one frame per press, back with ",", forward with ".".
  const counter = region.getByTestId('video-frame-counter')
  const stepBack = region.getByRole('button', { name: '上一帧' })
  await expect(counter).toHaveText('帧 0')
  await expect(stepBack).toBeDisabled()

  await region.getByRole('button', { name: '下一帧' }).click()
  await expect(counter).toHaveText('帧 1')
  await expect
    .poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime))
    .toBeGreaterThan(0.12)

  // Shortcuts work with the video itself focused (native controls active).
  await video.focus()
  await page.keyboard.press('.')
  await expect(counter).toHaveText('帧 2')
  await page.keyboard.press(',')
  await expect(counter).toHaveText('帧 1')
  await stepBack.click()
  await expect(counter).toHaveText('帧 0')
  await expect(stepBack).toBeDisabled()

  // Loop toggle updates the underlying <video> state.
  const loopBtn = region.getByRole('button', { name: '切换循环' })
  await loopBtn.click()
  await expect(loopBtn).toHaveAttribute('aria-pressed', 'true')
  expect(await video.evaluate((el: HTMLVideoElement) => el.loop)).toBe(true)

  // Speed selector updates the underlying <video> state.
  await region.getByRole('button', { name: '1.5x' }).click()
  expect(await video.evaluate((el: HTMLVideoElement) => el.playbackRate)).toBe(1.5)

  // Space on the preview region toggles playback (user gesture satisfies autoplay policy).
  await region.click()
  await page.keyboard.press('Space')
  await expect
    .poll(() => video.evaluate((el: HTMLVideoElement) => el.paused), { timeout: 5_000 })
    .toBe(false)

  // Mode switcher can toggle between 视频 and 信息 (fallback) previewers.
  await page.getByRole('button', { name: '信息', exact: true }).click()
  await expect(page.getByText('二进制文件无法在文本预览器中显示')).toBeVisible()
  await page.getByRole('button', { name: '视频', exact: true }).click()
  await expect(region).toBeVisible()

  expect(consoleErrors).toEqual([])
})
