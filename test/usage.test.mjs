import assert from 'node:assert/strict'
import test from 'node:test'
import { id, makeProject, Store } from '../server/store.mjs'
import {
  tagUsageMessage,
  usageAction,
  usageEnded,
  usageEvent,
  usageGate,
  usageSnapshot,
  usageStarted,
} from '../server/usage/index.mjs'

function project() {
  const p = makeProject('Example', null, 'main')
  p.workers = ['lead', 'dev', 'qa', 'other'].map((name) => ({
    id: name,
    name,
    codex: 'thread-' + name,
    chat: [],
  }))
  p.tasks = p.workers.map(({ id }, i) => ({
    id: 'task-' + id,
    worker: id,
    parent: [undefined, 'task-lead', 'task-dev', undefined][i],
    status: 'queued',
    deps: [],
  }))
  return p
}

const limits = (p, values) =>
  usageAction(p, { type: 'usageLimits', concurrent: 0, turns: 0, peer: 0, ...values })

function message(p, from, to, extra = {}) {
  const m = { id: id(), kind: 'message', state: 'sent', from, to, ...extra }
  tagUsageMessage(p, m)
  p.messages.unshift(m)
  return m
}

// Match the coordinator's synchronous reservation, then initiate after
// connection and Git checks. No test calls Codex or opens a user workspace.
function reserve(p, w, t, m) {
  assert.equal(usageGate(p, w, t, m), undefined)
  w.run = { key: id(), task: t?.id, delivery: m?.id }
  if (t) t.status = 'working'
  if (m) m.attempt = w.run.key
}

function start(p, w, t, m, now = 100) {
  reserve(p, w, t, m)
  assert.equal(usageStarted(p, w, { now }), true)
  w.run.turn = id()
  if (m) m.state = 'received'
}

function end(p, w, now = 600) {
  // Coordinator.finish marks observed terminal events before closing the meter.
  w.run.finishing = true
  assert.equal(usageEnded(p, w, now), true)
  assert.equal(usageEnded(p, w, now), false)
  const task = p.tasks.find((t) => t.id === w.run.task)
  if (task) task.status = 'completed'
  w.run = null
}

function tokens(w, total, last = total, turnId = w.run.turn) {
  return {
    method: 'thread/tokenUsage/updated',
    params: {
      threadId: w.codex,
      turnId,
      tokenUsage: { total: { totalTokens: total }, last: { totalTokens: last } },
    },
  }
}

test('legacy projects stay unlimited without backfilling chat, events or unverified attempts', () => {
  const p = project()
  p.workers[0].chat.push({ role: 'agent', text: 'An older reply.' })
  p.tasks[0].attempts = [{ id: id(), status: 'failed' }]
  const original = structuredClone(p)
  for (let i = 0; i < p.workers.length; i++) {
    assert.equal(usageGate(p, p.workers[i], p.tasks[i]), undefined)
  }
  const snapshot = usageSnapshot(p)
  assert.deepEqual(snapshot.limits, { concurrent: 0, turns: 0, peer: 0 })
  assert.equal(snapshot.since, undefined)
  assert.ok(snapshot.workers.every((w) => !w.active && !w.turns && w.tokens === undefined))
  assert.deepEqual(p, original)
  p.workers.forEach((w, i) => start(p, w, p.tasks[i]))
  assert.equal(usageSnapshot(p).workers.filter((w) => w.active).length, 4)
  limits(p, { concurrent: 1 })
  assert.ok(p.workers.every((w) => w.run?.turn))
})

