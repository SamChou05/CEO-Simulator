import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { questionSource } from '../server/message-source.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const open = async (page, query) => {
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('combobox', { name: 'Search workspace' }).fill(query)
  await page.getByRole('option').filter({ hasText: query }).first().click()
}
const dialog = (page) => page.getByRole('dialog')
const button = (page, name) => dialog(page).getByRole('button', { name, exact: true })
const click = (page, name) => button(page, name).click()

async function workspace(browser, c, errors) {
  // Use the real panels and action serialization. Supply both tabs with the
  // same Coordinator snapshots instead of starting a server or provider.
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: ['src/main.tsx'],
    loader: { '.woff2': 'empty' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const context = await browser.newContext({ offline: true })
  const [details, inbox] = await Promise.all([context.newPage(), context.newPage()])
  await inbox.setViewportSize({ width: 375, height: 812 })
  const publish = () =>
    Promise.all([details, inbox].map((tab) => tab.evaluate((s) => window.publish(s), c.snapshot())))
  await context.route('**/*', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state') return route.fulfill({ json: c.snapshot() })
    if (path !== '/api/action') {
      errors.push(path)
      return route.abort()
    }
    const action = request.postDataJSON()
    let response
    try {
      response = { json: { result: await c.action(action) } }
    } catch (error) {
      if (action.type !== 'cancel' || !error.message.includes('confirm the stop')) errors.push(error.message)
      response = { status: 400, json: { error: error.message } }
    }
    await publish()
    return route.fulfill(response)
  })
  for (const page of [details, inbox]) {
    page.on('pageerror', (err) => errors.push(err.message))
    page.setDefaultTimeout(5000)
    await page.goto('https://relay.invalid/')
    await page.evaluate((snapshot) => {
      window.EventSource = class {
        set onmessage(handler) {
          window.publish = (s) => handler({ data: JSON.stringify(s) })
          window.publish(snapshot)
        }
        close() {}
      }
    }, c.snapshot())
    await page.addStyleTag({ content: outputFiles.find((f) => f.path.endsWith('.css')).text })
    await page.addScriptTag({ content: outputFiles.find((f) => f.path.endsWith('.js')).text })
    await page.locator('header h1').waitFor()
  }
  return { details, inbox, publish }
}

test('stop recovery across tabs verifies task and recipient turns before releasing queued work', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for this browser test')
  }
  t.after(() => browser.close())
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Garden', '/fixture', 'main')
  p.workers = ['Ada', 'Ben'].map((name, skin) => ({
    name,
    id: name,
    codex: name,
    skin,
    role: 'Engineer',
    chat: [],
  }))
  db.save(p)
  const starts = [],
    errors = [],
    turns = new Map(),
    binding = Promise.withResolvers()
  let status
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.rpc = async (method, { threadId }) => {
    if (method === 'turn/start') {
      starts.push(threadId)
      turns.set(threadId, id())
      return { turn: { id: turns.get(threadId) } }
    }
    if (method === 'turn/interrupt') throw Object.assign(new Error('Timeout'), { code: 'CODEX_RPC_TIMEOUT' })
    if (method === 'thread/read') {
      if (!status) throw new Error('History unavailable')
      return {
        thread: { id: threadId, cwd: p.cwd, status: { type: status === 'inProgress' ? 'active' : 'idle' } },
      }
    }
    if (method === 'thread/turns/list') return { data: [{ id: turns.get(threadId), status }] }
    if (method === 'thread/items/list') return { data: [] }
    return {}
  }
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async (_, w) => (w.id === 'Ben' ? binding.promise : undefined)
  const view = () => c.snapshot().projects[0]
  const act = async (type, data) => {
    const result = await c.action({ type, project: p.id, key: id(), ...data })
    await flush()
    return result
  }
  const title = 'Rebuild index'
  await act('task', { worker: 'Ada', title })
  const text = 'Which cache format?'
  await act('message', {
    from: 'Ada',
    to: 'Ben',
    kind: 'question',
    text,
    expectedSource: questionSource(view(), 'Ada'),
  })
  assert.ok(view().workers[1].run.reservingQuestion)

  const { details, inbox, publish } = await workspace(browser, c, errors)

  async function observeActivity() {
    status = 'inProgress'
    await click(details, 'Check turn')
    await dialog(details).getByText('Still running', { exact: true }).waitFor()
    await dialog(inbox)
      .getByText(/previously reported this thread as active/)
      .waitFor()
    for (const name of ['Resume', 'Dismiss']) assert.ok(await button(inbox, name).isDisabled())
  }

  // Stop Ada while Ben's question is reserved but has not been sent to Codex.
  await open(details, title)
  await open(inbox, text)
  await click(details, 'Cancel task')
  await click(details, 'Confirm cancellation')
  await dialog(inbox)
    .getByText(/Delivery is on hold/)
    .waitFor()
  await dialog(inbox)
    .getByRole('button', { name: /Review stop/ })
    .click()
  await dialog(inbox).getByText('Questions on hold (1)').waitFor()
  await click(inbox, 'Detach for review')
  await click(inbox, 'Confirm detach')
  await button(details, 'Check turn').waitFor()
  binding.resolve()
  const queued = await act('task', { worker: 'Ada', title: 'Refresh changelog' })
  await publish()
  await click(inbox, 'Open recovery')
  await button(inbox, 'Resume').waitFor()
  await observeActivity()
  for (const name of ['Resume', 'Reassign']) assert.ok(await button(details, name).isDisabled())
  // Losing history cannot make Dismiss a way around the other tab's live observation.
  status = undefined
  await click(inbox, 'Check turn')
  await dialog(inbox).getByText('Outcome unknown').waitFor()
  assert.ok(await button(inbox, 'Dismiss').isDisabled())
  assert.deepEqual(starts, ['Ada'])
  assert.equal(view().tasks.find((t) => t.id === queued).status, 'queued')
  assert.equal(view().messages[0].state, 'sent')
  status = 'interrupted'
  await click(inbox, 'Check again')
  await dialog(inbox).getByText('Turn interrupted', { exact: true }).waitFor()
  assert.ok(await button(details, 'Resume').isDisabled())
  await click(inbox, 'Dismiss')
  await button(inbox, 'Dismiss').waitFor({ state: 'hidden' })
  assert.equal(view().workers[0].run.task, queued)
  assert.ok(view().messages[0].dismissed)
  assert.deepEqual(starts, ['Ada', 'Ada'])
  // A dedicated message has its own recipient attempt and recovery.
  status = undefined
  const note = 'Verify token expiration'
  const message = await act('message', { to: 'Ben', kind: 'message', text: note })
  const turn = view().workers[1].run.turn
  await assert.rejects(act('interrupt', { worker: 'Ben', expectedTurnId: turn }), /confirm the stop/)
  const stop = view().issues.find((i) => i.message === message && i.kind === 'stop')
  await act('resolve', { id: stop.id, answer: 'Detach for review', expectedTurnId: turn })
  await publish()
  await open(details, note)
  await open(inbox, note)
  await dialog(inbox)
    .getByRole('button', { name: /Review delivery/ })
    .click()
  await observeActivity()
  status = 'interrupted'
  await click(inbox, 'Check turn')
  await dialog(inbox).getByText('Turn interrupted', { exact: true }).waitFor()
  await click(inbox, 'Resume')
  await button(inbox, 'Resume').waitFor({ state: 'hidden' })
  assert.equal(view().workers[1].run.delivery, message)
  assert.deepEqual(starts, ['Ada', 'Ada', 'Ben', 'Ben'])
  assert.deepEqual(errors, [])
})
