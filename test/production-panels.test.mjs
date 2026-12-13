import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { build } from 'vite'

// esbuild's single-file fixtures cannot exercise Vite's module loading,
// preload graph or a stale split chunk after updating the running app.
test('production panels load on demand and a failed nested import leaves the chat draft intact', async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), 'relay-panels-'))
  const pending = Promise.withResolvers()
  let browser
  t.after(async () => {
    pending.resolve()
    await browser?.close()
    await rm(outDir, { recursive: true, force: true })
  })
  const { output } = await build({
    root: fileURLToPath(new URL('..', import.meta.url)),
    logLevel: 'warn',
    build: { outDir, emptyOutDir: true, reportCompressedSize: false },
  })
  const files = new Set(output.map((item) => item.fileName))
  const chunk = (source) => {
    const found = output.find(
      (item) => item.type === 'chunk' && item.moduleIds.some((id) => id.endsWith('/' + source)),
    )
    assert.ok(found, 'Missing module ' + source)
    return found.fileName
  }
  const thread = chunk('details/Thread.tsx')
  const map = chunk('office/TeamMap.tsx')
  const terminal = chunk('terminal/TerminalPanel.tsx')
  const source = chunk('files/Files.tsx')
  const reads = new Map()
  const task = chunk('details/TaskPanel.tsx')
  const agent = chunk('details/WorkerForm.tsx')
  const message = chunk('details/Messages.tsx')
  browser = await chromium.launch().catch((error) => {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for production loading checks')
  })
  if (!browser) return
  const page = await browser.newPage({ offline: true, viewport: { width: 1360, height: 850 } })
  page.setDefaultTimeout(10000)
  const origin = 'https://relay.invalid/'
  const seen = new Set()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', async (route) => {
    const url = route.request().url()
    if (!url.startsWith(origin)) return route.abort()
    const file = url.slice(origin.length) || 'index.html'
    if (file === 'relay.svg') return route.fulfill({ status: 204 })
    if (!files.has(file)) return route.fulfill({ status: 404 })
    seen.add(file)
    reads.set(file, (reads.get(file) ?? 0) + 1)
    if (file === thread) await pending.promise
    if (file === task) return route.fulfill({ status: 404 })
    return route.fulfill({ path: join(outDir, file) })
  })
  await page.addInitScript(() => {
    localStorage.setItem('relay:view', 'office')
    const project = {
      id: 'atlas',
      name: 'Atlas',
      cwd: '/example',
      branch: 'main',
      workers: ['Morgan', 'Casey'].map((name, skin) => ({
        id: name,
        name,
        skin,
        role: 'Engineer',
        chat: [],
      })),
      tasks: [],
      messages: [],
      issues: [],
      events: [],
      notes: [],
    }
    window.EventSource = class {
      set onmessage(handler) {
        handler({ data: JSON.stringify({ online: true, signedIn: true, projects: [project] }) })
      }
      close() {}
    }
  })
  await page.goto(origin)
  const trigger = page.locator('.agent-main').filter({ hasText: 'Morgan' })
  await trigger.waitFor()
  for (const file of [thread, task, agent, message, map, terminal, source])
    assert.equal(seen.has(file), false, file)
  // Shared dependencies should already be on their way even while the
  // requested panel is still in flight.
  await Promise.all([
    page.waitForRequest(origin + thread),
    page.waitForRequest(origin + chunk('details/DetailFrame.tsx')),
    page.locator('.agent-main').filter({ hasText: 'Casey' }).press('Enter'),
  ])
  // Dismiss the still-loading chat, then open another. Its pending import
  // is shared but neither its visit nor its focus belongs to the first chat.
  const waiting = page.getByRole('dialog', { name: 'Thread with Casey' })
  await waiting.getByText('Opening…').waitFor()
  await page.keyboard.press('Escape')
  await waiting.waitFor({ state: 'detached' })
  await trigger.click()
  const chat = page.getByRole('dialog', { name: 'Thread with Morgan' })
  await chat.getByText('Opening…').waitFor()
  assert.equal(await page.evaluate(() => sessionStorage.getItem('relay:recent-threads:v1')), null)
  pending.resolve()
  const draft = chat.getByLabel('Message Morgan')
  await draft.waitFor()
  assert.ok(await chat.evaluate((el) => el.contains(document.activeElement)))
  await draft.click()
  await page.keyboard.type('Unsent draft')
  await page.waitForFunction(() => sessionStorage.getItem('relay:recent-threads:v1'))
  assert.equal(reads.get(thread), 1)
  assert.deepEqual(
    await page.evaluate(() =>
      JSON.parse(sessionStorage.getItem('relay:recent-threads:v1')).map((r) => r.worker),
    ),
    ['Morgan'],
  )
  assert.equal(seen.has(thread), true)
  for (const file of [task, agent, message, map, terminal, source]) assert.equal(seen.has(file), false, file)

  await chat.getByTitle('Send to a teammate').click()
  const compose = page.getByRole('dialog', { name: 'New message' })
  await compose.locator('.rd').waitFor()
  assert.equal(seen.has(message), true)
  assert.equal(seen.has(task), false)
  await compose.getByRole('button', { name: 'Back', exact: true }).click()
  await chat.getByTitle('New task', { exact: true }).click()
  const error = page.getByRole('alert').filter({ hasText: 'This panel couldn’t open' })
  await error.getByRole('button', { name: 'Close panel' }).click()
  assert.equal(seen.has(task), true)
  // A cached failed import remains recoverable, without a request loop.
  await chat.getByTitle('New task', { exact: true }).click()
  await error.getByRole('button', { name: 'Close panel' }).click()
  assert.equal(reads.get(task), 1)
  assert.equal(await draft.inputValue(), 'Unsent draft')
  assert.equal(seen.has(agent), false)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+Shift+a')
  await page
    .getByRole('dialog', { name: 'Add agent' })
    .getByLabel('Agent name')
    .and(page.locator(':focus'))
    .waitFor()
  assert.equal(seen.has(agent), true)
  await page.keyboard.press('Escape')
  await page.getByTitle('Map', { exact: true }).click()
  await page.getByRole('button', { name: 'Open Morgan conversation' }).click()
  assert.equal(await draft.inputValue(), 'Unsent draft')
  assert.equal(reads.get(map), 1)
  assert.equal(reads.get(thread), 1)
  assert.equal(seen.has(terminal), false)
  assert.equal(seen.has(source), false)
  assert.deepEqual(errors, [])
})
