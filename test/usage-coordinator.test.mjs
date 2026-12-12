import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

// Exercise the real pump and persistence layer without checking out a
// repository, launching Codex or writing a user's database.
function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Usage', '/fixture', 'main')
  project.workers = ['Lead', 'Web', 'API'].map((name, i) => ({
    id: name,
    name,
    role: name,
    lead: i === 0,
    chat: [],
  }))
  db.save(project)
  const client = new EventEmitter()
  client.online = client.signedIn = true
  const turns = [],
    steering = []
  client.rpc = async (method, args) => {
    if (method === 'turn/steer') steering.push(args)
    if (method !== 'turn/start') return {}
    const turn = { id: id() }
    turns.push(args.threadId)
    // Codex can send updates before the turn/start response is processed.
    const packet = {
      method: 'thread/tokenUsage/updated',
      params: {
        threadId: args.threadId,
        turnId: turn.id,
        tokenUsage: { total: { totalTokens: turns.length * 7 }, last: { totalTokens: 7 } },
      },
    }
    client.emit('event', packet)
    client.emit('event', packet)
    return { turn }
  }
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async (_, worker) => {
    worker.codex ??= 'thread-' + worker.id
  }
  const p = c.projects[0]
  const act = (type, data) => c.action({ type, project: p.id, key: id(), ...data })
  const view = () => c.snapshot().projects[0]
  const finish = async (worker) => {
    await c.finish(p, worker, { id: worker.run.turn, status: 'completed' })
    await flush()
  }
  return { c, p, act, view, finish, turns, steering }
}

test('the pump releases capacity automatically but waits for one explicit decision on a delegated budget', async (t) => {
  const { c, p, act, view, finish, turns, steering } = fixture(t)
  const [lead, web, api] = p.workers
  await act('usageLimits', { concurrent: 1, turns: 2, peer: 0 })
  const parent = await act('task', { worker: lead.id, title: 'Plan and delegate' })
  await flush()
  for (const worker of [web, api]) {
    c.agent(p, lead, 'relay_delegate', { goal: 'Implement ' + worker.name, to: worker.name })
  }
  await act('chat', { worker: lead.id, text: 'Keep the existing interface.' })
  assert.equal(steering.length, 1)
  assert.deepEqual(turns, ['thread-Lead'])
  assert.deepEqual(
    view().usage.waits.map((x) => x.kind),
    ['capacity', 'capacity'],
  )
  assert.equal(view().issues.length, 0)
  assert.equal(view().usage.workers[0].tokens, 7)
  await finish(lead)
  assert.deepEqual(turns, ['thread-Lead', 'thread-Web'])
  assert.equal(view().usage.waits[0].kind, 'turns')
  await finish(web)
  c.pump(p)
  c.pump(p)
  const snapshot = view()
  assert.equal(snapshot.issues.length, 1)
  assert.equal(snapshot.issues[0].kind, 'budget')
  assert.equal(p.issues.length, 0)
  assert.equal(p.tasks[2].status, 'queued')
  assert.equal(p.events.filter((e) => e.kind === 'warning').length, 1)
  const [budget] = snapshot.usage.roots
  assert.equal(budget.task, parent)
  assert.equal(budget.total, 2)
  const renew = { key: id(), root: budget.root, total: budget.total }
  await act('usageRenew', renew)
  await act('usageRenew', renew)
  await flush()
  assert.equal(turns.length, 3)
  assert.deepEqual(view().issues, [])
  await finish(api)
  await finish(lead)
  assert.deepEqual(turns, ['thread-Lead', 'thread-Web', 'thread-API', 'thread-Lead'])
  assert.equal(view().usage.roots[0].turns, 2)
  assert.equal(view().usage.roots[0].total, 4)
  assert.equal(p.tasks[0].status, 'completed')
})

test('queued peer ping-pong stops without marking a message delivered, then restarts once', async (t) => {
  const { c, p, act, view, finish, turns } = fixture(t)
  const [lead, web] = p.workers
  await act('usageLimits', { concurrent: 1, turns: 0, peer: 1 })
  await act('task', { worker: lead.id, title: 'Coordinate' })
  await flush()
  c.post(p, { kind: 'message', to: web.id, text: 'Review this.' }, lead.id)
  await finish(lead)
  c.post(p, { kind: 'message', to: lead.id, text: 'Review this again.' }, web.id)
  await finish(web)
  const [pending, delivered] = p.messages
  assert.equal(delivered.state, 'received')
  assert.equal(pending.state, 'sent')
  assert.equal(pending.attempt, undefined)
  assert.equal(view().usage.waits[0].kind, 'peer')
  assert.equal(view().usage.roots[0].peer, 1)
  await act('pause', { paused: true })
  await act('usageLimits', { expectedRevision: view().usage.limitRevision, concurrent: 1, turns: 0, peer: 2 })
  assert.equal(view().issues.length, 0)
  assert.equal(turns.length, 2)
  await act('pause', { paused: false })
  await flush()
  assert.equal(pending.state, 'received')
  assert.deepEqual(turns, ['thread-Lead', 'thread-Web', 'thread-Lead'])
  assert.equal(view().usage.roots[0].peer, 2)
})

