import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

function fixture(t) {
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  const tick = (ms) => (now += ms)
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Tests', '/fixture', 'main')
  seed.workers = ['A', 'B'].map((id) => ({ id, name: id, chat: [], codex: id }))
  db.save(seed)
  const boot = () => {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method) => (method === 'turn/start' ? { turn: { id: id() } } : {})
    const c = new Coordinator(db, client, undefined, {
      observeCheckout: () => {
        tick(4000)
        return { dirty: false }
      },
    })
    c.bind = async () => {}
    const p = c.projects[0]
    const act = async (type, data) => {
      const result = await c.action({ type, key: id(), project: p.id, ...data })
      await flush()
      return result
    }
    const assign = () => act('task', { worker: 'A', title: 'Ship' })
    const report = (threadId, turnId, total, last) =>
      client.emit('event', {
        method: 'thread/tokenUsage/updated',
        params: {
          threadId,
          turnId,
          tokenUsage: { total: { totalTokens: total }, last: { totalTokens: last } },
        },
      })
    const finish = async (w, status = 'completed') => {
      await c.finish(p, w, { id: w.run.turn, status })
      await flush()
    }
    const snapshot = () => c.snapshot().projects[0]
    return { db, c, p, tick, client, act, assign, report, finish, boot, snapshot }
  }
  return boot()
}

test('each retry measures its own reported tokens and dispatch time, even after reassignment', async (t) => {
  const f = fixture(t)
  const [a, b] = f.p.workers
  const task = await f.assign()
  const first = a.run.turn
  f.report('A', first, 10000, 12)
  f.report('A', first, 10000, 12)
  f.tick(701)
  await f.finish(a, 'failed')
  await f.act('resume', { id: task })
  const retry = a.run.turn
  f.report('A', first, 11000, 1000)
  f.report('A', retry, 10000, 12)
  assert.equal(f.snapshot().tasks[0].attempts[1].meter?.tokens, undefined)
  f.report('A', retry, 10024, 21)
  f.tick(200)
  await f.finish(a, 'interrupted')
  await f.act('reassign', { id: task, worker: b.id })
  const moved = b.run.turn
  f.report('B', retry, 999, 999)
  f.report('B', moved, 8, 8)
  // A's final report belongs on the original attempt even after B takes over.
  f.report('A', retry, 10029, 5)
  f.tick(1020)
  await f.finish(b)
  const original = f.snapshot().tasks[0].attempts
  assert.deepEqual(
    original.map((a) => [a.worker, a.turn, a.meter]),
    [
      ['A', first, { tokens: 12, partial: true, elapsedMs: 701 }],
      ['A', retry, { tokens: 29, partial: false, elapsedMs: 200 }],
      ['B', moved, { tokens: 8, partial: false, elapsedMs: 1020 }],
    ],
  )
  assert.equal(original[0].endedAt - original[0].startedAt, 4701)
  assert.equal(f.snapshot().usage.workers[0].tokens, 41)
  const cold = f.boot()
  cold.report('A', retry, 10029, 5)
  assert.deepEqual(
    cold.snapshot().tasks[0].attempts.map((a) => a.meter),
    original.map((a) => a.meter),
  )
})

test('early notifications wait for confirmation and publish only the matching turn summary', async (t) => {
  const f = fixture(t)
  const reply = Promise.withResolvers()
  f.client.rpc = async (method) => (method === 'turn/start' ? reply.promise : {})
  await f.assign()
  f.report('A', 'another', 8000, 8000)
  f.report('A', 'mine', 3000, 7)
  f.report('A', 'mine', 3000, 7)
  assert.equal(f.snapshot().tasks[0].attempts[0].meter, undefined)
  reply.resolve({ turn: { id: 'mine' } })
  await flush()
  const view = f.snapshot()
  assert.deepEqual(view.tasks[0].attempts[0].meter, { tokens: 7, partial: true })
  assert.equal(view.usage.workers[0].meter, undefined)
})

