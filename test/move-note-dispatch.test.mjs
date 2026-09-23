import assert from 'node:assert/strict'
import test from 'node:test'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { saveDispatch } from '../server/turn-write.mjs'

function fixture() {
  const attempt = { id: 'next', worker: 'B', status: 'working' }
  const task = {
    id: 'docs',
    worker: 'B',
    title: 'Update docs',
    moveNote: { worker: 'B', attempt: 'prior', remaining: 'Review examples' },
    attempts: [{ id: 'prior', worker: 'A', status: 'interrupted' }, attempt],
  }
  const worker = { id: 'B', codex: 'thread-B', run: { key: attempt.id, task: task.id } }
  const usage = {
    roots: { 'task:docs': { turns: 1, total: 1, peer: 0 } },
    workers: { 'worker:B': { turns: 1, elapsedMs: 10, meter: { tokens: 42 }, lastTurn: 'earlier' } },
    waits: {},
  }
  const project = { workers: [worker], tasks: [task], usage }
  const dispatch = (host) => saveDispatch(host, project, worker, { attempt, deferred: [] })
  return { dispatch, project, task, usage }
}

test('a failed dispatch write restores the pending note, attempt and prior meter together', (t) => {
  const { dispatch, project, task, usage } = fixture()
  const before = structuredClone(project)
  const version = assignmentVersion(task)
  const fault = new Error('write failed')
  const changed = t.mock.fn()
  let staged
  const persist = (draft) => {
    staged = structuredClone(draft)
    throw fault
  }
  assert.throws(
    () => dispatch({ persist, changed }),
    (err) => err.cause === fault,
  )
  // The write reached the point of consumption, including the recovery receipt.
  const [sent] = staged.tasks
  const receipt = sent.attempts.at(-1)
  assert.equal(sent.moveNote, undefined)
  assert.deepEqual(receipt.moveNote, before.tasks[0].moveNote)
  assert.equal(receipt.recovery.version, assignmentVersion(sent))
  assert.notEqual(receipt.recovery.version, version)
  assert.equal(staged.usage.workers['worker:B'].turns, 2)
  assert.deepEqual(project, before)
  assert.equal(project.usage, usage)
  assert.equal(assignmentVersion(task), version)
  assert.equal(changed.mock.callCount(), 0)
})

test('a note bound to another agent cannot reach the dispatch write', (t) => {
  const { dispatch, project, task } = fixture()
  task.moveNote.worker = 'C'
  const before = structuredClone(project)
  const host = { persist: t.mock.fn(), changed: t.mock.fn() }
  assert.throws(
    () => dispatch(host),
    (err) => /different agent/.test(err.cause?.message),
  )
  assert.equal(host.persist.mock.callCount(), 0)
  assert.equal(host.changed.mock.callCount(), 0)
  assert.deepEqual(project, before)
})

test('a queued-message choice and dispatch count commit and roll back with the same attempt', (t) => {
  const { project, task, usage } = fixture()
  const attempt = task.attempts.at(-1)
  task.moveNote.skipDeferred = true
  const before = structuredClone(project)
  const version = assignmentVersion(task)
  const [worker] = project.workers
  const changed = t.mock.fn()
  let staged
  const fault = new Error('storage unavailable')
  const persist = t.mock.fn((draft) => {
    staged = structuredClone(draft)
    throw fault
  })
  const send = (skippedDeferred, deferred = []) =>
    saveDispatch({ persist, changed }, project, worker, { attempt, deferred, skippedDeferred })
  const pending = { id: 'message' }
  for (const args of [[undefined], [-1], [1.5], [9], [1, [pending]]]) {
    assert.throws(
      () => send(...args),
      (err) => /selection changed/.test(err.cause?.message),
    )
    assert.deepEqual(project, before)
    assert.equal(pending.attempt, undefined)
  }
  assert.equal(persist.mock.callCount(), 0)
  assert.throws(
    () => send(2),
    (err) => err.cause === fault,
  )
  const sent = staged.tasks[0].attempts.at(-1)
  assert.equal(sent.skippedDeferred, 2)
  assert.equal(sent.recovery.skippedDeferred, 2)
  assert.equal(sent.deferred, undefined)
  assert.equal(staged.tasks[0].moveNote, undefined)
  assert.deepEqual(project, before)
  assert.equal(project.usage, usage)
  assert.equal(assignmentVersion(task), version)
  assert.equal(changed.mock.callCount(), 0)
  delete task.moveNote.skipDeferred
  assert.throws(
    () => send(0),
    (err) => /selection changed/.test(err.cause?.message),
  )
  assert.equal(persist.mock.callCount(), 1)
})

test('a saved filter cannot reserve a different subset or an impossible queue count', (t) => {
  const { project, task } = fixture()
  task.moveNote.onlyDeferred = ['one', 'two']
  const attempt = task.attempts.at(-1)
  const [worker] = project.workers
  const host = { persist: t.mock.fn(), changed: t.mock.fn() }
  const before = structuredClone(project)
  for (const [ids, skippedDeferred] of [
    [['other'], 0],
    [['two', 'one'], 0],
    [['one', 'one'], 0],
    [['one'], 8],
    [['one'], undefined],
  ]) {
    const deferred = ids.map((id) => ({ id }))
    assert.throws(
      () => saveDispatch(host, project, worker, { attempt, deferred, skippedDeferred }),
      (err) => /selection changed/.test(err.cause?.message),
    )
    assert.deepEqual(project, before)
    assert.ok(deferred.every((m) => !m.attempt))
  }
  assert.equal(host.persist.mock.callCount(), 0)
  assert.equal(host.changed.mock.callCount(), 0)
})
