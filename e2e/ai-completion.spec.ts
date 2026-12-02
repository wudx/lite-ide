import { expect, test, type Page } from '@playwright/test'

// AI Tab completion (ghost text) over the code editor of the mock demo
// project. The provider endpoint is intercepted so no real network call
// happens; the captured request body doubles as the assertion surface for
// the context management (file identity + cursor-relative slices).
const AI_STORAGE_KEY = 'lite-ide.ai-model.v1'
const SUGGESTION = 'console.log("ai-hello")'
// Second request answers differently so the Esc step can prove the second
// suggestion was NOT inserted (the first one legitimately stays after Tab).
const SECOND_SUGGESTION = 'console.log("ai-second")'
const TYPED_LINE = 'function renderGreeting() {'

const AI_SETTINGS = {
  providerId: 'deepseek',
  providers: {
    deepseek: {
      apiKey: 'e2e-test-key',
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-chat',
    },
  },
}

interface CapturedRequest {
  auth: string | null
  messages: Array<{ role: string; content: string }>
}

async function seedAiSettings(page: Page): Promise<void> {
  await page.addInitScript(
    ({ key, value }) => {
      localStorage.setItem(key, value)
    },
    { key: AI_STORAGE_KEY, value: JSON.stringify(AI_SETTINGS) },
  )
}

async function openKernelTs(page: Page): Promise<void> {
  await page.getByRole('treeitem', { name: 'src' }).click()
  await page.getByRole('treeitem', { name: 'kernel.ts' }).click()
  await expect(page.getByRole('tab', { name: 'kernel.ts' })).toBeVisible()
  await expect(page.locator('.cm-content')).toBeVisible()
}

async function typeAtDocEnd(page: Page, line: string): Promise<void> {
  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Enter')
  await page.keyboard.type(line, { delay: 15 })
}

test('typing pause shows ghost text, Tab accepts it, Esc dismisses it', async (
  { page },
  testInfo,
) => {
  const consoleErrors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  const requests: CapturedRequest[] = []
  await page.route('**/chat/completions', async (route) => {
    const index = requests.length
    requests.push({
      auth: route.request().headers()['authorization'] ?? null,
      messages: (
        route.request().postDataJSON() as { messages: CapturedRequest['messages'] }
      ).messages,
    })
    await route.fulfill({
      status: 200,
      json: {
        choices: [
          {
            message: { role: 'assistant', content: index === 0 ? SUGGESTION : SECOND_SUGGESTION },
            finish_reason: 'stop',
          },
        ],
      },
    })
  })

  await seedAiSettings(page)
  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()
  await openKernelTs(page)

  // Status-bar toggle reflects the default-on preference.
  const toggle = page.getByTestId('statusbar-ai-complete')
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')

  // One request for the whole typed line (per-keystroke debounce resets).
  await typeAtDocEnd(page, TYPED_LINE)
  const ghost = page.locator('.cm-ghostText')
  await expect(ghost).toHaveText(SUGGESTION)
  expect(requests).toHaveLength(1)

  // Context management: provider auth, file identity, cursor marker and the
  // typed prefix are all part of the prompt; no markdown allowed in reply.
  expect(requests[0].auth).toBe('Bearer e2e-test-key')
  expect(requests[0].messages[0].role).toBe('system')
  expect(requests[0].messages[1].content).toContain('src/kernel.ts')
  expect(requests[0].messages[1].content).toContain('<insert_here/>')
  expect(requests[0].messages[1].content).toContain(TYPED_LINE)

  await page.screenshot({ path: testInfo.outputPath('ai-completion-ghost.png'), animations: 'disabled' })

  // Tab accepts: suggestion lands in the document, ghost disappears, and no
  // follow-up request is chained from the accept transaction.
  await page.keyboard.press('Tab')
  await expect(page.locator('.cm-content')).toContainText(SUGGESTION)
  await expect(page.locator('.cm-ghostText')).toHaveCount(0)
  expect(requests).toHaveLength(1)

  // Escape dismisses without inserting; still no extra request.
  await typeAtDocEnd(page, 'const answer = ')
  await expect(ghost).toHaveText(SECOND_SUGGESTION)
  expect(requests).toHaveLength(2)
  await page.screenshot({ path: testInfo.outputPath('ai-completion-ghost-2.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  await expect(page.locator('.cm-ghostText')).toHaveCount(0)
  await expect(page.locator('.cm-content')).not.toContainText(SECOND_SUGGESTION)
  expect(requests).toHaveLength(2)

  expect(consoleErrors).toEqual([])
})

test('status-bar toggle disables the completion engine', async ({ page }, testInfo) => {
  const requests: CapturedRequest[] = []
  await page.route('**/chat/completions', async (route) => {
    requests.push({ auth: null, messages: [] })
    await route.fulfill({
      status: 200,
      json: { choices: [{ message: { role: 'assistant', content: SUGGESTION }, finish_reason: 'stop' }] },
    })
  })

  await seedAiSettings(page)
  await page.goto('/')
  await expect(page.getByRole('tree')).toBeVisible()
  await openKernelTs(page)

  const toggle = page.getByTestId('statusbar-ai-complete')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')

  await typeAtDocEnd(page, TYPED_LINE)
  // Give any (wrongly) fired debounce request time to land, then assert none.
  await page.waitForTimeout(900)
  await expect(page.locator('.cm-ghostText')).toHaveCount(0)
  expect(requests).toHaveLength(0)

  await page.screenshot({ path: testInfo.outputPath('ai-completion-disabled.png'), animations: 'disabled' })
})
