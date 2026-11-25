import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

// Real workspace, real xterm. Fake the local transport and explicitly
// release attach acknowledgements after the user goes back to the chat.
async function fixture(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const p = makeProject('Shop', '/fixture/shop', 'main')
  p.id = 'shop'
  p.workers = [
    {
      id: 'nova',
      name: 'Nova',
      role: 'Engineer',
      skin: 0,
      chat: [],
      cwd: '/fixture/review',
      branch: 'review',
    },
    { id: 'pip', name: 'Pip', role: 'Reviewer', skin: 1, chat: [] },
  ]
  const snapshot = { projects: [p], online: true, signedIn: true, models: [] }
  const assets = await workspaceBundle({ production: true, fonts: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 1440, height: 900 } })
  const errors = []
  page.setDefaultTimeout(5000)
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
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
  await page.evaluate((initial) => {
    localStorage.setItem('relay:view', 'map')
    localStorage.setItem('relay:prefs', JSON.stringify({ dock: true }))
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (state) => fn({ data: JSON.stringify(state) })
        window.publish(initial)
      }
      close() {}
    }
    const sessions = new Map()
    window.events = []
    window.active = 0
    window.WebSocket = class {
      static OPEN = 1
      readyState = 1
      constructor(url) {
        const query = new URL(url).searchParams
        this.worker = query.get('worker')
        this.cwd = this.worker === 'nova' ? '/fixture/review' : '/fixture/shop'
        window.events.push({
          type: 'connect',
          project: query.get('project'),
          worker: this.worker,
          count: ++window.active,
        })
        queueMicrotask(() => {
          if (this.readyState !== 1) return
          this.onopen()
          this.receive({
            type: 'catalog',
            root: '/fixture/shop',
            cwd: this.cwd,
            branch: this.worker ? 'review' : 'main',
            warnings: [],
            actions: [],
          })
          this.list()
        })
      }
      list() {
        const items = sessions.get(this.worker) || []
        this.receive({ type: 'sessions', items, running: items.map((s) => ({ ...s, cwd: this.cwd })) })
      }
      receive(packet) {
        if (this.readyState === 1) this.onmessage({ data: JSON.stringify(packet) })
      }
      send(raw) {
        const packet = JSON.parse(raw)
        window.events.push({ ...packet, worker: this.worker })
        const attach = (id) =>
          this.receive({ type: 'attached', id, readOnly: false, buffer: 'src/file.ts:2' })
        if (packet.type === 'start') {
          const item = { id: 'mock-' + this.worker, title: 'Shell', openedAt: 1, exit: null, stopping: false }
          sessions.set(this.worker, [item])
          queueMicrotask(() => {
            attach(item.id)
            this.list()
          })
        }
        if (packet.type === 'attach') {
          if (!sessions.get(this.worker)?.some((item) => item.id === packet.id)) throw Error('Wrong checkout')
          if (window.hold)
            window.release = () => {
              window.hold = false
              attach(packet.id)
            }
          else queueMicrotask(() => attach(packet.id))
        }
      }
      close() {
        this.readyState = 3
        window.active--
      }
    }
  }, snapshot)
  await page.addStyleTag({ content: assets('.css') })
  await page.addScriptTag({ content: assets('.js') })
  const map = page.getByRole('region', { name: 'Team map' })
  await map.waitFor()
  return { page, map, snapshot }
}

