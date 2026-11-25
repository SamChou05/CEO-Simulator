import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

// Render the workspace and real xterm instances offline. The fixture exposes
// only already-running sessions and never opens a terminal transport.
async function fixture(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  const p = makeProject('Shop', '/fixture/shop', 'main')
  p.id = 'shop'
  p.workers = [
    { id: 'iris', name: 'Iris', role: 'Engineer', skin: 0, chat: [], cwd: '/fixture/iris', branch: 'review' },
  ]
  const snapshot = { projects: [p], online: true, signedIn: true, models: [] }
  const assets = await workspaceBundle({ production: true, fonts: true })
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><body style="margin:0"><div id="root"></div>',
      })
    if (path === '/api/state') return route.fulfill({ json: snapshot })
    if (path !== '/relay.svg') errors.push(path)
    return route.fulfill({ status: 204 })
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((snapshot) => {
    localStorage.setItem('relay:view', 'map')
    window.EventSource = class {
      set onmessage(fn) {
        fn({ data: JSON.stringify(snapshot) })
      }
      close() {}
    }
    window.sockets = []
    window.events = []
    const items = ['a', 'b', 'c'].map((id, i) => ({
      id,
      title: 'Shell',
      openedAt: 10 + i,
      stopping: false,
      exit: i === 2 ? { exitCode: 0 } : null,
    }))
    window.WebSocket = class {
      static OPEN = 1
      readyState = 1
      constructor(url) {
        this.index = window.sockets.push(this) - 1
        this.scope = new URL(url).search
        queueMicrotask(() => {
          if (this.readyState !== 1) return
          this.onopen()
          this.emit({
            type: 'catalog',
            root: '/fixture/shop',
            cwd: '/fixture/shop',
            branch: 'main',
            actions: [],
            warnings: [],
          })
          this.list(window.nextList || items)
          window.nextList = null
        })
      }
      list(sessions) {
        this.emit({
          type: 'sessions',
          items: sessions,
          running: sessions.filter((s) => !s.exit).map((s) => ({ ...s, cwd: '/fixture/shop' })),
        })
      }
      emit(packet) {
        this.onmessage({ data: JSON.stringify(packet) })
      }
      send(raw) {
        const packet = JSON.parse(raw)
        window.events.push({ ...packet, index: this.index })
        if (packet.type === 'attach') {
          const buffer =
            packet.id === 'a' ? 'Build complete\r\nsrc/cart.ts:41' : 'Review ready\r\nsrc/shop.ts:20'
          const acknowledge = () =>
            this.emit({ type: 'attached', id: packet.id, buffer: '\x1b[6n' + buffer, readOnly: false })
          if (window.hold) this.release = acknowledge
          else queueMicrotask(acknowledge)
        }
      }
      close() {
        this.readyState = 3
        this.onclose?.({ code: 1006 })
      }
    }
  }, snapshot)
  await page.addStyleTag({ content: assets('.css') })
  await page.addScriptTag({ content: assets('.js') })
  await page.getByRole('region', { name: 'Team map' }).waitFor()
  await page.keyboard.press('ControlOrMeta+Backquote')
  const button = (name) => page.getByRole('button', { name, exact: true })
  const events = () => page.evaluate(() => window.events.filter((p) => p.type !== 'resize'))
  const saved = () =>
    page.evaluate(() => sessionStorage.getItem('relay.terminal.selection.v1.project=shop&worker='))
  const left = page.getByRole('group', { name: 'Shell 1', exact: true })
  const right = page.getByRole('group', { name: 'Shell 2', exact: true })
  await button('Shell 1').waitFor()
  assert.deepEqual(await events(), [])
  await button('Shell 1').click()
  await button('Split with Shell 2').waitFor()
  assert.equal(await button('Split with Shell 3').count(), 0)
  return { page, button, events, saved, left, right }
}

