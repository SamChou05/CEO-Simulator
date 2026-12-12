import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('Office and List drop live tool claims on disconnect and wait for an accepted snapshot', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for stream checks')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 1400, height: 900 } })
  const errors = []
  page.setDefaultTimeout(4500)
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/')
      return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (url.pathname === '/relay.svg') return route.fulfill({ status: 204 })
    errors.push(url.pathname)
    return route.abort()
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate(() => {
    const worker = {
      id: 'engineer',
      name: 'Iris',
      role: 'Engineer',
      chat: [],
      skin: 1,
      run: { task: 'a', turn: 't' },
    }
    const project = {
      id: 'p',
      name: 'Testing',
      cwd: '/tmp/placeholder',
      branch: 'main',
      workers: [worker],
      tasks: [{ id: 'a', worker: worker.id, status: 'working', title: 'Prepare files', deps: [] }],
      messages: [],
      notes: [],
      issues: [],
      events: [],
    }
    window.emit = (n, count) => {
      worker.run.activity = count ? [{ kind: 'file', count, since: Date.now() }] : []
      const data = JSON.stringify({ projects: [project], online: true, signedIn: true })
      window.stream.update({ lastEventId: 'one:' + n, data })
    }
    window.EventSource = class {
      constructor() {
        window.stream = this
      }
      set onmessage(fn) {
        this.update = fn
        window.emit(3, 2)
      }
      close() {}
    }
  })
  const output = await workspaceBundle({ fonts: true, production: true })
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const lose = () => page.evaluate(() => window.stream.onerror())
  const send = (n, count) => page.evaluate(([n, count]) => window.emit(n, count), [n, count])
  await button('Activity for Iris').click()
  await page.getByText('2 file changes', { exact: true }).waitFor()
  await lose()
  const offline = page.getByText('Live activity unavailable · reconnecting')
  await offline.waitFor()
  await page.evaluate(() => window.stream.update({ lastEventId: 'one:4', data: 'broken' }))
  await send(2, 99)
  await offline.waitFor()
  assert.equal(await page.getByText(/file changes/).count(), 0)
  await send(4, 3)
  await page.getByText('3 file changes', { exact: true }).waitFor()
  await button('Close agent activity').click()
  await button('List').click()
  const list = page.locator('.thread-item')
  await list.getByText('3 file changes', { exact: true }).waitFor()
  await lose()
  await page.getByText(/last known state while reconnecting/).waitFor()
  assert.doesNotMatch(await list.innerHTML(), /file changes|Open now/)
  await send(5, 0)
  await page.getByText(/last known state while reconnecting/).waitFor({ state: 'hidden' })
  assert.doesNotMatch(await list.innerHTML(), /file changes|Open now/)
  assert.deepEqual(errors, [])
})
