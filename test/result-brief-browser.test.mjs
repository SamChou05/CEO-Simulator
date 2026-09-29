import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { briefReceipt, updateBrief } from '../server/project-brief.mjs'
import { makeProject, Store } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

function destination(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Docs', '/fixture', 'main')
  p.workers = ['author', 'editor'].map((id, skin) => ({
    id,
    name: 'Sky',
    skin,
    role: 'Editor',
    chat: [],
    codex: id,
  }))
  p.brief.goals = 'Original destination plan'
  p.notes = [
    { id: 'rule', decision: true, text: 'Use UTC', revision: 1, at: 1 },
    { id: 'finding', text: 'PRIVATE_FINDING', at: 2 },
  ]
  const source = {
    project: 'other',
    task: 'guide',
    worker: 'author',
    attempt: 'origin',
    version: 'a'.repeat(32),
    digest: 'b'.repeat(64),
    start: 0,
    end: 6,
  }
  const target = { worker: 'editor', intent: 'share' }
  p.tasks = [
    {
      id: 'guide',
      worker: target.worker,
      title: 'Publish guide',
      at: 3,
      status: 'waiting',
      deps: [],
      expected: 'Check dates',
      context: '',
      evidence: { kind: 'result', text: 'Report', edited: false },
      handoff: { source, to: target.worker, intent: target.intent, hash: 'c'.repeat(64), at: 3 },
      resultFilter: { ...target, skipDeferred: true },
      resultBrief: { ...target, atReview: briefReceipt(p) },
    },
  ]
  p.messages = [
    {
      id: 'late',
      defer: true,
      kind: 'message',
      from: 'author',
      to: 'editor',
      text: 'PRIVATE_LATE',
      at: 4,
      state: 'sent',
    },
  ]
  updateBrief(p, { ...p.brief, expectedRevision: 1, goals: 'Updated destination plan' }, 5)
  db.save(p)
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    rpc: t.mock.fn(async () => ({ turn: { id: 'native' } })),
  })
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  return { c, client }
}

