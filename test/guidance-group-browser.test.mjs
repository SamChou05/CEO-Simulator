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
  const report = 'PRIVATE_REPORT'
  const source = {
    project: 'other',
    task: 'guide',
    worker: 'author',
    attempt: 'origin',
    version: 'a'.repeat(32),
    digest: 'b'.repeat(64),
    start: 0,
    end: report.length,
  }
  p.paused = true
  p.notes.push({ id: 'format', decision: true, text: 'Use ISO', revision: 1, at: 3 })
  const previous = briefReceipt(p)
  updateBrief(p, { ...p.brief, expectedRevision: 1, goals: 'Intermediate plan' }, 4)
  const moved = (id, title, atMove = previous) => ({
    id,
    title,
    worker: 'author',
    at: 3,
    status: 'queued',
    deps: [],
    attempts: [
      {
        id: 'source-' + id,
        worker: 'editor',
        turn: 'turn-' + id,
        cwd: p.cwd,
        status: 'failed',
        startedAt: 1,
        endedAt: 2,
      },
    ],
    moveNote: {
      attempt: 'source-' + id,
      worker: 'author',
      atMove,
      holdForBrief: true,
      previewMatched: true,
      remaining: 'PRIVATE_HANDOFF',
    },
  })
  const target = { worker: 'editor', intent: 'share' }
  const match = moved('index', 'Check index', { revision: 1, decisions: [] })
  match.moveNote.confirmedBrief = previous
  match.requireCheck = true
  const changed = moved('changed', 'Different last review')
  changed.moveNote.confirmedBrief = { revision: 1, decisions: [previous.decisions[0]] }
  p.tasks = [
    {
      id: 'guide',
      worker: target.worker,
      title: 'Publish guide',
      at: 4,
      status: 'waiting',
      deps: [],
      evidence: { kind: 'result', text: report, edited: false },
      handoff: { source, to: target.worker, intent: target.intent, hash: 'c'.repeat(64), at: 3 },
      resultBrief: { ...target, atReview: previous },
    },
    match,
    moved('extra', 'Keep pending'),
    moved('order', 'Different order', { ...previous, decisions: [...previous.decisions].reverse() }),
    changed,
    { ...moved('pinned', 'Pinned decision'), decisionRefs: [previous.decisions[0]] },
    moved('revision', 'Different revision', briefReceipt(p)),
  ]
  updateBrief(p, { ...p.brief, expectedRevision: 2, goals: 'Updated destination plan' }, 5)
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