test('A bottom terminal shares space and keyboard focus with the map and agent chat, without duplicated shells', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, map, snapshot } = app
  const button = (name) => page.getByRole('button', { name, exact: true })
  const modal = page.getByRole('dialog', { name: 'Terminal' })
  const dock = page.getByRole('region', { name: 'Terminal', exact: true })
  const divider = page.getByRole('separator', { name: 'Resize terminal' })
  const chat = page.getByRole('dialog', { name: 'Thread with Nova' })
  const draft = chat.getByRole('textbox', { name: 'Message Nova' })
  const current = page.locator('.term-tabs [aria-pressed=true]')
  const checkout = page.getByLabel('Terminal checkout')
  const preference = () => page.evaluate(() => JSON.parse(localStorage.getItem('relay:terminal-dock:v1')))
  const shortcut = () => page.keyboard.press('ControlOrMeta+Backquote')
  const focused = (el) => el.evaluate((node) => node === document.activeElement)
  const assertFits = async () => {
    const [m, d, c] = await Promise.all([map.boundingBox(), dock.boundingBox(), chat.boundingBox()])
    assert.ok(m.y + m.height <= d.y && d.x + d.width <= c.x + 1)
    assert.ok(
      await dock.evaluate((el) =>
        [el, ...el.querySelectorAll('.term-heading,.term-controls,.term-foot,.term-dock-content')].every(
          (row) => row.scrollWidth <= row.clientWidth + 1,
        ),
      ),
    )
  }

  await shortcut()
  await modal.waitFor()
  await checkout.selectOption('nova')
  await button('New shell').click()
  await current.waitFor()
  await page.evaluate(() => (window.hold = true))
  await button('Dock terminal').click()
  await dock.waitFor()
  await page.waitForFunction(() => typeof window.release === 'function')
  await map.getByRole('button', { name: 'Open Nova conversation' }).click()
  await draft.fill('Keep this draft')
  await page.evaluate(() => window.release())
  await current.waitFor()
  assert.ok(await focused(draft))
  assert.deepEqual(await preference(), { dock: true })
  assert.equal(await checkout.inputValue(), 'nova')
  await assertFits()
  // Even an explicit attachment must not reclaim focus after the user
  // resumes writing while the server is still replying.
  const resizes = await page.evaluate(() => {
    window.hold = true
    window.release = null
    return window.events.filter((p) => p.type === 'resize').length
  })
  await current.click()
  await draft.focus()
  await page.evaluate(() => window.release())
  await page.waitForFunction((n) => window.events.filter((p) => p.type === 'resize').length > n, resizes)
  assert.ok(await focused(draft))
  // A slow file lookup cannot open a dialog over newer work in the chat.
  const line = dock.locator('.xterm-rows > div').filter({ hasText: 'src/file.ts:2' })
  const { x, y, width, height } = await line.boundingBox()
  await page.mouse.move(x + 1, y + height / 2)
  await page.mouse.down()
  await page.mouse.move(x + width - 2, y + height / 2, { steps: 4 })
  await page.mouse.up()
  const release = Promise.withResolvers()
  const lookups = []
  await page.route('**/api/action', async (route) => {
    lookups.push(route.request().postDataJSON().type)
    await release.promise
    const result = {
      files: [{ path: 'src/file.ts' }],
      branch: 'review',
      checkoutId: 'q'.repeat(43),
      total: 1,
    }
    await route.fulfill({ json: { result } })
  })
  const openFile = button('Open in Files')
  await openFile.click()
  await openFile.and(page.locator('[aria-busy=true]')).waitFor()
  await draft.focus()
  release.resolve()
  await openFile.and(page.locator('[aria-busy=false]')).waitFor()
  assert.ok(await focused(draft))
  assert.deepEqual(lookups, ['listFiles'])
  await page.unroute('**/api/action')
  // Escape belongs to the focused checkout picker or shell. It must not
  // close an independently docked conversation.
  await checkout.press('Escape')
  assert.ok(await chat.isVisible())
  assert.ok(await dock.isVisible())
  await dock.locator('.xterm-helper-textarea').focus()
  await page.keyboard.type('z')
  await page.keyboard.press('Escape')
  assert.ok(await chat.isVisible())
  await page.keyboard.press('Shift+Escape')
  assert.ok(await focused(button('Close terminal')))
  assert.equal(await draft.inputValue(), 'Keep this draft')
  assert.equal(
    await page.evaluate(() =>
      window.events
        .filter((p) => p.type === 'input')
        .map((p) => p.data)
        .join(''),
    ),
    'z\x1b',
  )
  const size = async () => Number(await divider.getAttribute('aria-valuenow'))
  const before = await size()
  await divider.press('ArrowUp')
  assert.equal(await size(), before + 10)
  const drag = async (dy) => {
    const bounds = await divider.boundingBox()
    const x = bounds.x + bounds.width / 2,
      y = bounds.y + bounds.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y + dy, { steps: 4 })
  }
  await drag(-50)
  assert.equal(await size(), before + 60)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.equal(await size(), before + 10)
  await drag(-40)
  await page.mouse.up()
  assert.deepEqual(await preference(), { dock: true, height: before + 50 })
  await page.setViewportSize({ width: 1120, height: 720 })
  await assertFits()
  await page.setViewportSize({ width: 1440, height: 900 })
  await button('Close terminal').click()
  await dock.waitFor({ state: 'hidden' })
  assert.ok(await chat.isVisible())
  await shortcut()
  await current.waitFor()
  assert.equal(await size(), before + 50)
  assert.equal(await checkout.inputValue(), 'nova')
  await button('Undock terminal').click()
  await modal.waitFor()
  await current.waitFor()
  assert.equal((await preference()).dock, false)
  assert.equal(await dock.count(), 0)
  await button('Dock terminal').click()
  await current.waitFor()
  assert.ok(await chat.isVisible())
  assert.equal(await draft.inputValue(), 'Keep this draft')
  await draft.press('Escape')
  await chat.waitFor({ state: 'hidden' })
  await divider.press('Enter')
  assert.deepEqual(await preference(), { dock: true })
  await checkout.selectOption('pip')
  await current.waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 390, height: 690 })
  await modal.waitFor()
  assert.equal(await checkout.inputValue(), 'pip')
  assert.equal(await button('Dock terminal').count(), 0)
  const connections = () => page.evaluate(() => window.events.filter((p) => p.type === 'connect').length)
  await modal.getByText('Connected', { exact: true }).waitFor({ state: 'attached' })
  const narrowConnections = await connections()
  // Narrow mode should still reject ambiguous and redirected checkouts
  // without opening a different terminal transport on a new snapshot.
  const duplicate = structuredClone(snapshot)
  const project = duplicate.projects[0]
  project.workers.unshift({ ...project.workers[1], name: 'Duplicate', cwd: '/fixture/duplicate' })
  await page.evaluate((state) => window.publish(state), duplicate)
  await modal.getByText(/This agent is unavailable/).waitFor()
  await page.waitForFunction(() => window.active === 0)
  const moved = structuredClone(snapshot)
  moved.projects[0].workers[1].cwd = '/fixture/replacement'
  await page.evaluate((state) => window.publish(state), moved)
  await modal.getByText(/This checkout has changed/).waitFor()
  assert.ok(await checkout.isDisabled())
  const ambiguous = structuredClone(snapshot)
  ambiguous.projects.unshift({ ...ambiguous.projects[0], cwd: '/fixture/duplicate' })
  await page.evaluate((state) => window.publish(state), ambiguous)
  await modal.getByText(/This project is unavailable/).waitFor()
  assert.equal(await connections(), narrowConnections)
  await button('Close terminal').click()
  await page.waitForFunction(() => window.active === 0)
  await page.evaluate((state) => window.publish(state), snapshot)

  // An agent switching worktrees cannot redirect an active dock to the
  // replacement checkout or attach an unrelated process there.
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.locator('.team-map[data-dock="right"]').waitFor()
  for (const invalidate of [
    (workers) => {
      workers[0].cwd = '/fixture/replacement'
    },
    (workers) => {
      workers[0].archived = true
    },
    (workers) => workers.push({ ...workers[0], name: 'Another agent' }),
  ]) {
    await page.evaluate((state) => window.publish(state), snapshot)
    await shortcut()
    await dock.waitFor()
    await checkout.selectOption('nova')
    await current.waitFor()
    const original = await connections()
    const changed = structuredClone(snapshot)
    invalidate(changed.projects[0].workers)
    await page.evaluate((state) => window.publish(state), changed)
    await dock.waitFor({ state: 'hidden' })
    await page.waitForFunction(() => window.active === 0)
    assert.equal(await connections(), original)
  }
  const events = await page.evaluate(() => window.events)
  assert.deepEqual(
    events.filter((p) => p.type === 'start').map((p) => p.worker),
    ['nova'],
  )
  assert.ok(events.filter((p) => p.type === 'connect').every((p) => p.count === 1 && p.project === 'shop'))
  assert.ok(events.every((p) => ['connect', 'start', 'attach', 'resize', 'input'].includes(p.type)))
})
