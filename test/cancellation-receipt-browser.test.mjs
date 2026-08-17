import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

const skip = 'Skip cancelled prerequisites'

// Begin with a pre-receipt pending notice. Resolve it through the normal
// coordinator action and reload SQLite before showing the historical panel.
async function recorded(t, answer) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Calendar', '/fixture', 'main')
  p.paused = true
  p.workers = ['Ada', 'Bo'].map((name, skin) => ({ id: name, name, skin, role: 'Developer', chat: [] }))
  const ids = Array.from({ length: 5 }, (_, i) => 'prerequisite-' + 'x'.repeat(30) + i)
  p.tasks = ids.map((key, index) => ({
    id: key,
    worker: 'Bo',
    status: 'cancelled',
    at: 1,
    deps: [],
    title: 'Plan ' + index + (index === 2 ? 'x'.repeat(130) : '') + '\nPRIVATE instructions',
    context: 'PRIVATE body',
    expected: 'PRIVATE verification',
    files: 'PRIVATE paths',
  }))
  p.tasks.push({
    id: 'ship',
    title: 'Publish calendar\nPRIVATE body',
    worker: 'Ada',
    status: 'waiting',
    at: 5,
    deps: ids,
    codeDeps: ids.slice(3),
  })
  p.issues.push({
    id: 'notice',
    kind: 'dependency',
    title: 'A prerequisite was cancelled',
    task: 'ship',
    worker: 'Ada',
    at: 10,
  })
  db.save(p)
  const coordinator = () => new Coordinator(db, new EventEmitter())
  const c = coordinator()
  const before = c.snapshot().projects[0]
  assert.equal(before.issues[0].cancellationReceipt, undefined)
  const resolve = (cancelledPrerequisites) =>
    c.action({
      type: 'resolve',
      key: id(),
      project: p.id,
      id: 'notice',
      answer,
      expectedAssignmentVersion: before.tasks.at(-1).assignmentVersion,
      cancelledPrerequisites,
    })
  await assert.rejects(resolve(ids.slice(0, 4)), /cancelled prerequisites changed/i)
  assert.equal(db.load()[0].issues[0].cancellationReceipt, undefined)
  await resolve(ids)
  const project = coordinator().snapshot().projects[0]
  const [issue] = project.issues
  const receipt = issue.cancellationReceipt
  assert.equal(receipt.title, 'Publish calendar')
  assert.doesNotMatch(JSON.stringify(issue), /PRIVATE/)
  assert.deepEqual(
    receipt.entries.map((entry) => entry.id),
    ids,
  )
  assert.deepEqual(
    receipt.entries.map((entry) => entry.code),
    [false, false, false, true, true],
  )
  assert.ok(receipt.entries.every((entry) => entry.title.length <= 100))
  if (answer === skip) assert.deepEqual(project.tasks.at(-1).codeDeps, [])
  else assert.equal(project.tasks.at(-1).status, 'cancelled')
  return { project, issue, ids }
}

test('closed cancellation reviews show each saved requirement and link only to unique current tasks', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  await page.setViewportSize({ width: 320, height: 620 })
  const show = (p) => page.evaluate((data) => window.show(data), [p, { kind: 'issue', id: 'notice' }])
  const list = page.locator('details.rd-cancellations')
  for (const answer of [skip, 'Cancel task']) {
    const { project, ids } = await recorded(t, answer)
    project.tasks.at(-1).title = 'Current assignment title'
    project.tasks[4].title = 'Updated prerequisite name'
    await show(project)
    const label = answer === skip ? 'Skipped prerequisites (5)' : 'Prerequisites at cancellation (5)'
    await page.getByText('Publish calendar', { exact: true }).waitFor()
    await page.getByRole('button', { name: /Current assignment title/ }).waitFor()
    const summary = list.getByText(label, { exact: true })
    assert.ok(await summary.isVisible())
    assert.ok(await list.getByRole('button').first().isHidden())
    await summary.press('Enter')
    assert.equal(await list.getByRole('button').count(), 5)
    assert.equal(await list.getByText('Require code', { exact: true }).count(), 2)
    assert.equal(await list.getByText('Result only', { exact: true }).count(), 3)
    assert.doesNotMatch(await list.innerText(), /Updated prerequisite name/)
    await list.getByRole('button', { name: /Plan 4.*Require code/ }).press('Enter')
    assert.deepEqual(await page.evaluate(() => window.events.splice(0)), [{ kind: 'task', id: ids[4] }])
    assert.ok(await page.locator('.modal').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    // A missing or ambiguous task does not erase its historical summary.
    project.tasks.splice(0, 1)
    project.tasks.push({ ...project.tasks[0] })
    await show(project)
    assert.equal(await list.getByRole('button').count(), 3)
    assert.equal(await list.getByText('Unavailable').count(), 2)
    assert.match(await list.innerText(), /Plan 0/)
    await summary.press('Enter')
  }
  assert.deepEqual(errors, [])
})