test('Inbox opens the guarded result, requires fresh guidance and records the first dispatch alongside the message limit', async (t) => {
  const { c, client } = destination(t)
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for destination guidance checks')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle()
  const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 800 } })
  page.setDefaultTimeout(4500)
  const errors = [],
    actions = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (path === '/api/state') return route.fulfill({ json: c.snapshot() })
    if (path !== '/api/action') return route.fulfill({ status: 204 })
    const action = route.request().postDataJSON()
    actions.push(action)
    try {
      return route.fulfill({ json: { result: await c.action(action) } })
    } catch (error) {
      errors.push(error.message)
      return route.fulfill({ status: 400, json: { error: error.message } })
    }
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate(() => {
    window.EventSource = class {
      constructor() {
        window.publish = (s) => this.onmessage({ data: JSON.stringify(s) })
      }
      close() {}
    }
  })
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const show = () => page.evaluate((s) => window.publish(s), c.snapshot())
  await page.waitForFunction(() => !!window.publish)
  await show()
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^Inbox/ })
    .press('Enter')
  await page.locator('.decision-row').filter({ hasText: 'Publish guide' }).press('Enter')
  const panel = page.getByRole('dialog')
  await panel.getByText('Publish guide', { exact: true }).first().waitFor()
  await page.setViewportSize({ width: 320, height: 568 })
  const review = panel.getByText('Review shared guidance', { exact: true })
  const confirm = panel.getByRole('button', { name: 'Confirm current guidance' })
  await panel.getByText('Handoff message limit', { exact: true }).waitFor()
  await review.press('Enter')
  await panel.getByText('Updated destination plan', { exact: true }).waitFor()
  await confirm.focus()
  await page.keyboard.down('Space')
  const [p] = c.projects
  // Another tab revises only the decision while Space is held on the old confirmation.
  const [prior] = p.notes
  p.notes[0] = {
    ...prior,
    text: 'Use ISO dates',
    revision: 2,
    updatedAt: 6,
    history: [{ text: prior.text, revision: 1, at: 1 }],
  }
  await show()
  await confirm.waitFor({ state: 'hidden' })
  await page.keyboard.up('Space')
  await review.press('Enter')
  const current = panel.getByRole('region', { name: 'Current shared guidance' })
  await current.getByText('Use ISO dates', { exact: true }).waitFor()
  await current.getByText('Compare with previous guidance').press('Enter')
  assert.match(await current.innerText(), /Original destination plan.*Use UTC/s)
  assert.doesNotMatch(await current.textContent(), /PRIVATE_|Report/)
  assert.ok(await current.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  assert.deepEqual(actions, [])
  assert.equal(client.rpc.mock.callCount(), 0)
  // The server changes again, but the event stream has not caught up.
  // A rejected confirmation should fetch the newer state without retrying.
  updateBrief(p, { ...p.brief, expectedRevision: 2, goals: 'Plan from the other tab' }, 7)
  const rejected = page.waitForResponse('**/api/action')
  await confirm.press('Enter')
  assert.equal((await rejected).status(), 400)
  await confirm.waitFor({ state: 'hidden' })
  await review.press('Enter')
  await current.getByText('Plan from the other tab', { exact: true }).waitFor()
  assert.equal(actions.length, 1)
  assert.equal(actions.shift().brief.revision, 2)
  assert.equal(client.rpc.mock.callCount(), 0)
  assert.equal(errors.length, 1)
  assert.match(errors.shift(), /Shared context changed/)
  const view = c.snapshot().projects[0]
  const sent = page.waitForResponse('**/api/action')
  await confirm.press('Enter')
  assert.equal((await sent).status(), 200, errors.join('\n'))
  const { key, ...payload } = actions[0]
  assert.ok(key)
  assert.deepEqual(payload, {
    type: 'confirmMoveBrief',
    project: p.id,
    task: 'guide',
    worker: 'editor',
    expectedOwner: view.workers[1].missionVersion,
    expectedAssignmentVersion: view.tasks[0].assignmentVersion,
    brief: { revision: 3, decisions: [{ id: 'rule', revision: 2 }] },
  })
  await new Promise((resolve) => setImmediate(resolve))
  const [task] = p.tasks
  assert.equal(task.attempts?.length, 1)
  const [attempt] = task.attempts
  assert.equal(attempt.turn, 'native')
  assert.deepEqual(attempt.resultBrief.atReview, { revision: 1, decisions: [{ id: 'rule', revision: 1 }] })
  assert.deepEqual(attempt.resultBrief.confirmedBrief, payload.brief)
  const turns = client.rpc.mock.calls.filter((call) => call.arguments[0].startsWith('turn/'))
  assert.deepEqual(
    turns.map((call) => call.arguments[0]),
    ['turn/start'],
  )
  assert.equal(turns[0].arguments[1].threadId, 'editor')
  assert.doesNotMatch(
    JSON.stringify(turns[0].arguments[1]),
    /Original destination plan|PRIVATE_|Use UTC|resultBrief/,
  )
  assert.equal(task.resultBrief, undefined)
  assert.equal(task.resultFilter, undefined)
  assert.equal(attempt.skippedDeferred, 1)
  // History must describe dispatch even when the live destination has moved on.
  updateBrief(p, { ...p.brief, expectedRevision: 3, goals: 'Later live goals' }, Date.now())
  await show()
  await panel.locator('summary').filter({ hasText: 'Run history (1)' }).press('Enter')
  const receipt = panel.locator('[data-attempt="' + attempt.id + '"]')
  await receipt.waitFor()
  assert.match(await receipt.innerText(), /Destination messages.*1 left for later/)
  const audit = receipt.locator('summary').filter({ hasText: 'Destination guidance' })
  assert.match(await audit.innerText(), /Updated guidance confirmed.*Brief v3/)
  await audit.press('Enter')
  assert.match(
    await audit.locator('..').innerText(),
    /At handoff · Brief v1.*Original destination plan.*Use UTC.*At dispatch · Brief v3/s,
  )
  assert.doesNotMatch(await receipt.textContent(), /PRIVATE_|Later live goals/)
  assert.equal(await confirm.count(), 0)
  assert.equal(actions.length, 1)
  assert.deepEqual(errors, [])
})