test('an unsuccessful bind frees a slot for unrelated work without charging an initiation', async (t) => {
  const { c, p, act, view, turns } = fixture(t)
  await act('pause', { paused: true })
  await act('usageLimits', { concurrent: 1, turns: 1, peer: 0 })
  for (const worker of ['Lead', 'Web']) await act('task', { worker, title: 'Check ' + worker })
  const bind = c.bind
  c.bind = async (p, w) => {
    if (w.id === 'Lead') throw new Error('Connection failed')
    await bind(p, w)
  }
  await act('pause', { paused: false })
  await flush()
  assert.deepEqual(turns, ['thread-Web'])
  assert.equal(p.tasks[0].status, 'failed')
  assert.deepEqual(
    view().usage.workers.map((w) => w.turns),
    [0, 1, 0],
  )
  assert.deepEqual(view().usage.waits, [])
})

test('the Orbit question retains its simulated slot and Reset demo clears limits and usage', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const c = new Coordinator(db, new EventEmitter())
  const act = (type, data) => c.action({ type, project: 'demo', key: id(), ...data })
  const view = () => c.snapshot().projects[0]
  const [question] = view().issues
  await act('usageLimits', { concurrent: 4, turns: 2, peer: 1 })
  assert.equal(view().usage.workers.filter((w) => w.active).length, 4)
  await act('resolve', { id: question.id, answer: '15 minutes' })
  assert.equal(view().usage.workers.filter((w) => w.active).length, 4)
  assert.equal(view().usage.roots.length, 0)
  await act('complete', { id: question.task })
  assert.equal(view().usage.roots[0].total, 1)
  assert.equal(view().usage.workers.find((w) => w.worker === 'Pip').turns, 1)
  await act('reset')
  const restored = new Coordinator(db, new EventEmitter()).snapshot().projects[0]
  assert.deepEqual(restored.usage.limits, { concurrent: 0, peer: 0, turns: 0 })
  assert.deepEqual(restored.usage.roots, [])
  assert.ok(restored.usage.workers.every((w) => w.turns === 0 && w.tokens === undefined))
})

test('retry counters survive restart and stay bound to the confirmed turn in each project', async (t) => {
  const { c, p, act, view, finish } = fixture(t)
  const lead = p.workers[0]
  const other = makeProject('Other', '/other', 'main')
  other.workers = [{ ...lead, chat: [], codex: 'other-thread' }]
  c.projects.push(other)
  const packet = (threadId, turnId, total, last) => ({
    method: 'thread/tokenUsage/updated',
    params: { threadId, turnId, tokenUsage: { total: { totalTokens: total }, last: { totalTokens: last } } },
  })
  c.client.rpc = async (method, { threadId }) => {
    if (method !== 'turn/start') return {}
    const turn = { id: id() }
    const total = threadId === 'other-thread' ? 40 : 90
    // Both initial readings can arrive before the start response.
    for (let n = 0; n < 2; n++) c.client.emit('event', packet(threadId, turn.id, total, total))
    return { turn }
  }
  const plan = {
    missionId: 'same',
    goal: 'Ship',
    steps: [{ id: 'write', worker: lead.id, title: 'Write', deps: [] }],
  }
  await act('launchMission', plan)
  await c.action({ type: 'launchMission', key: id(), project: other.id, ...plan })
  await flush()
  const first = lead.run
  await c.finish(p, lead, { id: first.turn, status: 'interrupted' })
  await act('resume', { id: first.task })
  await flush()
  c.onEvent(packet(lead.codex, first.turn, 99999, 99999))
  const retry = view().usage.workers[0]
  assert.deepEqual([retry.turns, retry.tokens, retry.partial], [2, 90, true])
  const late = packet(lead.codex, lead.run.turn, 10100, 10)
  await finish(lead)
  await c.finish(other, other.workers[0], { id: other.workers[0].run.turn, status: 'completed' })
  const restored = new Coordinator(c.store, new EventEmitter())
  restored.onEvent(late)
  restored.onEvent(late)
  const usage = (project) => restored.snapshot().projects.find((x) => x.id === project.id).usage
  const counts = (project) => {
    const { workers, roots } = usage(project)
    return [workers[0].turns, workers[0].tokens, workers[0].partial, roots[0].total]
  }
  assert.deepEqual(counts(p), [2, 10100, false, 2])
  assert.deepEqual(counts(other), [1, 40, false, 1])
})

