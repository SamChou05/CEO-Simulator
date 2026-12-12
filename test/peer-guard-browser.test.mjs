import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { claimPeerSteer, peerGuardIssues } from '../server/peer-guard.mjs'
import { makeProject, Store } from '../server/store.mjs'

function fixture(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  store.save(makeProject('Orchard', '/fixture', 'main'))
  const relay = new Coordinator(store, new EventEmitter())
  const [p] = relay.projects
  // Pause new dispatch so an allowed message stays queued. No provider is connected.
  p.paused = true
  p.workers = ['Pip', 'Nova', 'Fern'].map((name, skin) => ({
    id: name,
    name,
    skin,
    role: 'Developer',
    chat: [],
  }))
  const at = Date.now()
  const task = (id, worker, title, status) => ({ id, worker, title, status, deps: [], at })
  const waiting = task('schema', 'Pip', 'Choose schema', 'waiting')
  waiting.peer = true
  const active = task('metrics', 'Nova', 'Render dashboard', 'working')
  p.workers[1].run = { key: 'busy', turn: 'active-turn', task: active.id }
  p.tasks.push(waiting, active, task('export', 'Fern', 'Prepare export', 'blocked'))
  const input = {
    id: 'manual',
    at,
    kind: 'input',
    worker: 'Fern',
    task: 'export',
    title: 'Choose an export format',
    questions: [{ id: 'format', header: 'Export format', question: 'Which format?' }],
  }
  p.issues.push(input)
  function post(id, text, extra) {
    const m = { id, text, at, from: 'Pip', to: 'Nova', state: 'sent', kind: 'message', ...extra }
    p.messages.unshift(m)
    return m
  }
  for (let i = 0; i < 6; i++) {
    const prior = post('prior-' + i, 'Prior update')
    assert.equal(claimPeerSteer(p, prior, at), null)
    prior.state = 'received'
  }
  const direct = post('manual-message', 'User instruction', { createdByUser: true })
  const hold = (id, text, extra) => {
    const message = post(id, text, extra)
    assert.ok(claimPeerSteer(p, message))
    return message
  }
  return { relay, p, waiting, active, input, direct, hold }
}

// Bundle in memory to exercise the production routing and action serialization
// without loading dist, starting a dev server, or opening any network connection.
async function mount(t, relay) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for the peer review test')
    return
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
  const page = await browser.newPage({ offline: true, viewport: { width: 1366, height: 830 } })
  page.setDefaultTimeout(5000)
  const actions = [],
    errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state') return route.fulfill({ json: relay.snapshot() })
    if (path !== '/api/action') {
      errors.push(request.url())
      return route.abort()
    }
    const action = request.postDataJSON()
    actions.push(action)
    try {
      if (!['resolve', 'task'].includes(action.type)) throw new Error('Unexpected action: ' + action.type)
      return route.fulfill({ json: { result: (await relay.action(action)) ?? null } })
    } catch (error) {
      return route.fulfill({ status: 400, json: { error: error.message } })
    }
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate(() => {
    window.EventSource = class {
      constructor() {
        window.publish = (snapshot) => this.onmessage({ data: JSON.stringify(snapshot) })
      }
      close() {}
    }
  })
  const text = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  await page.addStyleTag({ content: text('.css') })
  await page.addScriptTag({ content: text('.js') })
  await page.waitForFunction(() => !!window.publish)
  const publish = () => page.evaluate((snapshot) => window.publish(snapshot), relay.snapshot())
  await publish()
  return { page, actions, errors, publish }
}