test('capacity covers in-flight bindings, preserves queues and frees slots on preflight failure', () => {
  const p = project()
  const [lead, dev] = p.workers
  const [parent, child] = p.tasks
  limits(p, { concurrent: 1 })
  reserve(p, lead, parent)
  const delivery = message(p, 'other', 'dev', { task: 'task-other' })
  const queue = structuredClone([p.tasks, p.messages, p.issues])
  const wait = usageGate(p, dev, undefined, delivery)
  assert.equal(wait.kind, 'capacity')
  assert.equal(wait.escalate, false)
  assert.equal(usageGate(p, dev, undefined, delivery).changed, false)
  assert.deepEqual([p.tasks, p.messages, p.issues], queue)
  assert.equal(usageSnapshot(p).waits.length, 1)
  assert.throws(() => usageAction(p, { type: 'usageRenew', root: wait.root, total: 0 }), /changed/)
  assert.equal(usageEnded(p, lead), false)
  lead.run = null
  parent.status = 'failed'
  assert.deepEqual(usageSnapshot(p).roots, [])
  assert.deepEqual(usageSnapshot(p).waits, [])
  start(p, dev, undefined, delivery)
  assert.equal(child.status, 'queued')
  assert.equal(usageSnapshot(p).workers[1].turns, 1)
})

test('shared reservations cover descendants before turn/start and become one budget escalation', () => {
  const p = project()
  const [lead, dev, qa, other] = p.workers
  const [parent, child, grandchild, unrelated] = p.tasks
  limits(p, { turns: 1 })
  reserve(p, lead, parent)
  assert.equal(usageGate(p, dev, child).kind, 'capacity')
  assert.equal(usageGate(p, qa, grandchild).kind, 'capacity')
  assert.equal(usageStarted(p, lead, { now: 10 }), true)
  assert.equal(usageStarted(p, lead), false)
  assert.equal(usageGate(p, dev, child).escalate, true)
  assert.equal(usageGate(p, qa, grandchild).escalate, false)
  assert.equal(usageGate(p, dev, child).changed, false)
  assert.ok(usageSnapshot(p).waits.every((x) => x.kind === 'turns' && x.root === 'task:task-lead'))
  start(p, other, unrelated)
  end(p, lead)
  // A lost turn/start response is still an initiation. Reassignment and a
  // continuation cannot escape the same budget.
  parent.worker = 'dev'
  parent.status = 'queued'
  assert.equal(usageGate(p, dev, parent).kind, 'turns')
  assert.equal(usageSnapshot(p).workers[0].turns, 1)
  assert.equal(usageSnapshot(p).workers[1].turns, 0)
  limits(p, { turns: 3 })
  assert.deepEqual(usageSnapshot(p).waits, [])
  start(p, dev, parent)
  start(p, qa, grandchild)
  assert.equal(usageSnapshot(p).roots.find((r) => r.task === parent.id).turns, 3)
})

test('multi-hop peer turns retain a standalone message budget across senders going idle', () => {
  const p = project()
  const [lead, dev, qa] = p.workers
  limits(p, { peer: 2 })
  const first = message(p, undefined, 'lead', { createdByUser: true })
  start(p, lead, undefined, first)
  const toDev = message(p, 'lead', 'dev')
  end(p, lead)
  start(p, dev, undefined, toDev)
  const toQA = message(p, 'dev', 'qa')
  end(p, dev)
  start(p, qa, undefined, toQA)
  const loop = message(p, 'qa', 'lead')
  end(p, qa)
  const hold = usageGate(p, lead, undefined, loop)
  assert.equal(hold.kind, 'peer')
  assert.equal(hold.escalate, true)
  assert.equal(loop.state, 'sent')
  assert.equal(loop.attempt, undefined)
  assert.equal(usageGate(p, lead, undefined, loop).escalate, false)
  const [root] = usageSnapshot(p).roots
  assert.deepEqual(root, { root: 'message:' + first.id, message: first.id, turns: 3, total: 3, peer: 2 })
  assert.equal(hold.root, root.root)
  const manual = message(p, 'qa', 'dev', { createdByUser: true })
  start(p, dev, undefined, manual)
  assert.equal(usageSnapshot(p).roots[0].peer, 0)
})