test('a turn with a pending gap stays partial until covered, independently of earlier gaps', async (t) => {
  const f = fixture(t)
  const [a] = f.p.workers
  await f.assign()
  f.report('A', a.run.turn, 900, 4)
  await f.finish(a)
  await f.act('message', { to: 'A', kind: 'message', text: 'Question' })
  const turn = a.run.turn
  const meter = () => f.snapshot().messages[0].attempts[0].meter
  f.report('A', turn, 905, 5)
  f.report('A', turn, 906, 11)
  assert.deepEqual(meter(), { tokens: 5, partial: true })
  await f.finish(a)
  f.report('A', turn, 910, 5)
  assert.deepEqual(meter(), { tokens: 10, partial: false, elapsedMs: 0 })
  assert.equal(f.snapshot().tasks[0].attempts[0].meter.tokens, 4)
  assert.equal(f.snapshot().usage.workers[0].partial, true)
})

test('crash recovery counts only the observed interval and never adds downtime', async (t) => {
  const f = fixture(t)
  await f.assign()
  const turn = f.p.workers[0].run.turn
  f.tick(1500)
  f.report('A', turn, 12, 12)
  f.tick(600000)
  const cold = f.boot()
  const meter = () => cold.snapshot().tasks[0].attempts[0].meter
  assert.deepEqual(meter(), { tokens: 12, partial: true, elapsedMs: 1500, timePartial: true })
  cold.report('A', turn, 20, 8)
  assert.deepEqual(meter(), { tokens: 20, partial: true, elapsedMs: 1500, timePartial: true })
})

test('an unconfirmed or pre-dispatch failure cannot invent a meter', async (t) => {
  const f = fixture(t)
  f.db.db.exec(`CREATE TEMP TRIGGER fault BEFORE INSERT ON projects
    WHEN json_extract(NEW.data, '$.usage.workers."worker:A".turns') = 1
    BEGIN SELECT RAISE(ABORT,'charge failed'); END`)
  const task = await f.assign()
  f.db.db.exec('DROP TRIGGER fault')
  f.client.rpc = async () => {
    throw new Error('Lost acknowledgement')
  }
  await f.act('resume', { id: task })
  const { tasks, usage } = f.snapshot()
  assert.equal(usage.workers[0].turns, 1)
  assert.deepEqual(
    tasks[0].attempts.map((a) => [a.status, a.turn, a.meter]),
    [
      ['failed', undefined, undefined],
      ['failed', undefined, undefined],
    ],
  )
})

test('missing telemetry stays unknown, but a reported zero is preserved', async (t) => {
  const f = fixture(t)
  const [a] = f.p.workers
  await f.assign()
  f.tick(103)
  await f.finish(a)
  await f.assign()
  f.report('A', a.run.turn, 0, 0)
  f.tick(90)
  await f.finish(a)
  assert.deepEqual(
    f.snapshot().tasks.map((task) => task.attempts[0].meter),
    [{ elapsedMs: 103 }, { tokens: 0, partial: false, elapsedMs: 90 }],
  )
})

test('legacy or ambiguous bindings cannot borrow worker readings', async (t) => {
  const f = fixture(t)
  await f.assign()
  const turn = f.p.workers[0].run.turn
  const [task] = f.p.tasks
  const [attempt] = task.attempts
  task.attempts.push({ ...attempt })
  f.report('A', turn, 8, 8)
  assert.ok(task.attempts.every((a) => !a.meter))
  task.attempts.pop()
  attempt.worker = 'B'
  f.report('A', turn, 12, 4)
  assert.equal(attempt.meter, undefined)
  attempt.worker = 'A'
  // A pre-upgrade ledger could identify a worker but had no attempt binding.
  delete f.p.usage.workers['worker:A'].meter.attempt
  f.db.save(f.p)
  const cold = f.boot()
  cold.report('A', turn, 19, 7)
  assert.equal(cold.snapshot().usage.workers[0].tokens, 19)
  assert.equal(cold.snapshot().tasks[0].attempts[0].meter, undefined)
})

test('a reused turn ID cannot claim growth from a prior reading across a missing report', async (t) => {
  const f = fixture(t)
  const [a] = f.p.workers
  await f.assign()
  const turn = a.run.turn
  f.report('A', turn, 500, 10)
  await f.finish(a)
  await f.assign()
  await f.finish(a)
  f.client.rpc = async () => ({ turn: { id: turn } })
  await f.assign()
  f.report('A', turn, 1000, 2)
  await f.finish(a)
  const { tasks, usage } = f.snapshot()
  assert.equal(tasks[0].attempts[0].meter.tokens, 10)
  assert.equal(tasks[2].attempts[0].meter, undefined)
  assert.equal(usage.workers[0].tokens, 10)
})