test('Inbox reviews the exact held messages and keeps unrelated work available', async (t) => {
  const { relay, p, waiting, active, input, direct, hold } = fixture(t)
  const ui = await mount(t, relay)
  if (!ui) return
  const { page, actions, errors, publish } = ui
  const modal = page.getByRole('dialog')
  const click = (name) => modal.getByRole('button', { name, exact: true }).click()
  const inbox = page.locator('nav').getByRole('button', { name: /^Inbox/ })
  const exchange = page.locator('.decision-row').filter({ hasText: /Review the exchange/ })
  await inbox.click()
  await page.getByText(input.title, { exact: true }).click()
  const field = modal.getByLabel('Export format')
  await field.fill('CSV')
  const question = hold('ask', 'Which schema?', { kind: 'question', task: waiting.id })
  const reverse = hold('reverse', 'Use the latest spec', { from: 'Nova', to: 'Pip' })
  await publish()
  await exchange.waitFor()
  assert.equal(await field.inputValue(), 'CSV')
  await click('Close')
  await exchange.click()
  for (const message of [question, reverse]) {
    await click('Review message from ' + message.from)
    await modal.getByText(message.text, { exact: true }).waitFor()
    await click('Back')
  }
  await modal.getByText(/Stopping this exchange interrupts/).waitFor()
  await modal.getByRole('button', { name: waiting.title }).click()
  await modal.getByText('Waiting for Nova', { exact: true }).waitFor()
  await click('Back')
  await click('Nova')
  const composer = modal.getByLabel('Message Nova')
  await composer.fill('Keep the dashboard running.')
  await click('Tasks')
  await modal.getByRole('button', { name: active.title }).click()
  await modal.getByText('working', { exact: true }).waitFor()
  await click('Close')
  await exchange.click()
  await modal.getByText(/2 messages are held/).waitFor()
  assert.deepEqual(actions, [])

  // Another message reached the server before the browser received the next snapshot.
  const late = hold('late', 'New detail')
  await click('Stop exchange')
  await page.getByText(/This exchange changed/).waitFor()
  assert.deepEqual(actions[0].deliveries, [question.id, reverse.id])
  assert.ok([question, reverse, late].every((m) => !m.dismissed))
  await publish()
  await modal.getByText(/3 messages are held/).waitFor()
  await click('Stop exchange')
  await modal.waitFor({ state: 'hidden' })
  assert.deepEqual(actions[1].deliveries, [question.id, reverse.id, late.id])
  assert.ok([question, reverse, late].every((m) => m.dismissed))
  assert.equal(waiting.status, 'interrupted')
  assert.equal(direct.dismissed, undefined)
  assert.equal(input.closed, undefined)

  const next = hold('next', 'Review again')
  await publish()
  await exchange.click()
  await modal.getByText(/1 message is held/).waitFor()
  assert.equal(actions.length, 2)
  await click('Allow 6 more')
  await modal.waitFor({ state: 'hidden' })
  assert.deepEqual(
    actions.map((a) => a.answer),
    ['Stop exchange', 'Stop exchange', 'Allow 6 more'],
  )
  assert.deepEqual(actions[2].deliveries, [next.id])
  assert.equal(next.dismissed, undefined)
  assert.deepEqual(peerGuardIssues(p), [])
  await page.getByRole('button', { name: 'Tasks', exact: true }).click()
  await page.locator('.task-item').filter({ hasText: active.title }).click()
  await modal.getByText(active.title, { exact: true }).waitFor()
  await click('Nova')
  assert.equal(await composer.inputValue(), 'Keep the dashboard running.')
  await click('Close')
  await page.getByRole('button', { name: 'Messages', exact: true }).click()
  await page.getByText(direct.text, { exact: true }).click()
  await modal.getByText('You sent this on behalf of Pip.').waitFor()
  assert.equal(active.status, 'working')
  assert.equal(p.workers[1].run.turn, 'active-turn')
  assert.deepEqual(errors, [])
})

test('task and exchange alerts leave the worker available unless it also needs a response', async (t) => {
  const { relay, p, active, hold } = fixture(t)
  const held = hold('seventh', 'Hold this exchange')
  const ui = await mount(t, relay)
  if (!ui) return
  const { page, publish, actions, errors } = ui
  const modal = page.getByRole('dialog')
  const row = page.locator('.thread-item').filter({ hasText: 'Nova' })
  const status = (text) => row.getByText(text, { exact: true }).waitFor()
  const compose = modal.getByLabel('Message Nova')
  const send = modal.getByRole('button', { name: 'Send', exact: true })
  await page.getByRole('button', { name: 'List', exact: true }).click()
  await status('Working')
  delete p.workers[1].run
  active.status = 'completed'
  await publish()
  await status('Idle')
  await row.getByTitle('Message Nova').click()
  await modal.getByText(/Review the exchange/).waitFor()
  const goal = 'Check unrelated links'
  await compose.fill(goal)
  assert.ok(await send.isEnabled())
  await send.click()
  await modal.getByText('1 queued', { exact: true }).waitFor()
  assert.equal(p.tasks.at(-1).title, goal)
  assert.deepEqual(peerGuardIssues(p)[0].deliveries, [held.id])

  // A task-only check should not mute the worker either. Keep the draft in
  // place as an independent permission request appears and is resolved.
  held.dismissed = true
  const task = p.tasks.at(-1)
  task.status = 'waiting'
  const check = {
    id: 'check',
    worker: 'Nova',
    kind: 'check',
    task: task.id,
    title: 'Review check',
    at: Date.now(),
  }
  p.issues.push(check)
  await publish()
  await status('Waiting')
  await modal.getByText(check.title, { exact: true }).waitFor()
  await compose.fill('An independent request')
  assert.ok(await send.isEnabled())
  const permission = {
    id: 'permission',
    worker: 'Nova',
    kind: 'permission',
    title: 'Allow export?',
    at: Date.now(),
  }
  p.issues.push(permission)
  await publish()
  await status('Needs you')
  assert.ok(await send.isDisabled())
  permission.closed = 'Decline'
  await publish()
  await status('Waiting')
  assert.ok(await send.isEnabled())
  check.kind = 'decision change'
  check.title = 'Review changed decision'
  await publish()
  await modal.getByText(check.title, { exact: true }).waitFor()
  await status('Waiting')
  assert.ok(await send.isEnabled())
  assert.equal(await compose.inputValue(), 'An independent request')
  assert.deepEqual(
    actions.map((action) => action.type),
    ['task'],
  )
  assert.deepEqual(errors, [])
})