test('legacy, mismatched and automatically closed notices cannot infer approvals from live code requirements', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  const { project, issue, ids } = await recorded(t, 'Cancel task')
  const receipt = issue.cancellationReceipt
  const show = () => page.evaluate((data) => window.show(data), [project, { kind: 'issue', id: 'notice' }])
  const list = page.locator('details.rd-cancellations')
  delete issue.cancellationReceipt
  await show()
  await list.getByText('Recorded prerequisite IDs (5)').click()
  assert.equal(await list.getByRole('button').count(), 5)
  await list.getByText(ids[4]).click()
  assert.deepEqual(await page.evaluate(() => window.events), [{ kind: 'task', id: ids[4] }])
  for (const saved of [undefined, { ...receipt, entries: [...receipt.entries].reverse() }, receipt]) {
    issue.cancellationReceipt = saved
    if (saved === receipt) issue.closed = 'Dependencies changed'
    await show()
    await page.getByText(/do not confirm what was reviewed/).waitFor()
    assert.doesNotMatch(await list.innerText(), /Require code|Result only|Plan 4|Skipped/)
  }
  delete issue.cancelledPrerequisites
  await show()
  assert.equal(await list.count(), 0)
  await page.getByText(/No exact list of prerequisites/).waitFor()
  assert.deepEqual(errors, [])
})

test('dismissals and permission outcomes do not imply successful retries or confirmed changes', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  const p = makeProject('Atlas', '/fixture/atlas', 'main')
  p.workers = [{ id: 'lead', name: 'Ada', skin: 1, role: 'Lead', chat: [] }]
  p.tasks = [{ id: 'job', worker: 'lead', title: 'Collect logs', status: 'failed', deps: [], at: 1 }]
  const show = async (kind, closed, extra = {}) => {
    p.issues = [
      { id: 'row', worker: 'lead', task: 'job', at: 2, title: 'Check local status', kind, closed, ...extra },
    ]
    await page.evaluate((data) => window.show(data), [p, { kind: 'issue', id: 'row' }])
  }
  await show('failed')
  await page.getByText('Dismiss closes this request without resuming the task.').waitFor()
  p.workers.push({ id: 'qa', name: 'Jun', role: 'Tester', skin: 2, chat: [] })
  p.tasks.push({ id: 'qa-task', worker: 'qa', title: 'Verify logs', status: 'waiting', deps: [], at: 2 })
  p.messages.push({
    id: 'ask',
    from: 'qa',
    to: 'lead',
    task: 'qa-task',
    kind: 'question',
    state: 'sent',
    at: 3,
    failed: true,
    text: 'Ready?',
  })
  await show('delivery', undefined, { task: undefined, message: 'ask' })
  await page.getByText(/may interrupt Jun’s task/).waitFor()
  p.messages[0].dismissed = true
  await show('delivery', undefined, { task: undefined, message: 'ask' })
  assert.equal(await page.getByText(/may interrupt/).count(), 0)
  for (const [kind, closed, heading, description, extra] of [
    ['failed', 'Dismiss', 'Dismissed', 'Dismissed without resuming the task.'],
    ['delivery', 'Dismiss', 'Dismissed', 'Dismissed without retrying delivery.', { task: undefined }],
    ['permission', 'Expired', 'Expired', 'Permission request expired'],
    [
      'permission',
      'Patch changed. Could not confirm decline.',
      'Unconfirmed',
      'Patch changed. Could not confirm decline.',
    ],
    ['permission', 'Allow once', 'Allowed', 'Allowed once'],
    [
      'permission',
      'Allow once',
      'Allowed',
      'Allowed for this turn',
      { permissions: { network: { enabled: true } } },
    ],
  ]) {
    await show(kind, closed, extra)
    await page.getByRole('heading', { name: heading, exact: true }).waitFor()
    await page.getByText(description, { exact: true }).waitFor()
    assert.equal(await page.locator('.rd-success').count(), 0)
    assert.equal(await page.getByRole('button', { name: /^(Dismiss|Resume|Allow once|Decline)$/ }).count(), 0)
  }
  await show('question', 'Dismiss')
  await page.getByText('Response', { exact: true }).waitFor()
  await page.getByText('Dismiss', { exact: true }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})
