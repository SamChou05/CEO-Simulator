import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { revisionContinuation, revisionFeedback } from '../server/revision-input.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const assignment = { worker: 'dev', title: 'Update endpoint', expected: 'Return JSON', review: true }
const original = 'Add all response fields.'
const replacement = 'Only include the ID.\nRetest the API 🧭.'

async function fixture(t) {
  const cwd = temporaryRepository(t)
  const file = join(cwd, '.git', 'revision.sqlite')
  let db = new Store(file)
  t.after(() => db.close())
  const project = makeProject('Review', cwd, 'main')
  project.workers = [{ id: 'dev', codex: 'thread', name: 'Dev', chat: [] }]
  db.save(project)
  const starts = []
  let c
  const restart = () => {
    db.close()
    db = new Store(file)
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      assert.equal(method, 'turn/start')
      starts.push(params)
      return { turn: { id: id() } }
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {}
    client.emit('ready')
  }
  restart()
  const view = () => structuredClone(c.snapshot().projects[0])
  const task = () => view().tasks[0]
  const act = async (type, args) => {
    const result = await c.action({ type, project: project.id, key: id(), ...args })
    await flush()
    return result
  }
  const finish = async (status) => {
    const [p] = c.projects
    const [w] = p.workers
    w.run.output = 'Endpoint ready'
    await c.finish(p, w, { id: w.run.turn, status })
    await flush()
  }
  const key = await act('task', assignment)
  await finish('completed')
  await act('pause', { paused: true })
  await act('resolve', { id: view().issues[0].id, revise: true, answer: original })
  const edit = (overrides) => ({
    ...assignment,
    id: key,
    deps: [],
    key: id(),
    expectedAssignmentVersion: task().assignmentVersion,
    ...overrides,
  })
  return { act, edit, finish, restart, starts, view, task }
}

test('editing queued feedback changes only the next turn and preserves the original review through restart', async (t) => {
  const { act, edit, restart, starts, task, view } = await fixture(t)
  const [review] = view().issues
  assert.equal(review.closed, 'Changes requested · ' + original)
  const stale = edit({ revisionFeedback: null })
  const change = edit({ revisionFeedback: '  ' + replacement + '\n' })
  await act('editTask', change)
  const version = task().assignmentVersion
  assert.notEqual(version, stale.expectedAssignmentVersion)
  assert.equal(revisionFeedback(task()), replacement)
  await assert.rejects(act('editTask', stale), /changed/)
  await assert.rejects(act('editTask', { ...change, revisionFeedback: original }), /different action/)
  await act('editTask', edit({ revisionFeedback: original }))
  assert.equal(task().assignmentVersion, stale.expectedAssignmentVersion)
  await act('editTask', edit({ revisionFeedback: replacement }))
  assert.equal(task().assignmentVersion, version)
  const title = 'Update the account endpoint'
  await act('editTask', edit({ title }))
  restart()
  await act('editTask', change)
  assert.equal(task().title, title)
  assert.equal(revisionFeedback(task()), replacement)
  assert.deepEqual(view().issues[0], review)
  assert.equal(starts.length, 1)
  await act('pause', { paused: false })
  await act('editTask', change)
  assert.equal(starts.length, 2)
  const prompt = starts[1].input[0].text
  assert.ok(prompt.includes(title) && prompt.endsWith(replacement))
  assert.ok(!JSON.stringify(starts[1]).includes(original))
  assert.equal(view().workers[0].chat.at(-1).text, prompt)
  assert.deepEqual(view().issues[0], review)
})

test('withdrawing feedback is durable and old edits cannot recreate the request', async (t) => {
  const { act, edit, restart, starts, task, view } = await fixture(t)
  const [review] = view().issues
  const request = edit({ revisionFeedback: null })
  const stale = edit({ revisionFeedback: replacement })
  await act('editTask', request)
  const version = task().assignmentVersion
  assert.notEqual(version, request.expectedAssignmentVersion)
  assert.equal(task().continuation, undefined)
  restart()
  assert.equal(task().assignmentVersion, version)
  await act('editTask', request)
  await assert.rejects(act('editTask', stale), /changed/)
  await assert.rejects(act('editTask', edit({ revisionFeedback: replacement })), /feedback/i)
  await act('pause', { paused: false })
  assert.equal(starts.length, 2)
  assert.equal(starts[1].input[0].text, assignment.title)
  assert.ok(!JSON.stringify(starts[1]).includes(original))
  assert.deepEqual(view().issues[0], review)
})

