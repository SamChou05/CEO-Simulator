import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function fixture(t, single = false) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Recovery', '/fixture', 'main')
  seed.workers.push({ id: 'A', name: 'Ada', codex: 'thread', chat: [] })
  if (!single) seed.workers.push({ id: 'B', name: 'Ben', accountId: 'work', codex: 'other', chat: [] })
  db.save(seed)
  const calls = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    async rpc(method, { threadId }) {
      calls.push([method, threadId])
      if (method === 'turn/start') return { turn: { id: 'turn' } }
      if (method === 'thread/read') return client.read.promise
      if (method === 'thread/turns/list') return { data: [{ id: 'turn', status: 'interrupted' }] }
      return {}
    },
  })
  // Leave transport availability unchanged to exercise the sign-in warning alone.
  const work = { online: true, signedIn: true, rpc: client.rpc }
  if (!single) {
    client.forAccount = (account) => (account === 'work' ? work : client)
    client.accountOf = (thread) => (thread === 'other' ? 'work' : 'default')
  }
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async () => {}
  const [p] = c.projects
  const act = async (type, fields) => {
    const result = await c.action({ key: id(), project: p.id, type, ...fields })
    await flush()
    return result
  }
  return { db, c, p, act, client, work, calls }
}

const changed = /sign-in changed/
test('a scoped sign-in warning preserves both Resume decisions until the original login returns', async (t) => {
  const { db, c, p, act, work, calls } = fixture(t)
  const task = await act('task', { worker: 'B', title: 'Build' })
  c.recover('Disconnected', 'work')
  const [row] = c.snapshot().projects[0].tasks
  const [issue] = p.issues
  const expected = { expectedAttemptId: row.attempts[0].id, expectedAssignmentVersion: row.assignmentVersion }
  const retry = { id: task, key: id(), ...expected }
  const before = db.load()
  calls.length = 0
  work.accountChanged = true
  await assert.rejects(act('worker', { accountId: 'work', name: 'New', role: 'Dev' }), changed)
  await assert.rejects(act('resume', retry), changed)
  await assert.rejects(act('resolve', { id: issue.id, answer: 'Resume', ...expected }), changed)
  assert.deepEqual(db.load(), before)
  assert.equal(p.tasks[0].status, 'interrupted')
  assert.ok(!issue.closed)
  assert.deepEqual(calls, [])
  await act('task', { worker: 'A', title: 'Independent' })
  work.accountChanged = false
  await act('resume', retry)
  await act('resume', retry)
  assert.deepEqual(
    calls.filter(([m]) => m === 'turn/start'),
    [
      ['turn/start', 'thread'],
      ['turn/start', 'other'],
    ],
  )
})

for (const mode of ['task', 'inbox', 'message']) {
  test(mode + ' Resume checks the original sign-in before and after probing an uncertain stop', async (t) => {
    const { db, c, p, act, client, calls } = fixture(t, true)
    if (mode === 'message') await act('message', { to: 'A', kind: 'message', text: 'Check this' })
    else await act('task', { worker: 'A', title: 'Check this' })
    const [w] = p.workers
    await act('interrupt', { worker: w.id, expectedTurnId: w.run.turn })
    c.recover('Disconnected')
    const [issue] = p.issues
    assert.ok(issue.stop)
    const retry = () =>
      mode === 'task' ? act('resume', { id: issue.task }) : act('resolve', { id: issue.id, answer: 'Resume' })
    const before = db.load()
    calls.length = 0
    client.accountChanged = true
    assert.equal(c.snapshot().accountChanged, true)
    await assert.rejects(retry(), changed)
    assert.deepEqual(calls, [])
    client.accountChanged = false
    client.read = Promise.withResolvers()
    const pending = retry()
    await flush()
    assert.deepEqual(calls, [['thread/read', 'thread']])
    client.accountChanged = true
    client.read.reject(new Error('Disconnected'))
    await assert.rejects(pending, changed)
    assert.deepEqual(db.load(), before)
    assert.ok(!issue.closed)
    assert.equal(calls.length, 1)
    await act('resolve', { id: issue.id, answer: 'Dismiss' })
    assert.equal(issue.closed, 'Dismiss')
  })
}

test('a destination login change blocks moves before and after interruption and recovery checks', async (t) => {
  const { db, c, p, act, work, client, calls } = fixture(t)
  const task = await act('task', { worker: 'A', title: 'Check this' })
  const move = () => act('reassign', { id: task, worker: 'B' })
  const [w] = p.workers
  const checkout = Promise.withResolvers()
  c.observeCheckout = () => checkout.promise
  await move()
  const finishing = c.finish(p, w, { id: w.run.turn, status: 'interrupted' })
  work.accountChanged = true
  checkout.resolve({ branch: 'main', dirty: false })
  await finishing
  const [issue] = p.issues
  assert.match(issue.reason, changed)
  assert.equal(issue.stop.move, 'B')
  assert.equal(p.tasks[0].worker, 'A')
  const before = db.load()
  calls.length = 0
  await assert.rejects(move(), changed)
  await assert.rejects(act('editTask', { id: task, worker: 'B', title: 'Check again' }), changed)
  assert.deepEqual(calls, [])
  work.accountChanged = false
  client.read = Promise.withResolvers()
  const pending = move()
  await flush()
  assert.deepEqual(calls, [['thread/read', 'thread']])
  work.accountChanged = true
  client.read.resolve({ thread: { id: 'thread', cwd: p.cwd, status: { type: 'idle' } } })
  await assert.rejects(pending, changed)
  assert.deepEqual(db.load(), before)
  assert.ok(!issue.closed)
  assert.deepEqual(calls, [
    ['thread/read', 'thread'],
    ['thread/turns/list', 'thread'],
  ])
})

test('a changed sign-in leaves queued messages pending and blocks steering a live turn', async (t) => {
  const { c, p, act, work, calls } = fixture(t)
  await act('task', { worker: 'B', title: 'Live' })
  calls.length = 0
  work.accountChanged = true
  await act('message', { to: 'B', kind: 'message', text: 'Hold this' })
  await assert.rejects(act('chat', { worker: 'B', text: 'Hold that' }), changed)
  assert.deepEqual(calls, [])
  assert.equal(p.messages[0].state, 'sent')
  assert.ok(!p.messages[0].attempt)
  work.accountChanged = false
  c.pump(p)
  await flush()
  assert.deepEqual(calls, [['turn/steer', 'other']])
})

test('an interrupted worker with a changed sign-in can still hand off to an unaffected account', async (t) => {
  const { c, act, work, calls } = fixture(t)
  const task = await act('task', { worker: 'B', title: 'Build' })
  c.recover('Disconnected', 'work')
  work.accountChanged = true
  calls.length = 0
  const [{ tasks, workers }] = c.snapshot().projects
  await act('reassign', {
    id: task,
    worker: 'A',
    expectedWorker: 'B',
    expectedOwner: workers[0].missionVersion,
    expectedAssignmentVersion: tasks[0].assignmentVersion,
  })
  assert.deepEqual(calls, [
    ['turn/start', 'thread'],
    ['thread/name/set', 'thread'],
  ])
})
