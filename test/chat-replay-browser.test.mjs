import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

// The browser and coordinator share real action payloads, storage and
// scheduling. Only Codex, the checkout and the HTTP transport are simulated.
async function workspace(t, browser, output, paused = false) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Catalog', '/fixture/catalog', 'main')
  seed.workers.push({ id: 'June', name: 'June', role: 'Engineer', skin: 0, chat: [] })
  seed.paused = paused
  db.save(seed)
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  const calls = []
  client.rpc = async (method) => {
    if (method === 'thread/name/set') return {}
    calls.push(method)
    return method === 'turn/start' ? { turn: { id: id() } } : {}
  }
  const relay = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  relay.bind = async (_, w) => {
    w.codex = 'fixture'
  }
  const [p] = relay.projects
  const [worker] = p.workers
  const act = (type, data) => relay.action({ type, key: id(), project: p.id, worker: worker.id, ...data })
  const finish = (status = 'completed') => relay.finish(p, worker, { id: worker.run.turn, status })
  const context = await browser.newContext({ offline: true, viewport: { width: 1366, height: 768 } })
  t.after(() => context.close())
  const actions = []
  const network = {}
  const errors = []
  t.after(() => assert.deepEqual(errors, []))
  await context.route('**/*', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body:
          '<!doctype html><style>' +
          output('.css') +
          '</style><div id="root"></div><script src="/app.js"></script>',
      })
    if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: output('.js') })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state') return route.fulfill({ json: relay.snapshot() })
    const action = path === '/api/action' && request.postDataJSON()
    if (!['task', 'chat', 'cancel', 'interrupt'].includes(action.type)) {
      errors.push(action || path)
      return route.abort()
    }
    actions.push(action)
    let result
    try {
      result = await relay.action(action)
    } catch (error) {
      return route.fulfill({ status: 400, json: { error: error.message } })
    }
    if (network.lose) {
      network.lose = false
      return route.abort()
    }
    if (network.delay) await network.delay
    return route.fulfill({ json: { result } })
  })
  await context.addInitScript(() => {
    window.EventSource = class {
      constructor() {
        window.publish = (snapshot) => this.onmessage({ data: JSON.stringify(snapshot) })
      }
      close() {}
    }
  })
  async function tab() {
    const page = await context.newPage()
    page.setDefaultTimeout(5000)
    page.on('pageerror', (e) => errors.push(e.message))
    const modal = page.getByRole('dialog')
    const button = (name) => modal.getByRole('button', { name, exact: true })
    const click = (name) => button(name).click()
    const field = modal.getByLabel('Message June')
    const text = (value) =>
      page.waitForFunction(
        (value) => document.querySelector('textarea[aria-label="Message June"]')?.value === value,
        value,
      )
    const publish = async () => {
      await page.waitForFunction(() => !!window.publish)
      await page.evaluate((data) => window.publish(data), relay.snapshot())
    }
    const open = async () => {
      await publish()
      await page.locator('header h1').waitFor()
      await page.keyboard.press('ControlOrMeta+k')
      await page.getByRole('combobox', { name: 'Search workspace' }).fill('June')
      await page.getByRole('option', { name: /June/ }).first().click()
      await field.waitFor()
    }
    await page.goto('https://relay.invalid/')
    await open()
    return { page, modal, button, click, field, text, publish, open }
  }
  return { p, act, finish, tab, actions, calls, network }
}