test('Split keeps two live terminals isolated, focuses either and expands the chosen pane in place', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, button, events, saved, left, right } = app
  const input = (pane) => pane.locator('.xterm-helper-textarea:focus')
  await page.evaluate(() => (window.hold = true))
  await button('Split with Shell 2').click()
  await page.waitForFunction(() => !!window.sockets[1]?.release)
  await page.evaluate(() => {
    window.sockets[1].emit({ type: 'attached', id: 'a', buffer: 'wrong session', readOnly: false })
    window.sockets[1].release()
    window.hold = false
  })
  await right.getByText('Review ready').waitFor()
  await left.getByText('Build complete').waitFor()
  await input(left).waitFor({ state: 'attached' })
  assert.equal(await saved(), 'a')
  const [a, b] = await Promise.all([left.boundingBox(), right.boundingBox()])
  assert.ok(a.width > 400 && a.y === b.y && a.x + a.width <= b.x)
  await page.keyboard.type('x')
  await button('Stop').click()
  await button('Confirm stop').waitFor()
  await button('Focus Shell 2').press('Enter')
  await input(right).waitFor({ state: 'attached' })
  assert.equal(await button('Confirm stop').count(), 0)
  await page.keyboard.type('y')
  assert.equal(await saved(), 'b')
  await page.evaluate(() => {
    window.sockets[0].emit({ type: 'data', id: 'a', data: '\r\nBackground update' })
    window.sockets[1].emit({ type: 'data', id: 'a', data: 'wrong session' })
  })
  await left.getByText('Background update').waitFor()
  assert.doesNotMatch(await right.innerText(), /Background|wrong session/)
  await left.locator('.term-host').click()
  await input(left).waitFor({ state: 'attached' })
  await page.keyboard.type('z')
  await page.keyboard.press('Shift+Escape')
  assert.ok(await button('Close terminal').evaluate((n) => document.activeElement === n))
  await page.setViewportSize({ width: 390, height: 720 })
  assert.ok((await right.boundingBox()).y >= (await left.boundingBox()).y + (await left.boundingBox()).height)
  await button('Show only Shell 2').click()
  await page.getByRole('button', { name: 'Shell 2', pressed: true }).waitFor()
  assert.equal(await page.locator('.term-host').count(), 1)
  await page.keyboard.type('w')
  assert.deepEqual(await events(), [
    { type: 'attach', id: 'a', index: 0 },
    { type: 'attach', id: 'b', index: 1 },
    { type: 'input', id: 'a', index: 0, data: 'x' },
    { type: 'input', id: 'b', index: 1, data: 'y' },
    { type: 'input', id: 'a', index: 0, data: 'z' },
    { type: 'input', id: 'b', index: 1, data: 'w' },
  ])
  assert.equal(await saved(), 'b')
  await page.setViewportSize({ width: 1440, height: 900 })
  await button('Split with Shell 1').click()
  await left.getByText('Build complete').waitFor()
  assert.ok((await left.boundingBox()).x > (await right.boundingBox()).x)
  await page.evaluate(() => window.sockets[2].close())
  await page.waitForFunction(() => !!window.sockets[3])
  await left.getByText('Build complete').waitFor()
  assert.deepEqual((await events()).slice(-2), [
    { type: 'attach', id: 'a', index: 2 },
    { type: 'attach', id: 'a', index: 3 },
  ])
  assert.equal(await saved(), 'b')
  await page.evaluate(() => window.sockets[3].emit({ type: 'removed', id: 'a' }))
  await left.getByText('Session removed.').waitFor()
  await button('Show only Shell 2').click()
  await page.getByRole('button', { name: 'Shell 2', pressed: true }).waitFor()
  await button('Close terminal').click()
  await page.waitForFunction(() => window.sockets.every((s) => s.readyState === 3))
  assert.ok(await page.evaluate(() => window.sockets.every((s) => s.scope === '?project=shop&worker=')))
})

test('A docked split rechecks the session identity and stays detached after a lost reply', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, button, events, saved, left, right } = app
  await button('Dock terminal').click()
  const dock = page.getByRole('region', { name: 'Terminal', exact: true })
  await dock.waitFor()
  await button('Split with Shell 2').waitFor()
  // The same ID with a different opening time cannot replace a reviewed session.
  await page.evaluate(() => {
    window.nextList = [{ id: 'b', title: 'Shell', openedAt: 77, stopping: false, exit: null }]
  })
  await button('Split with Shell 2').click()
  await right.getByText(/no longer available/).waitFor()
  assert.deepEqual(await events(), [
    { type: 'attach', id: 'a', index: 0 },
    { type: 'attach', id: 'a', index: 1 },
  ])
  assert.equal(await saved(), 'a')
  await button('Show only Shell 1').click()
  await page.evaluate(() => (window.hold = true))
  await button('Split with Shell 2').click()
  await page.waitForFunction(() => !!window.sockets[3]?.release)
  await button('Focus Shell 2').click()
  await page.keyboard.type('x')
  await page.evaluate(() => window.sockets[3].close())
  await right.getByText(/Session unavailable. Return/).waitFor()
  assert.equal(await saved(), '')
  assert.deepEqual((await events()).slice(2), [{ type: 'attach', id: 'b', index: 3 }])
  await button('Show only Shell 1').click()
  await page.evaluate(() => (window.hold = false))
  await button('Split with Shell 2').click()
  await right.getByText('Review ready').waitFor()
  const [a, b] = await Promise.all([left.boundingBox(), right.boundingBox()])
  assert.ok(a.y === b.y && a.x + a.width <= b.x)
  assert.equal(await saved(), 'a')
  await page.getByLabel('Terminal checkout').selectOption('iris')
  await page.waitForFunction(() => window.sockets.length === 7)
  assert.equal(await page.locator('.term-host').count(), 1)
  assert.ok(await page.evaluate(() => window.sockets.slice(0, 6).every((s) => s.readyState === 3)))
  assert.deepEqual((await events()).slice(3), [{ type: 'attach', id: 'b', index: 5 }])
})
