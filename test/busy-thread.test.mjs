import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Busy', temporaryRepository(t), 'main')
  const w = { id: 'A', name: 'Ada', codex: 'remote', imported: true, chat: [] }
  p.workers.push(w)
  const calls = []
  const client = Object.assign(new EventEmitter(), {
    signedIn: true,
    online: true,
    history: async () => [],
    async rpc(method, params) {
      calls.push(method)
      if (method === 'turn/start') return { turn: { id: id() } }
      if (method === 'thread/resume' || method === 'thread/read') {
        await this.wait?.promise
        if (this.error) throw this.error
        return { thread: { id: params.threadId, cwd: p.cwd, status: { type: this.status ?? 'idle' } } }
      }
      throw new Error('Unexpected RPC ' + method)
    },
  })
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.projects.push(p)
  const event = (method, extra, threadId = w.codex) =>
    client.emit('event', { method, params: { threadId, ...extra } })
  const start = (turn = 'outside', threadId) =>
    event('turn/started', { turn: { id: turn, status: 'inProgress' } }, threadId)
  const finish = (turn = 'outside') => event('turn/completed', { turn: { id: turn, status: 'completed' } })
  const act = async (type, fields) => {
    const result = await c.action({ project: p.id, type, key: id(), ...fields })
    await flush()
    return result
  }
  const assign = () => act('task', { title: 'Private assignment', worker: w.id })
  const view = () => c.snapshot().projects.find((row) => row.id === p.id)
  const resume = () => {
    const task = view().tasks[0]
    return act('resume', {
      id: task.id,
      expectedAssignmentVersion: task.assignmentVersion,
      expectedAttemptId: task.attempts.at(-1).id,
    })
  }
  function blocked(reason = /busy/i) {
    assert.equal(calls.includes('turn/start'), false)
    assert.equal(view().usage.workers[0].turns, 0)
    assert.equal(p.tasks[0].status, 'failed')
    assert.equal(p.tasks[0].attempts[0].turn, undefined)
    assert.match(p.issues[0].reason, reason)
    assert.ok(!w.run)
    assert.deepEqual(w.chat, [])
  }
  return { c, p, w, calls, client, act, assign, resume, start, finish, event, view, blocked }
}

test('cached active thread cannot absorb an assignment or complete it with foreign output', async (t) => {
  const f = fixture(t)
  f.c.loaded.add(f.w.codex)
  f.start()
  f.finish('older')
  f.event('thread/status/changed', { status: { type: 'idle' } })
  await f.assign()
  f.blocked()
  f.finish()
  f.client.emit('ready')
  await flush()
  f.blocked()
  assert.deepEqual(f.calls, [])
  await f.resume()
  assert.deepEqual(f.calls, ['thread/resume', 'turn/start'])
  assert.equal(f.view().usage.workers[0].turns, 1)
  assert.equal(f.p.tasks[0].attempts.length, 2)
  assert.notEqual(f.w.run.turn, 'outside')
})

test('new activity beats a stale idle resume response, even with an earlier busy signal', async (t) => {
  const f = fixture(t)
  f.event('thread/status/changed', { status: { type: 'active' } })
  f.client.wait = Promise.withResolvers()
  await f.assign()
  assert.deepEqual(f.calls, ['thread/resume'])
  f.start()
  f.client.wait.resolve()
  await flush()
  f.blocked()
  // An explicit retry with a fresh idle response can recover a missed end event.
  await f.resume()
  assert.deepEqual(f.calls, ['thread/resume', 'thread/resume', 'turn/start'])
})

test('activity during checkout blocks peer delivery before charging or acknowledging', async (t) => {
  const f = fixture(t)
  const checkout = Promise.withResolvers()
  f.c.observeCheckout = () => checkout.promise
  await f.act('message', { to: f.w.id, text: 'Private note', kind: 'message' })
  assert.ok(f.c.loaded.has(f.w.codex))
  f.event('thread/status/changed', { status: { type: 'active', activeFlags: ['waitingOnApproval'] } })
  checkout.resolve({ dirty: false })
  await flush()
  assert.deepEqual(f.calls, ['thread/resume'])
  const [message] = f.p.messages
  assert.equal(message.state, 'sent')
  assert.equal(message.receivedAt, undefined)
  assert.ok(message.failed)
  assert.equal(f.view().usage.workers[0].turns, 0)
  f.event('thread/status/changed', { status: { type: 'idle' } })
  await f.act('resolve', { id: f.p.issues[0].id, answer: 'Resume' })
  assert.equal(message.state, 'received')
  assert.equal(f.w.chat.length, 1)
  assert.deepEqual(f.calls, ['thread/resume', 'thread/resume', 'turn/start'])
})

test('import checks metadata, latest history and activity arriving during history hydration', async (t) => {
  const f = fixture(t)
  const add = () => f.act('worker', { name: 'Bob', role: 'Review', importId: 'other' })
  f.client.status = 'active'
  await assert.rejects(add(), /busy/i)
  f.client.status = 'idle'
  f.client.history = async () => [{ id: 'new', status: 'inProgress', items: [] }]
  await assert.rejects(add(), /busy/i)
  f.client.history = async () => {
    f.start('new', 'other')
    return []
  }
  await assert.rejects(add(), /busy/i)
  assert.equal(f.p.workers.length, 1)
  assert.equal(f.c.loaded.has('other'), false)
  assert.deepEqual(f.calls, ['thread/read', 'thread/read', 'thread/read'])
})