test('chat retries, shared drafts and queue confirmations', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for chat replay tests')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: ['src/main.tsx'],
    loader: { '.woff2': 'empty' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text

  await t.test('lost responses retry the original action across reload and turn boundaries', async (t) => {
    const { p, tab, network, actions, calls, finish } = await workspace(t, browser, output)
    const a = await tab()
    await a.field.fill('Check migration')
    network.lose = true
    await a.click('Send')
    await a.modal.getByText(/Retry the original assignment/).waitFor()
    await a.page.reload()
    await a.open()
    await a.text('Check migration')
    await a.click('Send')
    await a.text('')
    assert.deepEqual(actions[1], actions[0])
    assert.equal(p.tasks.length, 1)

    // The initial task is now running. A lost steer that reaches the
    // coordinator must not become a new assignment if its turn finishes.
    const direction = 'Check the v2 endpoints'
    await a.field.fill(direction)
    network.lose = true
    await a.click('Send')
    await a.modal.getByText(/Retry the original steering message/).waitFor()
    await finish()
    await a.publish()
    await a.button('Interrupt').waitFor({ state: 'hidden' })
    await a.click('Send')
    await a.text('')
    assert.deepEqual(actions[3], actions[2])
    assert.ok(actions[2].expectedTurnId)
    assert.deepEqual(calls, ['turn/start', 'turn/steer'])
    await a.field.fill(direction)
    await a.click('Send')
    await a.text('')
    assert.notEqual(actions[4].key, actions[3].key)
    assert.deepEqual(calls, ['turn/start', 'turn/steer', 'turn/start'])
  })

  await t.test('two tabs share one request and a late success preserves a new same-text draft', async (t) => {
    const { tab, p, network, actions } = await workspace(t, browser, output, true)
    const a = await tab()
    const b = await tab()
    const goal = 'Review API contract'
    await a.field.fill(goal)
    await b.text(goal)
    const gate = Promise.withResolvers()
    network.delay = gate.promise
    try {
      const first = a.page.waitForRequest('**/api/action')
      await a.click('Send')
      await first
      await b.modal.getByText(/Retry the original assignment/).waitFor()
      const second = b.page.waitForRequest('**/api/action')
      await b.click('Send')
      await second
      await b.field.fill('')
      await b.field.fill(goal)
      await a.text(goal)
    } finally {
      gate.resolve()
    }
    await a.button('1 queued').waitFor()
    await b.button('1 queued').waitFor()
    assert.deepEqual(actions[1], actions[0])
    assert.equal(p.tasks.length, 1)
    assert.equal(await a.field.inputValue(), goal)
    assert.equal(await b.field.inputValue(), goal)
    await b.click('Send')
    await a.text('')
    assert.notEqual(actions[2].key, actions[1].key)
    assert.equal(p.tasks.length, 2)
  })

  await t.test(
    'an interrupted steer requires a deliberate send mode and queue retry keeps its position',
    async (t) => {
      const { tab, act, network, p, actions, finish, calls } = await workspace(t, browser, output)
      await act('task', { title: 'Current assignment' })
      await flush()
      const a = await tab()
      await a.field.fill('Check the export')
      await a.click('Interrupt')
      await a.button('Interrupt').waitFor()
      await finish('interrupted')
      await a.publish()
      await a.modal.getByText(/Choose how to send this draft/).waitFor()
      assert.ok(await a.button('Send').isDisabled())
      assert.equal(p.tasks[0].status, 'interrupted')
      await a.click('Queue next')
      network.lose = true
      await a.click('Send')
      await a.modal.getByText(/Retry the original queued task/).waitFor()
      await a.publish()
      await a.click('Send')
      await a.text('')
      assert.equal(actions[1].next, true)
      assert.deepEqual(actions[1], actions[2])
      assert.deepEqual(calls, ['turn/start', 'turn/interrupt', 'turn/start'])
      assert.equal(p.tasks.length, 2)
    },
  )

  await t.test('a queue cancellation cannot apply after a concurrent edit', async (t) => {
    const { tab, act, p, actions } = await workspace(t, browser, output, true)
    const task = await act('task', { title: 'Old goal' })
    const a = await tab()
    await a.click('Tasks')
    await a.click('Cancel')
    await act('editTask', { id: task, title: 'New goal' })
    // A stale browser races the snapshot. The server must reject this version.
    await a.click('Confirm cancellation')
    await a.page.getByText(/This assignment changed/).waitFor()
    assert.ok(actions[0].expectedAssignmentVersion)
    assert.equal(p.tasks[0].status, 'queued')
    await a.publish()
    await a.modal.getByText('New goal', { exact: true }).waitFor()
    assert.equal(await a.button('Confirm cancellation').count(), 0)
    await a.click('Cancel')
    await a.click('Confirm cancellation')
    await a.modal.locator('.rd-queued-row').waitFor({ state: 'detached' })
    assert.equal(p.tasks[0].status, 'cancelled')
  })
})
