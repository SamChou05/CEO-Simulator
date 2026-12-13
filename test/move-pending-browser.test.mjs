import assert from 'node:assert/strict'
import test from 'node:test'
import { reviewedMoveNote } from '../server/move-note.mjs'
import { detailsPage } from './helpers/details-page.mjs'

async function review(t, status = 'interrupted') {
  const browser = await detailsPage(t)
  if (!browser) return
  const { page, errors } = browser
  t.after(() => assert.deepEqual(errors, []))
  await page.setViewportSize({ width: 320, height: 600 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const task = {
    id: 'guide',
    title: 'Publish guide',
    worker: 'Ada',
    at: 1,
    status,
    assignmentVersion: 'v1',
    deps: ['api', 'ui', 'qa'],
    codeDeps: ['ui'],
    attempts: [{ id: 'source', worker: 'Ada', status, startedAt: 1, endedAt: 2 }],
  }
  const [api, ui, qa] = task.deps.map((id, index) => ({
    id,
    title: 'Same title',
    worker: 'Cam',
    at: index + 3,
    deps: [],
    status: id === 'ui' ? 'waiting' : 'completed',
    result: id === 'ui' ? 'Unaccepted text' : 'Accepted ' + id,
  }))
  const p = {
    id: 'p',
    name: 'Guide',
    branch: 'main',
    cwd: '/fixture',
    workers: ['Ada', 'Ben', 'Cam'].map((name, skin) => ({
      id: name,
      name,
      skin,
      role: 'Writer',
      chat: [],
      missionVersion: name + '-profile',
    })),
    tasks: [task, qa, ui, api],
    notes: [],
    messages: [],
    issues: [],
    events: [],
  }
  const show = () =>
    page.evaluate(
      (args) => window.show(args),
      [p, { kind: 'task', id: task.id }, { online: true, signedIn: true, projects: [p] }],
    )
  const button = (name) => page.getByRole('button', { name, exact: true })
  const summary = page.locator('summary').filter({ hasText: 'Preview prerequisite results' })
  const reports = page.getByRole('region', { name: 'Prerequisite results' })
  const box = (name) => reports.getByRole('checkbox', { name, exact: true })
  const future = box('Include future R2 excerpt · ui')
  const send = button('Reassign task')
  async function submit() {
    assert.deepEqual(await page.evaluate(() => window.events), [])
    await send.press('Enter')
    const calls = await page.evaluate(() => window.events)
    assert.deepEqual(
      calls.map((c) => c.type),
      ['reassign'],
    )
    return calls[0].data
  }
  await show()
  await button('Reassign').press('Enter')
  await page.getByLabel('Reassign to').selectOption('Ben')
  await summary.press('Enter')
  await reports.waitFor()
  return { p, task, ui, show, button, summary, reports, box, future, send, submit }
}

test('Reassign separates pending and accepted omissions and saves exact IDs even if the source finishes in flight', async (t) => {
  const view = await review(t)
  if (!view) return
  const { p, task, ui, summary, reports, box, future, submit } = view
  assert.ok(await future.isChecked())
  const excerpts = reports.locator('.rd-move-excerpt')
  assert.deepEqual(await excerpts.allTextContents(), ['Accepted api', 'Accepted qa'])
  assert.doesNotMatch(await reports.textContent(), /Unaccepted text/)
  // Select out of order. The saved note must still follow dependency order.
  await box('Include R3 excerpt · qa').press('Space')
  await future.press('Space')
  assert.deepEqual(await excerpts.allTextContents(), ['Accepted api'])
  assert.match(await reports.getByRole('article').nth(1).innerText(), /R2.*[Oo]mit.*Code required.*\(ui\)/s)
  assert.ok(
    await reports.evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth,
    ),
  )
  await summary.press('Space')
  assert.match(await summary.innerText(), /2 omitted/)
  const data = await submit()
  assert.deepEqual(data, {
    id: task.id,
    worker: 'Ben',
    expectedWorker: 'Ada',
    expectedStatus: 'interrupted',
    expectedOwner: 'Ben-profile',
    expectedTurnId: null,
    expectedAssignmentVersion: 'v1',
    moveNote: { attempt: 'source', omitResults: ['qa'], omitPendingResults: ['ui'] },
  })
  const action = { type: 'reassign', ...data }
  for (const status of ['waiting', 'completed']) {
    ui.status = status
    const note = reviewedMoveNote(p, task, action)
    assert.deepEqual(note.omitResults, ['ui', 'qa'])
    assert.ok(!Object.hasOwn(note, 'omitPendingResults'))
  }
})

test('a future omission stays unchecked and hidden through completion before submit', async (t) => {
  const view = await review(t, 'failed')
  if (!view) return
  const { ui, show, reports, box, future, submit } = view
  await future.press('Space')
  Object.assign(ui, { status: 'completed', result: 'New private result' })
  await show()
  assert.equal(await future.count(), 0)
  assert.ok(!(await box('Include R2 excerpt · ui').isChecked()))
  assert.doesNotMatch(await reports.textContent(), /New private result/)
  assert.deepEqual((await submit()).moveNote, { attempt: 'source', omitResults: ['ui'] })
})

test('stale or ineligible prerequisites cannot silently revert to sharing', async (t) => {
  const view = await review(t)
  if (!view) return
  const { p, ui, task, show, button, future, send, submit } = view
  ui.status = 'queued'
  await show()
  await future.press('Space')
  p.activityStale = true
  await show()
  assert.ok(await send.isDisabled())
  delete p.activityStale
  p.tasks.push({ ...ui })
  await show()
  assert.ok(await send.isDisabled())
  p.tasks.pop()
  ui.status = 'cancelled'
  await show()
  assert.ok(await send.isDisabled())
  await button('Include all results').press('Enter')
  assert.equal(await future.count(), 0)
  ui.status = 'queued'
  ui.parent = task.id
  await show()
  assert.equal(await future.count(), 0)
  delete ui.parent
  ui.planOnly = true
  await show()
  assert.equal(await future.count(), 0)
  delete ui.planOnly
  await show()
  assert.ok(await future.isChecked())
  assert.ok(!Object.hasOwn(await submit(), 'moveNote'))
})

test('a pending-only choice survives changes between unfinished statuses', async (t) => {
  const view = await review(t)
  if (!view) return
  const { ui, show, future, submit } = view
  await future.press('Space')
  for (const status of ['working', 'blocked', 'failed', 'interrupted', 'queued']) {
    ui.status = status
    await show()
    assert.ok(!(await future.isChecked()), status)
  }
  assert.deepEqual((await submit()).moveNote, { attempt: 'source', omitPendingResults: ['ui'] })
})