test('a paused bind yields the slot and rechecks it on a fast resume', async (t) => {
  const { c, p, act, view, finish, turns } = fixture(t)
  const [lead, web] = p.workers
  const gate = Promise.withResolvers()
  const bind = c.bind
  c.bind = async (p, w) => {
    if (w === lead) await gate.promise
    return bind(p, w)
  }
  await act('usageLimits', { concurrent: 1, turns: 0, peer: 0 })
  await act('task', { worker: lead.id, title: 'Connecting' })
  await act('task', { worker: web.id, title: 'Independent work' })
  assert.equal(view().usage.waits[0].kind, 'capacity')
  await act('pauseWorker', { worker: lead.id, paused: true, expectedRevision: 0 })
  await flush()
  assert.deepEqual(turns, ['thread-Web'])
  assert.deepEqual(
    view()
      .usage.workers.filter((w) => w.active)
      .map((w) => w.worker),
    [web.id],
  )

  // Resume before bind completes. The original reservation cannot displace Web.
  await act('pauseWorker', { worker: lead.id, paused: false, expectedRevision: 1 })
  assert.equal(view().usage.workers[0].active, false)
  gate.resolve()
  await flush()
  assert.deepEqual(turns, ['thread-Web'])
  assert.equal(view().usage.workers[0].turns, 0)
  assert.equal(view().usage.waits[0].worker, lead.id)
  await finish(web)
  assert.deepEqual(turns, ['thread-Web', 'thread-Lead'])
})

test('a paused turn already submitted keeps its slot before confirmation', async (t) => {
  const { c, p, act, view, finish, turns } = fixture(t)
  const [lead, web] = p.workers
  const gate = Promise.withResolvers()
  const rpc = c.client.rpc
  c.client.rpc = async (method, args) => {
    const result = await rpc(method, args)
    if (method === 'turn/start') await gate.promise
    return result
  }
  await act('usageLimits', { concurrent: 1, turns: 0, peer: 0 })
  await act('task', { worker: lead.id, title: 'Submitted' })
  await flush()
  assert.deepEqual(turns, ['thread-Lead'])
  assert.equal(lead.run.turn, undefined)
  await act('pauseWorker', { worker: lead.id, paused: true, expectedRevision: 0 })
  await act('task', { worker: web.id, title: 'Independent work' })
  await flush()
  assert.deepEqual(turns, ['thread-Lead'])
  assert.equal(view().usage.waits[0].kind, 'capacity')
  gate.resolve()
  await flush()
  assert.deepEqual(turns, ['thread-Lead'])
  await finish(lead)
  assert.deepEqual(turns, ['thread-Lead', 'thread-Web'])
})

test('a paused reservation does not discard the completed turn’s last token update', async (t) => {
  const { c, p, act, finish, turns } = fixture(t)
  const [lead] = p.workers
  await act('task', { worker: lead.id, title: 'First turn' })
  await flush()
  const turnId = lead.run.turn
  await finish(lead)
  const gate = Promise.withResolvers()
  c.bind = () => gate.promise
  await act('task', { worker: lead.id, title: 'Waiting for a connection' })
  await act('pauseWorker', { worker: lead.id, paused: true, expectedRevision: 0 })
  const late = (turnId, total) =>
    c.client.emit('event', {
      method: 'thread/tokenUsage/updated',
      params: {
        threadId: lead.codex,
        turnId,
        tokenUsage: { total: { totalTokens: total }, last: { totalTokens: 6 } },
      },
    })
  late(id(), 100)
  late(turnId, 13)
  late(turnId, 13)
  gate.resolve()
  await flush()
  assert.deepEqual(turns, ['thread-Lead'])
  const restored = new Coordinator(c.store, new EventEmitter())
  const [worker] = restored.snapshot().projects[0].usage.workers
  assert.deepEqual([worker.turns, worker.tokens, worker.partial], [1, 13, false])
})

test('a withdrawn hold cannot suppress a later warning on the same budget', async (t) => {
  const { c, p, act, view, finish, turns } = fixture(t)
  const [lead, web, api] = p.workers
  await act('usageLimits', { concurrent: 0, turns: 1, peer: 0 })
  const task = await act('task', { worker: lead.id, title: 'Plan' })
  await flush()
  await finish(lead)
  const handoff = (to) => act('message', { from: lead.id, to, kind: 'handoff', text: 'Review', task })
  const first = await handoff(web.id)
  const [{ withdrawalVersion }] = view().messages
  const request = { key: id(), id: first, expectedVersion: withdrawalVersion }
  await act('pauseWorker', { worker: web.id, paused: true, expectedRevision: 0 })
  await act('withdrawMessage', request)
  await act('withdrawMessage', request)
  assert.deepEqual(view().usage.waits, [])
  await assert.rejects(act('usageRenew', { root: 'task:' + task, total: 1 }), /budget has changed/)

  const second = await handoff(api.id)
  await handoff(web.id)
  await act('pauseWorker', { worker: web.id, paused: false, expectedRevision: 1 })
  const warnings = c.store.history(p).filter((e) => e.usage?.action === 'hold')
  assert.deepEqual(
    warnings.map((e) => e.ref),
    [second, first],
  )
  assert.equal(view().usage.waits.length, 2)
  assert.equal(view().issues.filter((i) => i.kind === 'budget').length, 1)
  assert.deepEqual(turns, ['thread-Lead'])
})