test('malformed, unversioned, active, and blocked edits never change the next request', async (t) => {
  const { act, edit, finish, starts, task, view } = await fixture(t)
  const before = view()
  for (const revisionFeedback of ['', ' \n', false, 0, [], {}, undefined, '\ud800']) {
    await assert.rejects(act('editTask', edit({ revisionFeedback })), /feedback/i)
  }
  for (const revisionFeedback of [replacement, null]) {
    const request = edit({ revisionFeedback })
    delete request.expectedAssignmentVersion
    await assert.rejects(act('editTask', request), /review is incomplete/)
  }
  assert.deepEqual(view(), before)
  await act('pause', { paused: false })
  const request = edit({ revisionFeedback: null })
  await assert.rejects(act('editTask', request), /Interrupt active work/)
  await finish('completed')
  await assert.rejects(act('editTask', request), /Interrupt active work/)
  assert.equal(starts.length, 2)
  assert.equal(revisionFeedback(task()), original)
})

test('edits cannot create feedback on a new, unrelated, demo, or planning assignment', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Guard', '/fixture', 'main')
  project.paused = true
  project.workers = [{ id: 'dev', name: 'Dev', lead: true, chat: [] }]
  db.save(project)
  const c = new Coordinator(db, new EventEmitter())
  const [p] = c.projects
  const act = (type, fields) => c.action({ project: p.id, type, key: id(), ...assignment, ...fields })
  await assert.rejects(act('task', { revisionFeedback: replacement }), /revision/i)
  assert.equal(p.tasks.length, 0)
  const task = await act('task', {})
  const [row] = p.tasks
  assert.equal(row.continuation, undefined)
  const active = revisionContinuation(original)
  for (const [demo, planOnly, continuation] of [
    [false, false, undefined],
    [false, false, 'Review delegated results and finish. Do not re-delegate.'],
    [false, false, revisionContinuation('  ')],
    [true, false, active],
    [false, true, active],
  ]) {
    p.demo = demo
    Object.assign(row, { planOnly, continuation })
    const fields = {
      id: task,
      revisionFeedback: replacement,
      expectedAssignmentVersion: assignmentVersion(row),
    }
    await assert.rejects(act('editTask', fields), /feedback/i)
    assert.equal(row.continuation, continuation)
  }
})

test('an outdated task or inbox resume cannot start a failed attempt with changed feedback', async (t) => {
  const { act, edit, finish, starts, task, view } = await fixture(t)
  await act('pause', { paused: false })
  await finish('failed')
  const issue = view().issues.find((i) => i.kind === 'failed')
  const stale = {
    expectedAssignmentVersion: task().assignmentVersion,
    expectedAttemptId: task().attempts.at(-1).id,
  }
  await act('editTask', edit({ revisionFeedback: replacement }))
  await assert.rejects(act('resume', { ...stale, id: task().id }), /changed/)
  await assert.rejects(act('resolve', { ...stale, id: issue.id, answer: 'Resume' }), /changed/)
  assert.equal(task().status, 'failed')
  assert.equal(starts.length, 2)
  const resume = { ...stale, expectedAssignmentVersion: task().assignmentVersion, id: task().id, key: id() }
  await act('resume', resume)
  await act('resume', resume)
  assert.equal(starts.length, 3)
  assert.ok(starts[2].input[0].text.endsWith(replacement))
  assert.ok(!JSON.stringify(starts[2]).includes(original))
})

test('only revision feedback affects legacy versions, including a cached switch back to no feedback', () => {
  const task = { id: 'task', worker: 'dev', title: 'Update endpoint' }
  const legacy = '6768dee08fc21c93e31db1b4a422f092'
  assert.equal(assignmentVersion(task), legacy)
  task.continuation = revisionContinuation(original)
  const first = assignmentVersion(task)
  assert.notEqual(first, legacy)
  task.continuation = revisionContinuation(replacement)
  assert.notEqual(assignmentVersion(task), first)
  task.continuation = 'Review delegated results and finish. Do not re-delegate.'
  assert.equal(assignmentVersion(task), legacy)
  task.continuation = revisionContinuation(original)
  assert.equal(assignmentVersion(task), first)
  delete task.continuation
  assert.equal(assignmentVersion(task), legacy)
})
