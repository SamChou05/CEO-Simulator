import assert from 'node:assert/strict'
import test from 'node:test'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

function conflict() {
  const p = makeProject('Guide', '/fixture', 'main')
  p.workers = ['Ada', 'Ben', 'Cam'].map((name, skin) => ({
    id: name,
    name,
    role: 'Engineer',
    skin,
    chat: [],
  }))
  const other = {
    id: 'api',
    worker: 'Cam',
    title: 'Implement API',
    status: 'working',
    files: 'src/api.ts',
    deps: [],
    at: 3,
  }
  const task = {
    id: 'test',
    worker: 'Ben',
    title: 'Test API',
    status: 'blocked',
    files: 'src/',
    at: 1,
    deps: [],
    attempts: [
      { id: 'source', worker: 'Ada', turn: 'turn', startedAt: 1, endedAt: 2, status: 'failed', cwd: p.cwd },
    ],
    moveNote: {
      worker: 'Ben',
      attempt: 'source',
      remaining: 'Private handoff',
      skipDeferred: true,
      omitResults: ['earlier'],
      atMove: { revision: 1, decisions: [] },
    },
  }
  const issue = {
    id: 'conflict',
    kind: 'overlap',
    worker: task.worker,
    task: task.id,
    other: other.id,
    at: 4,
    title: 'Overlapping file ownership',
    reason: 'Cam is working on src/api.ts. This task targets src/.',
  }
  p.tasks.push(task, other, {
    ...other,
    id: 'earlier',
    status: 'completed',
    files: 'docs/',
    result: 'Private result',
  })
  p.issues.push(issue)
  task.assignmentVersion = assignmentVersion(task)
  return { p, task, issue, other }
}

test('overlap waits bind one excerpt choice to the reviewed assignment and conflicting task', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  const { p, task, issue, other } = conflict()
  const show = () => page.evaluate((args) => window.show(args), [p, { kind: 'issue', id: issue.id }])
  const button = (name) => page.getByRole('button', { name, exact: true })
  const wait = button('Wait for task'),
    proceed = button('Proceed anyway'),
    omit = button('Wait without excerpt')
  const events = () => page.evaluate(() => JSON.parse(JSON.stringify(window.events.splice(0))))
  await show()
  for (const control of [wait, proceed, omit]) {
    assert.ok(await control.isEnabled())
    assert.ok(
      await control.evaluate(
        (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth,
      ),
    )
  }
  assert.equal(await omit.getAttribute('aria-describedby'), await wait.getAttribute('aria-describedby'))
  const description = () =>
    wait.evaluate((el) => document.getElementById(el.getAttribute('aria-describedby')).innerText)
  assert.match(await description(), /prerequisite.*excerpt.*this attempt only/is)
  // An Enter intended for one review cannot silently apply to a replacement.
  await wait.press('Tab')
  assert.ok(await omit.evaluate((el) => el === document.activeElement))
  task.title = 'Test API and docs'
  task.assignmentVersion = assignmentVersion(task)
  await show()
  await page.keyboard.press('Enter')
  assert.deepEqual(await events(), [])
  await omit.focus()
  other.id = 'replacement'
  issue.other = other.id
  await show()
  await page.keyboard.press('Enter')
  assert.deepEqual(await events(), [])
  await wait.press('Tab')
  await page.keyboard.press('Enter')
  assert.deepEqual(await events(), [
    {
      type: 'resolve',
      data: {
        id: issue.id,
        answer: 'Wait without excerpt',
        expectedAssignmentVersion: task.assignmentVersion,
        expectedOther: other.id,
      },
    },
  ])

  for (const [control, answer] of [
    [wait, 'Wait'],
    [proceed, 'Proceed'],
  ]) {
    await control.press('Enter')
    assert.deepEqual(await events(), [{ type: 'resolve', data: { id: issue.id, answer } }])
  }
  task.moveNote.omitResults.push(other.id)
  task.assignmentVersion = assignmentVersion(task)
  await show()
  assert.equal(await omit.count(), 0)
  assert.match(await description(), /already excluded/)
  assert.ok(await wait.isEnabled())
  delete task.moveNote
  task.assignmentVersion = assignmentVersion(task)
  await show()
  assert.equal(await omit.count(), 0)
  assert.match(await description(), /prerequisite.*excerpt/is)
  assert.doesNotMatch(await description(), /already excluded/)
  assert.ok(await proceed.isEnabled())
  assert.deepEqual(errors, [])
})

test('no excerpt action on unverified, stale or ineligible overlaps', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  for (const change of [
    ({ task }) => delete task.assignmentVersion,
    ({ issue }) => delete issue.other,
    ({ task }) => (task.moveNote.attempt = 'gone'),
    ({ task }) => (task.moveNote.worker = 'Ada'),
    ({ task }) => (task.status = 'working'),
    ({ task }) => (task.status = 'completed'),
    ({ p }) => (p.activityStale = true),
    ({ p }) => (p.storageHold = { id: 'unsaved', since: 4 }),
    ({ issue }) => (issue.closed = 'Wait'),
  ]) {
    const f = conflict()
    change(f)
    await page.evaluate((args) => window.show(args), [f.p, { kind: 'issue', id: f.issue.id }])
    assert.equal(await page.getByRole('button', { name: 'Wait without excerpt' }).count(), 0, String(change))
  }
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})