test('question replies and resumed assignments charge the original root even with a busy respondent', () => {
  const p = project()
  const [, dev, , other] = p.workers
  const [parent, child, , unrelated] = p.tasks
  limits(p, { peer: 1 })
  start(p, dev, child)
  start(p, other, unrelated)
  const question = message(p, dev.id, other.id, { kind: 'question', task: child.id })
  // Steering an active turn does not call usageStarted or consume a peer turn.
  question.attempt = other.run.key
  question.state = 'received'
  assert.equal(usageEvent(p, other, { method: 'turn/steer' }), false)
  assert.equal(usageEvent(p, other, { method: 'turn/started' }), false)
  const reply = message(p, other.id, dev.id, { replyTo: question.id, task: unrelated.id, resume: child.id })
  end(p, dev)
  child.status = 'queued'
  start(p, dev, child, reply)
  end(p, dev)
  const followUp = message(p, other.id, dev.id, { replyTo: question.id, task: unrelated.id })
  assert.equal(usageGate(p, dev, undefined, followUp).kind, 'peer')
  assert.equal(usageSnapshot(p).roots.find((r) => r.task === parent.id).turns, 2)
  assert.equal(usageSnapshot(p).roots.find((r) => r.task === unrelated.id).turns, 1)
  const user = message(p, other.id, dev.id, { createdByUser: true, task: child.id })
  assert.equal(usageGate(p, dev, undefined, user), undefined)
})

test('limits, telemetry, outstanding decisions and root-only renewal survive SQLite round trips', (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = project()
  const [lead, dev, , other] = p.workers
  const [parent, child, , unrelated] = p.tasks
  limits(p, { turns: 2, peer: 1 })
  start(p, lead, parent)
  const m = message(p, lead.id, dev.id, { task: parent.id })
  end(p, lead)
  start(p, dev, undefined, m)
  const event = tokens(dev, 304, 4)
  assert.ok(usageEvent(p, dev, event, 200))
  const blocked = message(p, dev.id, lead.id)
  end(p, dev)
  start(p, other, unrelated)
  end(p, other)
  const { root } = usageGate(p, lead, undefined, blocked)
  assert.equal(usageGate(p, dev, child).kind, 'turns')
  db.save(p)
  const [loaded] = db.load()
  assert.deepEqual(usageSnapshot(loaded), usageSnapshot(p))
  const before = usageSnapshot(loaded)
  assert.equal(before.waits.length, 2)
  assert.equal(before.workers[1].tokens, 4)
  assert.equal(before.workers[1].partial, true)
  assert.equal(usageEvent(loaded, loaded.workers[1], event), false)
  const renew = { type: 'usageRenew', root, total: 2 }
  assert.throws(() => usageAction(loaded, { ...renew, total: 1 }), /changed/)
  usageAction(loaded, renew)
  assert.throws(() => usageAction(loaded, renew), /changed/)
  db.save(loaded)
  const [restored] = db.load()
  const after = usageSnapshot(restored)
  assert.deepEqual(after.workers, before.workers)
  assert.deepEqual(after.limits, before.limits)
  assert.deepEqual(after.waits, [])
  assert.deepEqual(after.roots[0], before.roots[0])
  assert.deepEqual(after.roots[1], { ...before.roots[1], turns: 0, peer: 0 })
  start(restored, restored.workers[0], undefined, restored.messages[0])
  assert.equal(usageSnapshot(restored).roots[1].total, 3)
})

test('only confirmed turn IDs can accrue telemetry, including a final late event', () => {
  const p = project()
  const [lead, dev] = p.workers
  const [parent, child] = p.tasks
  reserve(p, lead, parent)
  const turnId = id()
  const event = tokens(lead, 90, 22, turnId)
  assert.equal(usageStarted(p, lead, { now: 100, fresh: true }), true)
  assert.equal(usageEvent(p, lead, event), false)
  lead.run.turn = turnId
  assert.equal(usageEvent(p, lead, event, 110), true)
  assert.equal(usageEvent(p, lead, event), false)
  assert.equal(usageEvent(p, lead, tokens(lead, 200, 100, 'different')), false)
  start(p, dev, child)
  assert.equal(usageEvent(p, dev, tokens(lead, 200, 100, dev.run.turn)), false)
  assert.equal(usageEvent(undefined, undefined, event), false)
  end(p, lead, 300)
  assert.equal(usageEvent(p, lead, tokens(lead, 100, 10, turnId)), true)
  assert.equal(usageSnapshot(p).workers[0].elapsedMs, 200)
  parent.status = 'queued'
  start(p, lead, parent, undefined, 400)
  assert.equal(usageEvent(p, lead, tokens(lead, 500, 400, turnId)), false)
  assert.equal(usageEvent(p, lead, tokens(lead, 107, 7), 410), true)
  end(p, lead, 700)
  const snapshot = usageSnapshot(p)
  assert.equal(snapshot.workers[0].tokens, 107)
  assert.equal(snapshot.workers[0].partial, false)
  assert.equal(snapshot.workers[0].elapsedMs, 500)
  assert.equal(snapshot.workers[1].tokens, undefined)
  assert.equal(snapshot.workers[1].partial, true)
  assert.equal(JSON.stringify(snapshot).includes(turnId), false)
})