test('group review opts in exact matching holds, invalidates stale selection and leaves the rest paused', async (t) => {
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

  const [p] = c.projects
  const together = panel.getByText(/^Review together/)
  const grouped = panel.getByRole('button', { name: 'Confirm guidance for 2 tasks', exact: true })
  const additional = panel.getByRole('group', { name: 'Additional tasks' })
  const option = (name) => additional.getByRole('checkbox', { name })
  const index = option(/Check index/)
  const extra = option(/Keep pending/)
  await review.press('Enter')
  await confirm.waitFor()
  await together.press('Enter')
  await additional.waitFor()
  assert.equal(await additional.getByRole('checkbox').count(), 2)
  assert.equal(await option(/Check index.*index.*Sky \(author\).*Default.*main.*fixture/).count(), 1)
  assert.equal(await index.isChecked(), false)
  assert.equal(await extra.isChecked(), false)
  assert.equal(
    await option(/Different order|Different last review|Pinned decision|Different revision/).count(),
    0,
  )
  // A long queue must still distinguish matching names, and the task
  // being inspected already uses one of the 25 confirmation slots.
  const initial = p.tasks.length
  for (let i = 0; i < 23; i++) {
    const copy = structuredClone(p.tasks[2])
    copy.id = 'repeated-id-' + String(i).padStart(8, '0')
    copy.title = 'Another draft'
    copy.moveNote.attempt = copy.attempts[0].id = 'source-' + copy.id
    p.tasks.push(copy)
  }
  await show()
  const first = option(/Another draft.*00000000/)
  const last = option(/Another draft.*00000022/)
  await last.waitFor()
  assert.equal(await option(/Another draft/).count(), 23)
  for (const box of (await additional.getByRole('checkbox').all()).slice(0, 24)) await box.press('Space')
  await panel.getByRole('button', { name: 'Confirm guidance for 25 tasks' }).waitFor()
  assert.ok(await last.isDisabled())
  await first.press('Space')
  assert.ok(await last.isEnabled())
  for (const box of await additional.getByRole('checkbox').all()) {
    if (await box.isChecked()) await box.press('Space')
  }
  await confirm.waitFor()
  p.tasks.length = initial
  await show()
  await last.waitFor({ state: 'hidden' })
  const guidance = panel.locator('.rd-move-brief')
  assert.match(await guidance.innerText(), /Sky \(author\)/)
  assert.match(await guidance.innerText(), /Sky \(editor\)/)
  assert.doesNotMatch(await guidance.textContent(), /PRIVATE_/)
  await index.press('Space')
  await grouped.waitFor()
  assert.ok(await confirm.isHidden())
  await index.press('Space')
  await confirm.waitFor()
  assert.ok(await grouped.isHidden())
  await index.press('Space')
  await together.press('Enter')
  assert.ok(await grouped.isDisabled())
  assert.ok(await confirm.isHidden())
  await together.press('Enter')
  assert.ok(await index.isChecked())
  assert.ok(await grouped.isEnabled())
  await grouped.focus()
  await page.keyboard.down('Space')
  // Another tab edits only the selected companion while the old button has focus.
  p.tasks[1].title = 'Check index and glossary'
  await show()
  await grouped.waitFor({ state: 'hidden' })
  await page.keyboard.up('Space')
  const clear = panel.getByRole('button', { name: 'Clear selection' })
  await clear.waitFor()
  assert.ok(await confirm.isHidden())
  assert.deepEqual(actions, [])
  await clear.press('Enter')
  await confirm.waitFor()
  await additional.waitFor()
  assert.equal(await index.isChecked(), false)
  assert.equal(await extra.isChecked(), false)
  await option(/Check index and glossary/).press('Space')
  await grouped.waitFor()
  assert.ok(
    await panel.evaluate((el) =>
      [el, ...el.querySelectorAll('details[open]')].every((n) => n.scrollWidth <= n.clientWidth + 1),
    ),
  )
  assert.deepEqual(actions, [])
  const excluded = structuredClone(p.tasks.slice(3).map((task) => task.moveNote))
  const view = c.snapshot().projects[0]
  const sent = page.waitForResponse('**/api/action')
  await grouped.press('Enter')
  const response = await sent
  assert.equal(response.status(), 200, errors.join('\n'))
  assert.equal(actions.length, 1)
  const { key, ...payload } = actions[0]
  assert.ok(key)
  const brief = briefReceipt(p)
  assert.deepEqual(payload, {
    type: 'confirmMoveBriefs',
    project: p.id,
    brief,
    items: view.tasks.slice(0, 2).map((task) => ({
      task: task.id,
      worker: task.worker,
      expectedAssignmentVersion: task.assignmentVersion,
      expectedOwner: view.workers.find((w) => w.id === task.worker).missionVersion,
    })),
  })
  assert.deepEqual((await response.json()).result, ['guide', 'index'])
  assert.deepEqual(p.tasks[0].resultBrief.confirmedBrief, brief)
  assert.deepEqual(p.tasks[1].moveNote.confirmedBrief, brief)
  assert.equal(p.tasks[1].requireCheck, true)
  assert.equal(p.tasks[2].moveNote.confirmedBrief, undefined)
  // Only the unchecked hold remains compatible with the prior receipt.
  await show()
  await review.waitFor({ state: 'hidden' })
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  await page.locator('.decision-row').filter({ hasText: 'Keep pending' }).press('Enter')
  await review.press('Enter')
  await confirm.waitFor()
  assert.equal(await together.count(), 0)
  const single = page.waitForResponse('**/api/action')
  await confirm.press('Enter')
  assert.equal((await single).status(), 200, errors.join('\n'))
  assert.equal(actions.length, 2)
  assert.equal(actions[1].type, 'confirmMoveBrief')
  assert.equal(actions[1].task, 'extra')
  assert.deepEqual(p.tasks[2].moveNote.confirmedBrief, brief)
  assert.deepEqual(
    p.tasks.slice(3).map((task) => task.moveNote),
    excluded,
  )
  assert.equal(p.paused, true)
  assert.equal(client.rpc.mock.callCount(), 0)
  assert.deepEqual(errors, [])
})