test('external writer rejection and active resume never fall through to turn/start', async (t) => {
  const f = fixture(t)
  f.client.error = new Error('thread remote already has an active writer')
  await f.assign()
  f.blocked(/active writer.*close the other Codex session/i)
  delete f.client.error
  f.client.status = 'active'
  await f.resume()
  f.blocked()
  f.client.status = 'idle'
  await f.resume()
  assert.deepEqual(f.calls, ['thread/resume', 'thread/resume', 'thread/resume', 'turn/start'])
})

test('unrelated activity and completed local turns preserve fast dispatch', async (t) => {
  const f = fixture(t)
  f.start('outside', 'other')
  await f.assign()
  f.event('thread/status/changed', { status: { type: 'active' } })
  f.start(f.w.run.turn)
  f.finish(f.w.run.turn)
  await flush()
  await f.assign()
  assert.deepEqual(f.calls, ['thread/resume', 'turn/start', 'turn/start'])
})

test('refresh of a loaded thread catches an in-progress turn without a start notification', async (t) => {
  const f = fixture(t)
  f.c.loaded.add(f.w.codex)
  f.client.history = async () => [{ id: 'outside', status: 'inProgress', items: [] }]
  await f.act('sync', { id: f.w.id })
  await f.assign()
  f.blocked()
})

test('a new connection must rebind and can clear stale activity without replaying work', async (t) => {
  const f = fixture(t)
  f.c.loaded.add(f.w.codex)
  f.start()
  f.client.emit('offline', 'Lost session')
  f.client.emit('ready')
  await f.assign()
  assert.deepEqual(f.calls, ['thread/resume', 'turn/start'])
})

test('a duplicate binding in another project cannot dispatch into the shared remote ID', async (t) => {
  const f = fixture(t)
  f.c.loaded.add(f.w.codex)
  const other = makeProject('B', temporaryRepository(t), 'main')
  other.workers.push({ id: 'B', name: 'Ben', codex: f.w.codex, chat: [] })
  f.c.projects.push(other)
  await f.assign()
  f.blocked(/multiple agents/)
  assert.deepEqual(f.calls, [])
})

test('full fork racing an import never caches or registers a second owner', async (t) => {
  const f = fixture(t)
  const named = Promise.withResolvers()
  const rpc = f.client.rpc.bind(f.client)
  f.client.rpc = async (method, params) => {
    if (method === 'thread/fork') return { thread: { id: 'child', status: { type: 'idle' } } }
    if (method === 'thread/name/set') return named.promise
    return rpc(method, params)
  }
  const fork = f.act('worker', { name: 'New', role: 'Reviewer', fork: f.w.id })
  await flush()
  const imported = await f.act('worker', { name: 'Imported', role: 'Review', importId: 'child' })
  named.resolve({})
  await assert.rejects(fork, /already been added/)
  assert.equal(f.p.workers.length, 2)
  assert.equal(f.p.workers[1].id, imported)
  assert.equal(f.c.loaded.has('child'), false)
})

test('restart preserves the decision to retry, and an unverified response cannot clear fresh activity', async (t) => {
  const f = fixture(t)
  f.client.status = 'active'
  await f.assign()
  f.blocked()
  f.client.status = 'notLoaded'
  await f.resume()
  f.blocked()
  f.client.removeAllListeners()
  const relay = new Coordinator(f.c.store, f.client, undefined, { observeCheckout: () => ({ dirty: false }) })
  f.client.status = 'idle'
  f.client.emit('ready')
  await flush()
  assert.deepEqual(f.calls, ['thread/resume', 'thread/resume'])
  const p = relay.snapshot().projects.find((p) => p.id === f.p.id)
  const [task] = p.tasks
  assert.equal(task.status, 'failed')
  assert.equal(p.usage.workers[0].turns, 0)
  const retry = {
    project: p.id,
    type: 'resume',
    key: id(),
    id: task.id,
    expectedAssignmentVersion: task.assignmentVersion,
    expectedAttemptId: task.attempts.at(-1).id,
  }
  await relay.action(retry)
  await relay.action(retry)
  await flush()
  assert.deepEqual(f.calls, ['thread/resume', 'thread/resume', 'thread/resume', 'turn/start'])
})

test('stale crash history on an unloaded import still permits a verified idle resume', async (t) => {
  const f = fixture(t)
  f.client.status = 'notLoaded'
  f.client.history = async () => [{ id: 'old', status: 'inProgress', items: [] }]
  const worker = await f.act('worker', { name: 'New', role: 'Review', importId: 'other' })
  f.client.status = 'idle'
  await f.act('task', { title: 'Recover', worker })
  assert.deepEqual(f.calls, ['thread/read', 'thread/resume', 'turn/start'])
})
