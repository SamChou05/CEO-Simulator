import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

test('result card compares only the reviewed commits and keeps older checks separate', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const worker = {
    id: 'ari',
    name: 'Ari',
    skin: 1,
    role: 'Developer',
    chat: [],
    cwd: '/checkout/' + 'long-'.repeat(28),
  }
  const before = { branch: 'docs', revision: 'a'.repeat(40), dirty: false }
  const after = { ...before, revision: 'b'.repeat(40), dirty: true }
  const stream = { bytes: 0, digest: 'c'.repeat(64) }
  const check = {
    ...before,
    id: 'check',
    worker: worker.id,
    cwd: worker.cwd,
    name: 'Build',
    source: 'package.json',
    status: 'passed',
    code: 0,
    startedAt: 10,
    endedAt: 20,
    stdout: stream,
    stderr: stream,
  }
  const prior = {
    id: 'first',
    turn: 'turn-1',
    worker: worker.id,
    startedAt: 30,
    endedAt: 40,
    cwd: worker.cwd,
    status: 'completed',
    checkRunId: check.id,
    before,
    after: before,
  }
  const run = {
    ...prior,
    id: 'second',
    turn: 'turn-2',
    startedAt: 50,
    endedAt: 60,
    checkRunId: undefined,
    after,
    concurrent: true,
  }
  const task = {
    id: 'docs',
    title: 'Update docs',
    worker: worker.id,
    expected: 'All examples compile',
    result: 'Done',
    status: 'blocked',
    assignmentVersion: 'new',
    deps: [],
    at: 1,
    review: true,
    checkRuns: [check],
    attempts: [prior, run],
  }
  const issue = {
    id: 'review',
    task: task.id,
    worker: worker.id,
    kind: 'review',
    title: 'Review docs',
    at: 70,
    result: task.result,
  }
  const p = {
    id: 'docs',
    name: 'Docs',
    cwd: '/fixture',
    branch: 'main',
    workers: [worker],
    tasks: [task],
    issues: [issue],
    messages: [],
    events: [],
    notes: [],
  }
  const show = (update = {}) =>
    page.evaluate((data) => window.show([data, { kind: 'issue', id: 'review' }]), { ...p, ...update })
  const events = () => page.evaluate(() => window.events.splice(0))
  const card = page.getByRole('region', { name: 'Result comparison' })
  const button = (name) => card.getByRole('button', { name, exact: true })
  const diff = button('Compare commits')
  await page.setViewportSize({ width: 320, height: 640 })
  await show()
  await card.locator('summary').filter({ hasText: 'Attempt 2' }).press('Enter')
  const body = await card.innerText()
  for (const fact of [
    task.expected,
    worker.cwd,
    run.turn,
    run.id,
    after.revision,
    'Overlapping work',
    'Excludes local edits',
    'Separate task check · Unverified',
    'No linked Preview checks',
  ])
    assert.ok(body.includes(fact), fact)
  assert.doesNotMatch(body, /Passed before work began/)
  assert.ok(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await diff.press('Space')
  await button('Open task').press('Enter')
  assert.deepEqual(await events(), [
    { kind: 'git', worker: worker.id, source: before.revision, target: after.revision },
    { kind: 'task', id: task.id },
  ])

  const attempts = (last) => ({ tasks: [{ ...task, attempts: [prior, last] }] })
  await show(attempts({ ...run, checkRunId: check.id }))
  assert.match(await card.innerText(), /Earlier starting check reused/)
  for (const update of [
    attempts({ ...run, after: before }),
    attempts({ ...run, before: { ...before, revision: 'HEAD' } }),
    attempts({ ...run, after: { ...after, error: 'unavailable' } }),
    { issues: [{ ...issue, turn: prior.turn }] },
    { workers: [{ ...worker, cwd: '/other' }] },
    { tasks: [task, { ...task, id: 'other', attempts: [{ ...run, id: 'duplicate-turn' }] }] },
    { tasks: [task, task] },
  ]) {
    await show(update)
    assert.equal(await diff.count(), 0)
    assert.doesNotMatch(await card.innerText(), /Passed before work began/)
  }
  assert.equal(await button('Open task').count(), 0)
  await show()
  await page.getByLabel('Request changes').fill('Fix the example')
  await page.getByRole('button', { name: 'Send back', exact: true }).press('Enter')
  assert.deepEqual(await events(), [
    { type: 'resolve', data: { id: issue.id, revise: true, answer: 'Fix the example' } },
  ])
  assert.deepEqual(errors, [])
})
