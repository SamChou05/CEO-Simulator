import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

async function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  for (const name of ['API', 'Web']) {
    const p = makeProject(name, '/fixtures/' + name, 'main')
    p.workers = ['First', 'Owner', 'Peer'].map((id) => ({ id, name: id, role: 'Developer', chat: [] }))
    db.save(p)
  }
  const starts = [],
    answers = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    answer: (key, result) => answers.push({ key, result }),
    async rpc(method, params) {
      if (method !== 'turn/start') return {}
      starts.push(params.threadId)
      return { turn: { id: id() } }
    },
  })
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async (p, w) => {
    w.codex = p.name + '/' + w.name
  }
  const [api, web] = c.projects
  const act = (project, type, data) => c.action({ project: project.id, type, key: id(), ...data })
  await act(api, 'workspaceCapacity', { limit: 1, expectedRevision: 0 })
  const queue = async (p, worker = 'First', options = {}) => {
    const task = await act(p, 'task', { worker, title: 'Update ' + p.name, ...options })
    await flush()
    return task
  }
  const finish = async (p, w = p.workers[0]) => {
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  const view = (p) => c.snapshot().projects.find((x) => x.id === p.id)
  const slots = () => c.snapshot().workspaceCapacity
  return { c, db, client, starts, answers, api, web, act, queue, finish, view, slots }
}

test('a continuous backlog cannot starve a teammate question or the assignment its answer resumes', async (t) => {
  const { c, api, web, act, queue, finish, starts, view } = await fixture(t)
  const [first, owner, peer] = api.workers
  const original = await queue(api, owner.id)
  const question = c.post(api, { kind: 'question', to: peer.id, text: 'Which route?' }, owner.id)
  const queued = await queue(api)
  const later = await queue(api)
  await queue(web)
  await finish(api, owner)
  assert.deepEqual(starts, ['API/Owner', 'Web/First'])
  assert.ok(view(api).usage.waits.some((w) => w.message === question && w.workspace))
  await finish(web)
  assert.equal(peer.run?.delivery, question)
  assert.equal(api.messages[0].state, 'received')
  const reply = c.post(api, { kind: 'message', to: owner.id, text: 'Use /v2', replyTo: question }, peer.id)
  const waiting = () => view(api).usage.waits.find((w) => w.worker === owner.id)
  assert.equal(waiting().task, original)
  assert.equal(waiting().message, reply)
  await act(api, 'pauseWorker', { worker: owner.id, paused: true, expectedRevision: 0 })
  assert.equal(waiting(), undefined)
  await finish(api, peer)
  assert.equal(first.run.task, queued)
  await act(api, 'pauseWorker', { worker: owner.id, paused: false, expectedRevision: 1 })
  assert.equal(waiting().workspace, true)
  await finish(api, first)
  assert.equal(owner.run.task, original)
  assert.equal(owner.run.delivery, reply)
  assert.equal(api.messages[0].state, 'received')
  assert.equal(waiting(), undefined)
  await finish(api, owner)
  assert.equal(first.run.task, later)
  assert.deepEqual(starts, ['API/Owner', 'Web/First', 'API/Peer', 'API/First', 'API/Owner', 'API/First'])
})

test('permission keeps the slot; a completed turn awaiting review releases it', async (t) => {
  const { api, web, client, act, queue, finish, starts, answers, view, slots } = await fixture(t)
  await queue(api, 'First', { review: true })
  const [w] = api.workers
  client.emit('request', {
    id: 'approval',
    method: 'item/fileChange/requestApproval',
    params: { threadId: w.codex, turnId: w.run.turn, itemId: 'patch' },
  })
  await queue(api)
  const message = await act(api, 'message', { kind: 'handoff', to: w.id, text: 'Also check the docs.' })
  assert.equal(api.messages[0].state, 'sent')
  const next = await queue(web)
  assert.equal(api.issues[0].kind, 'permission')
  assert.equal(slots().occupied, 1)
  assert.deepEqual(view(api).usage.waits, [])
  assert.equal(view(web).usage.waits[0].task, next)
  assert.deepEqual(answers, [])
  await act(api, 'resolve', { id: api.issues[0].id, answer: 'Decline' })
  await flush()
  assert.deepEqual(answers, [{ key: 'approval', result: { decision: 'decline' } }])
  assert.equal(api.messages[0].id, message)
  assert.equal(api.messages[0].state, 'received')
  assert.deepEqual(starts, ['API/First'])
  await finish(api)
  assert.equal(api.issues[0].kind, 'review')
  assert.deepEqual(starts, ['API/First', 'Web/First'])
  assert.deepEqual(view(api).usage.waits, [])
  await finish(web)
  assert.equal(slots().occupied, 0)
})

test('a failed pre-dispatch write releases a reservation without spending or resending', async (t) => {
  const { c, db, api, web, act, queue, finish, starts, view, slots } = await fixture(t)
  const gate = Promise.withResolvers()
  const bind = c.bind
  c.bind = async (p, w) => {
    await bind(p, w)
    if (p === api) await gate.promise
  }
  await queue(api)
  await queue(web)
  assert.equal(slots().connecting, 1)
  const save = db.save.bind(db)
  const disk = t.mock.method(db, 'save', (p, ...rest) => {
    if (p.id === api.id) throw new Error('Disk unavailable')
    return save(p, ...rest)
  })
  gate.resolve()
  await flush()
  assert.deepEqual(starts, ['Web/First'])
  assert.equal(view(api).usage.workers[0].turns, 0)
  assert.equal(api.issues[0].kind, 'failed')
  const hold = view(api).storageHold
  assert.ok(hold)
  assert.deepEqual(view(api).usage.waits, [])
  disk.mock.restore()
  await act(api, 'retryStorage', { id: hold.id })
  await finish(web)
  assert.deepEqual(starts, ['Web/First'])
  assert.equal(slots().occupied, 0)
})

test('an unanswered turn/start counts as submitted, even through a paused queue or receipt outage', async (t) => {
  const { client, db, api, web, act, queue, finish, starts, view, slots } = await fixture(t)
  const ack = Promise.withResolvers()
  const rpc = client.rpc
  client.rpc = async (method, params) => {
    const result = await rpc(method, params)
    if (method === 'turn/start' && params.threadId === 'API/First') await ack.promise
    return result
  }
  await queue(api)
  await queue(api, 'Owner')
  await queue(web)
  await act(api, 'pause', { paused: true, expectedRevision: 0 })
  assert.equal(slots().occupied, 1)
  assert.equal(slots().connecting, 0)
  assert.deepEqual(starts, ['API/First'])
  const save = t.mock.method(
    db,
    'save',
    () => {
      throw new Error('Disk unavailable')
    },
    { times: 1 },
  )
  ack.resolve()
  await flush()
  save.mock.restore()
  const hold = view(api).storageHold
  assert.ok(hold)
  assert.equal(slots().occupied, 1)
  await finish(api)
  assert.deepEqual(starts, ['API/First', 'Web/First'])
  await act(api, 'retryStorage', { id: hold.id })
  await finish(web)
  assert.equal(slots().occupied, 0)
  await act(api, 'pause', { paused: false, expectedRevision: 1 })
  await flush()
  assert.deepEqual(starts, ['API/First', 'Web/First', 'API/Owner'])
  assert.equal(view(api).usage.workers[0].turns, 1)
})
