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