test('recovery counts observed time only, replays once and excludes gaps in telemetry', () => {
  const p = project()
  const [lead] = p.workers
  const [parent] = p.tasks
  reserve(p, lead, parent)
  usageStarted(p, lead, { fresh: true, now: 15 })
  lead.run.turn = id()
  usageEvent(p, lead, tokens(lead, 30), 65)
  const restored = JSON.parse(JSON.stringify(p))
  const w = restored.workers[0]
  assert.equal(usageStarted(restored, w), false)
  assert.equal(usageEnded(restored, w, null), true)
  w.run = null
  restored.tasks[0].status = 'queued'
  start(restored, w, restored.tasks[0], undefined, 50000)
  end(restored, w, 50100)
  restored.tasks[0].status = 'queued'
  start(restored, w, restored.tasks[0], undefined, 60000)
  usageEvent(restored, w, tokens(w, 510, 12), 60001)
  const worker = usageSnapshot(restored).workers[0]
  assert.equal(worker.elapsedMs, 150)
  assert.equal(worker.startedAt, 60000)
  assert.equal(worker.turns, 3)
  assert.equal(worker.tokens, 42)
  assert.equal(worker.partial, true)
})

test('lost contact stays partial across late readings, another turn and restart without attempt history', (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  for (const endTime of [null, 300]) {
    const p = project()
    const [lead] = p.workers
    const delivery = message(p, 'dev', lead.id)
    start(p, lead, undefined, delivery)
    const turn = lead.run.turn
    assert.ok(usageEvent(p, lead, tokens(lead, 17), 140))
    assert.ok(usageEnded(p, lead, endTime))
    lead.run = null
    assert.equal(usageSnapshot(p).workers[0].partial, true)
    const late = tokens(lead, 21, 4, turn)
    assert.ok(usageEvent(p, lead, late))
    assert.equal(usageEvent(p, lead, late), false)
    start(p, lead, p.tasks[0], undefined, 400)
    assert.ok(usageEvent(p, lead, tokens(lead, 24, 3), 450))
    end(p, lead)
    db.save(p)
    const restored = db.load().find((row) => row.id === p.id)
    const { turns, tokens: total, partial } = usageSnapshot(restored).workers[0]
    assert.deepEqual([turns, total, partial], [2, 24, true])
  }
})

test('older interrupted task and delivery meters flag only the original workers without adding tokens', () => {
  const p = project()
  const [lead, dev, qa] = p.workers
  const peer = message(p, lead.id, dev.id)
  for (const [worker, task, delivery] of [
    [lead, p.tasks[0]],
    [dev, undefined, peer],
    [qa, p.tasks[2]],
  ]) {
    start(p, worker, task, delivery)
    const { key, turn } = worker.run
    usageEvent(p, worker, tokens(worker, 7), 150)
    end(p, worker)
    const meter = { tokens: 7, partial: worker !== qa, timePartial: worker !== qa }
    const source = task ?? delivery
    source.attempts = [{ id: key, worker: worker.id, turn, meter }]
  }
  p.tasks[0].worker = qa.id
  peer.to = qa.id
  const before = structuredClone(p)
  assert.deepEqual(
    usageSnapshot(p).workers.map(({ worker, tokens, partial }) => [worker, tokens, partial]),
    [
      ['lead', 7, true],
      ['dev', 7, true],
      ['qa', 7, false],
      ['other', undefined, false],
    ],
  )
  assert.deepEqual(p, before)
})

