import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject, id } from '../server/store.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  for (const name of ['API', 'Web', 'QA']) {
    const p = makeProject(name, '/tmp/' + name, 'main')
    p.workers = ['One', 'Two', 'Three'].map((n) => ({
      id: n,
      name: n,
      role: 'Test',
      chat: [],
    }))
    db.save(p)
  }
  const starts = [],
    steers = []
  function boot() {
    const client = new EventEmitter()
    client.online = false
    client.signedIn = true
    client.rpc = async (method, args) => {
      if (method === 'turn/steer') steers.push(args)
      if (method !== 'turn/start') return {}
      starts.push(args.threadId)
      return { turn: { id: id() } }
    }
    const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async (p, w) => {
      w.codex ??= p.name + '/' + w.name
    }
    return c
  }
  const c = boot()
  const act = (p, type, data) => c.action({ project: p.id, type, key: id(), ...data })
  const cap = (limit) =>
    act(c.projects[0], 'workspaceCapacity', {
      limit,
      expectedRevision: c.snapshot().workspaceCapacity.revision,
    })
  const queue = (p, worker = 'One', extra) => act(p, 'task', { worker, title: 'Ship ' + p.name, ...extra })
  const finish = async (p, w = p.workers[0]) => {
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  const ready = async (coordinator = c) => {
    coordinator.client.online = true
    coordinator.client.emit('ready')
    await flush()
  }
  return { c, db, boot, ready, starts, steers, act, cap, queue, finish }
}

test('the workspace fills in project rounds, then offers released slots to the next project', async (t) => {
  const { c, ready, starts, steers, act, cap, queue, finish } = fixture(t)
  const [a, b, d] = c.projects
  await cap(2)
  await queue(a)
  await queue(a, 'Two')
  await queue(b)
  const waiting = await queue(d)
  await ready()
  assert.deepEqual(starts, ['API/One', 'Web/One'])
  const view = c.snapshot()
  assert.deepEqual(view.workspaceCapacity, { limit: 2, revision: 1, occupied: 2, connecting: 0 })
  assert.deepEqual(view.projects[2].usage.waits, [
    {
      worker: 'One',
      kind: 'capacity',
      workspace: true,
      reason: 'Waiting for a workspace turn slot.',
      task: waiting,
      root: 'task:' + waiting,
    },
  ])
  assert.equal(view.projects[2].issues.length, 0)
  assert.equal(view.projects[2].usage.workers[0].turns, 0)
  await act(a, 'chat', { worker: 'One', text: 'Use a local fixture' })
  assert.equal(steers.length, 1)
  await finish(b)
  assert.deepEqual(starts, ['API/One', 'Web/One', 'QA/One'])
  assert.deepEqual(c.snapshot().projects[2].usage.waits, [])
  await finish(a)
  assert.deepEqual(starts, ['API/One', 'Web/One', 'QA/One', 'API/Two'])
  await cap(1)
  assert.equal(c.snapshot().workspaceCapacity.occupied, 2)
  await queue(b, 'Two')
  await finish(d)
  assert.equal(starts.length, 4)
  await finish(a, a.workers[1])
  assert.equal(starts.at(-1), 'Web/Two')
})

test('a lower limit during concurrent binds charges only the first submission, then releases on failure', async (t) => {
  const { c, cap, ready, queue, starts } = fixture(t)
  const [a, b, d] = c.projects
  const gates = new Map()
  const bind = c.bind
  c.bind = async (p, w) => {
    await bind(p, w)
    if (!gates.has(p.id)) await new Promise((resolve) => gates.set(p.id, resolve))
  }
  await queue(a)
  await queue(b)
  await queue(d)
  await ready()
  assert.equal(c.snapshot().workspaceCapacity.connecting, 3)
  await cap(1)
  for (const resolve of gates.values()) resolve()
  await flush()
  assert.deepEqual(starts, ['API/One'])
  assert.deepEqual(c.snapshot().workspaceCapacity, { limit: 1, revision: 1, occupied: 1, connecting: 0 })
  assert.equal(c.snapshot().projects[1].usage.workers[0].turns, 0)
  c.fail(a, a.workers[0], 'failed first turn')
  await flush()
  assert.deepEqual(starts, ['API/One', 'Web/One'])
  await cap(0)
  await flush()
  assert.deepEqual(starts, ['API/One', 'Web/One', 'QA/One'])
  assert.equal(c.snapshot().workspaceCapacity.limit, 0)
})

test('workspace waits follow eligible tasks and deliveries without hiding other gates', async (t) => {
  const { c, act, cap, ready, queue, starts, finish } = fixture(t)
  const [a, b, d] = c.projects
  await cap(1)
  await act(a, 'usageLimits', { concurrent: 1, turns: 0, peer: 0 })
  await queue(a)
  await queue(a, 'Two')
  const first = await queue(b)
  await queue(b, 'Two', { deps: [first] })
  const message = await act(d, 'message', { to: 'One', kind: 'handoff', text: 'Review these changes' })
  await ready()
  const waits = () => c.snapshot().projects.map((p) => p.usage.waits)
  assert.equal(waits()[0][0].workspace, undefined)
  assert.equal(waits()[0][0].kind, 'capacity')
  assert.deepEqual(
    waits()[1].map((w) => w.task),
    [first],
  )
  assert.equal(waits()[2][0].message, message)
  await act(b, 'pause', { paused: true, expectedRevision: 0 })
  assert.equal(waits()[1].length, 0)
  await finish(a)
  assert.deepEqual(starts, ['API/One', 'QA/One'])
  await act(b, 'pause', { paused: false, expectedRevision: 1 })
  assert.equal(waits()[1].length, 1)
  c.client.online = false
  assert.equal(waits()[1].length, 0)
})

test('limit changes are durable, versioned and idempotent across a coordinator restart', async (t) => {
  const { c, db, boot, cap, queue, starts, ready } = fixture(t)
  const a = { key: id(), type: 'workspaceCapacity', limit: 1, expectedRevision: 0 }
  assert.equal(await c.action(a), 1)
  const [api, web] = c.projects
  await queue(api)
  await queue(web)
  await ready()
  const write = t.mock.method(db, 'saveCapacity', () => {
    throw new Error('disk full')
  })
  await assert.rejects(cap(0), /disk full/)
  assert.equal(c.snapshot().workspaceCapacity.limit, 1)
  assert.equal(starts.length, 1)
  write.mock.restore()
  const restarted = boot()
  assert.equal(restarted.snapshot().workspaceCapacity.limit, 1)
  assert.equal(await restarted.action(a), 1)
  await assert.rejects(restarted.action({ ...a, limit: 2 }), /earlier workspace/)
  await assert.rejects(restarted.action({ ...a, key: id(), limit: 0 }), /limit changed/)
  for (const limit of [undefined, '0', null, -1, 1.25, 51]) {
    await assert.rejects(restarted.action({ ...a, key: id(), expectedRevision: 1, limit }), /0 to 50/)
  }
  assert.equal(await restarted.action({ ...a, key: id(), expectedRevision: 1, limit: 2 }), 2)
  assert.equal(await restarted.action(a), 1)
  assert.equal(restarted.snapshot().workspaceCapacity.limit, 2)
  await ready(restarted)
  assert.deepEqual(starts, ['API/One', 'Web/One'])
  assert.equal(restarted.projects.find((p) => p.id === api.id).tasks[0].status, 'interrupted')
})