test('abandoned holds cannot renew a newly selected task or bypass a held message', () => {
  const p = project()
  const [lead, dev] = p.workers
  const [parent, child] = p.tasks
  limits(p, { turns: 1 })
  start(p, lead, parent)
  end(p, lead)
  const { root } = usageGate(p, dev, child)
  const renew = { type: 'usageRenew', root, total: 1 }
  p.paused = true
  const urgent = { ...child, id: id(), parent: undefined }
  p.tasks.unshift(urgent)
  assert.deepEqual(usageSnapshot(p).waits, [])
  assert.throws(() => usageAction(p, renew), /changed/)
  p.tasks.shift()
  const incoming = message(p, lead.id, dev.id, { task: parent.id })
  assert.deepEqual(usageSnapshot(p).waits, [])
  assert.equal(usageGate(p, dev, undefined, incoming).kind, 'turns')
  assert.equal(usageSnapshot(p).waits[0].message, incoming.id)
  incoming.dismissed = true
  assert.throws(() => usageAction(p, renew), /changed/)
  usageGate(p, dev, child)
  child.status = 'cancelled'
  assert.deepEqual(usageSnapshot(p).waits, [])
  assert.throws(() => usageAction(p, renew), /changed/)
})

test('invalid limits are atomic, and disabling and restoring caps keeps existing counts', () => {
  const p = project()
  for (const invalid of [-1, 1.5, null, NaN, true, '3', undefined, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    for (const field of ['turns', 'peer', 'concurrent']) {
      assert.throws(() => limits(p, { [field]: invalid }), /whole number/)
    }
  }
  assert.equal(p.usage, undefined)
  const [lead, dev] = p.workers
  const [parent, child] = p.tasks
  limits(p, { turns: 1 })
  start(p, lead, parent)
  end(p, lead)
  limits(p, {})
  assert.equal(usageGate(p, dev, child), undefined)
  limits(p, { turns: 1 })
  assert.equal(usageGate(p, dev, child).kind, 'turns')
  assert.equal(usageSnapshot(p).roots[0].turns, 1)
  assert.throws(() => usageAction(p, { type: 'usageRenew', root: '__proto__' }), /changed/)
})

test('task, worker and standalone message keys cannot collide with one another or object properties', () => {
  const p = project()
  const [lead, dev] = p.workers
  const [task] = p.tasks
  lead.id = task.worker = 'constructor'
  task.id = '__proto__'
  limits(p, { turns: 1 })
  start(p, lead, task)
  end(p, lead)
  const m = message(p, undefined, dev.id, { id: task.id, createdByUser: true })
  start(p, dev, undefined, m)
  const snapshot = usageSnapshot(p)
  assert.deepEqual(snapshot.roots.map((r) => r.root).sort(), ['message:__proto__', 'task:__proto__'])
  assert.equal(snapshot.workers[0].turns, 1)
  assert.equal(Object.prototype.turns, undefined)
})

test('simulated starts use capacity without creating provider data', () => {
  const p = project()
  const [lead, dev] = p.workers
  const [parent, child] = p.tasks
  p.demo = true
  limits(p, { concurrent: 1 })
  assert.equal(usageStarted(p, lead, { demoTask: parent, now: 20 }), true)
  parent.status = 'working'
  assert.equal(usageStarted(p, lead, { demoTask: parent }), false)
  assert.equal(usageGate(p, dev, child).kind, 'capacity')
  assert.equal(usageEvent(p, lead, tokens(lead, 30, 30, 'turn')), false)
  assert.equal(usageSnapshot(p).workers[0].tokens, undefined)
  assert.equal(usageSnapshot(p).workers[0].active, true)
  parent.status = 'completed'
  assert.equal(usageGate(p, dev, child), undefined)
})
