// In-memory SQLite and a scripted transport exercise dispatch, holds and replay.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { nextDelivery } from '../server/delivery.mjs'
import { deferredFor } from '../server/deferred-messages.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

async function fixture(t, once = true) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Separate', '/fixture', 'main')
  project.paused = true
  project.workers = ['rio', 'scout', 'other'].map((key) => ({
    id: key,
    name: key,
    role: 'Developer',
    codex: key,
    chat: [],
  }))
  db.save(project)
  const calls = []
  function boot() {
    const client = Object.assign(new EventEmitter(), {
      signedIn: true,
      online: true,
      async rpc(method, args) {
        calls.push({ method, args })
        if (method === 'turn/start') return { turn: { id: id() } }
        if (method === 'turn/steer') return { turnId: args.expectedTurnId }
        return {}
      },
    })
    const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async () => {}
    const [p] = c.projects
    const [from, to] = p.workers
    const act = (type, data) => c.action({ type, key: id(), project: p.id, ...data })
    const view = () => c.snapshot().projects[0].messages.find((row) => row.completionRule)
    function review() {
      const m = view()
      assert.match(m.separateDeliveryVersion, /^[a-f0-9]{64}$/)
      return { id: m.id, expectedVersion: m.separateDeliveryVersion, key: id() }
    }
    return { p, c, db, client, from, to, act, calls, view, review, boot }
  }
  const f = boot()
  const { p, c, act, from, to } = f
  const settings = {
    from: from.id,
    to: to.id,
    endpoints: [from, to].map((w) => [w.id, w.name, w.role, 'default']),
    includeResult: true,
    note: 'Verify',
    defer: true,
  }
  if (!once) await act('completionRule', { ...settings, expectedRule: null })
  await act('task', {
    worker: from.id,
    title: 'Fix regression',
    ...(once && { completionUpdate: { mode: 'once', ...settings } }),
  })
  c.complete(p, from, p.tasks[0], 'Original private report')
  return { ...f, m: p.messages[0], source: p.tasks[0] }
}

for (const once of [true, false]) {
  test(
    'separate delivery preserves a single ' +
      (once ? 'one-time' : 'standing-rule') +
      ' receipt and supports withdrawal before dispatch',
    async (t) => {
      const { act, review, view, p, m, db, boot, calls } = await fixture(t, once)
      const a = review()
      const { defer, ...original } = m
      assert.equal(defer, true)
      assert.ok(!view().canWithdraw)
      const failure = t.mock.method(db, 'save', () => {
        throw Error('Cannot save')
      })
      await assert.rejects(act('deliverSeparately', a), /Cannot save/)
      failure.mock.restore()
      assert.equal(m.defer, true)
      assert.equal(view().separateDeliveryVersion, a.expectedVersion)
      assert.deepEqual(await Promise.all([act('deliverSeparately', a), act('deliverSeparately', a)]), [
        m.id,
        m.id,
      ])
      assert.equal(m, p.messages[0])
      assert.ok(m.separateDeliveryAt > 0)
      assert.deepEqual(p.messages, [{ ...original, separateDeliveryAt: m.separateDeliveryAt }])
      assert.equal(view().separateDeliveryVersion, undefined)
      assert.deepEqual(deferredFor(p, m.to), [])
      assert.equal(nextDelivery(p, m.to), m)
      assert.equal(nextDelivery(p, m.to, { steerOnly: true }), undefined)
      await assert.rejects(act('dismissDeferred', { id: m.id }), /no longer/)
      await assert.rejects(act('deliverSeparately', { ...a, key: id() }), /queue changed/)
      await assert.rejects(act('deliverSeparately', { ...a, id: id() }), /different action/)
      const next = boot()
      assert.equal(await next.act('deliverSeparately', a), m.id)
      assert.equal(
        next.p.events.filter((e) => e.ref === m.id && e.text.includes('Requested separate')).length,
        1,
      )
      const receipt = next.view()
      assert.equal(receipt.canWithdraw, true)
      await next.act('withdrawMessage', { id: m.id, expectedVersion: receipt.withdrawalVersion })
      await next.act('pause', { paused: false })
      await flush()
      assert.deepEqual(calls, [])
      assert.equal(next.p.messages.length, 1)
      assert.ok(next.p.messages[0].withdrawnAt)
    },
  )
}

test('the receipt, source, agent identities, holds, history and recipient queue must still match', async (t) => {
  const { p, c, act, review, view, m, from, to, source, calls } = await fixture(t)
  const a = review()
  const reject = async (change) => {
    assert.notEqual(view()?.separateDeliveryVersion, a.expectedVersion, JSON.stringify(change))
    await assert.rejects(act('deliverSeparately', a), /queue changed/)
  }
  for (const [row, patch] of [
    [source, { title: 'Edited' }],
    [source, { worker: 'other' }],
    [source, { status: 'cancelled' }],
    [source, { attempts: [{ deferred: [m.id] }] }],
    [m, { text: 'Changed' }],
    [m, { defer: false }],
    [m, { failed: false }],
    [m, { receivedAt: 4 }],
    [m, { actedAt: 4 }],
    [m, { state: 'acted' }],
    [m, { attempt: null }],
    [m, { attempts: [{ id: id() }] }],
    [m, { usageRoot: 'task:someone' }],
    [m, { to: 'other' }],
    [m, { createdByUser: true }],
    [m, { toAccount: 'other' }],
    [to, { run: { key: id() } }],
    [from, { archived: true }],
    [to, { name: 'Renamed' }],
    [to, { codex: 'changed' }],
    [from, { codex: 'acct:work:foreign' }],
    [to, { accountId: 'other' }],
    [to, { queuePaused: true }],
    [p, { queueRevision: 2 }],
    [p, { messages: [m, { ...m }] }],
    [p, { workers: [...p.workers, { ...from }] }],
    [p, { issues: [{ message: m.id, closed: 'Resume' }] }],
    [p, { peerGuards: [{ from: m.from, to: m.to, hold: 'held', times: [] }] }],
  ]) {
    const previous = { ...row }
    Object.assign(row, patch)
    await reject(patch)
    for (const key of Object.keys(patch)) if (!Object.hasOwn(previous, key)) delete row[key]
    Object.assign(row, previous)
  }
  c.archiving.add(from)
  await assert.rejects(act('deliverSeparately', a), /queue changed/)
  c.archiving.delete(from)
  await assert.rejects(act('deliverSeparately', { ...a, to: 'other' }), /queue changed/)
  assert.equal(view().separateDeliveryVersion, a.expectedVersion)
  await act('message', { kind: 'message', to: to.id, text: 'Competing message', defer: true })
  await reject()
  const latest = review()
  await act('task', { worker: to.id, title: 'New assignment' })
  await assert.rejects(act('deliverSeparately', latest), /queue changed/)
  assert.deepEqual(calls, [])
})

test('a pending selection blocks promotion, even if the selected message is currently eligible', async (t) => {
  const { p, act, m, review, view } = await fixture(t)
  await act('task', { worker: m.to, title: 'New assignment' })
  const a = review()
  const task = p.tasks.at(-1)
  for (const choice of [
    { moveNote: { worker: m.to, skipDeferred: true } },
    { moveNote: { worker: m.to, onlyDeferred: [m.id] } },
    { resultFilter: { worker: m.to, skipDeferred: true } },
  ]) {
    Object.assign(task, choice)
    assert.equal(view().separateDeliveryVersion, undefined)
    await assert.rejects(act('deliverSeparately', a), /queue changed/)
    delete task.moveNote
    delete task.resultFilter
  }
  assert.deepEqual(deferredFor(p, m.to), [m])
})

test('a dedicated update cannot be steered, bypass a usage limit or reattach to a later assignment', async (t) => {
  const { act, c, client, review, view, p, m, calls, to } = await fixture(t)
  const root = m.usageRoot
  p.usage = {
    limits: { concurrent: 0, turns: 0, peer: 1 },
    roots: { [root]: { total: 1, turns: 1, peer: 1 } },
    workers: {},
    waits: {},
  }
  await act('deliverSeparately', review())
  to.run = { key: id(), turn: id() }
  await act('pause', { paused: false })
  await c.steer(p, to, m.text, m)
  await flush()
  assert.deepEqual(calls, [])
  to.run = null
  c.pump(p)
  await flush()
  assert.equal(p.usage.waits['worker:scout'].kind, 'peer')
  assert.ok(view().withdrawalVersion)
  assert.equal(m.attempt, undefined)
  client.accountChanged = true
  await act('usageRenew', { root, total: 1 })
  await flush()
  assert.deepEqual(calls, [])
  await act('task', { worker: 'scout', title: 'Later assignment' })
  const next = p.tasks.at(-1)
  next.moveNote = { worker: 'scout', skipDeferred: true }
  client.accountChanged = false
  c.pump(p)
  await flush()
  assert.equal(view().withdrawalVersion, undefined)
  assert.equal(to.run.delivery, m.id)
  assert.equal(to.run.task, undefined)
  assert.equal(next.status, 'queued')
  assert.equal(next.moveNote.skipDeferred, true)
  assert.equal(m.state, 'received')
  assert.equal(calls.filter((call) => call.method === 'turn/start').length, 1)
  assert.equal(calls.filter((call) => call.method === 'turn/steer').length, 0)
  assert.equal(p.usage.roots[root].peer, 1)
})

test('an interrupted separate turn cannot be promoted or withdrawn again after restart or Resume', async (t) => {
  const { client, m, review, view, act, boot } = await fixture(t)
  const a = review()
  await act('deliverSeparately', a)
  const withdraw = { id: m.id, expectedVersion: view().withdrawalVersion }
  const starts = []
  client.rpc = (method, params) => {
    if (method !== 'turn/start') return Promise.resolve({})
    starts.push(params.threadId)
    return new Promise(() => {})
  }
  await act('pause', { paused: false })
  await flush()
  assert.deepEqual(starts, ['scout'])
  await act('pause', { paused: true })
  const next = boot()
  const [issue] = next.p.issues
  assert.equal(issue.kind, 'interrupted')
  assert.equal(issue.message, m.id)
  for (const retry of [false, true]) {
    if (retry) await next.act('resolve', { id: issue.id, answer: 'Resume' })
    const row = next.view()
    assert.equal(row.id, m.id)
    assert.equal(row.separateDeliveryAt, m.separateDeliveryAt)
    assert.equal(row.attempts.length, 1)
    assert.equal(row.withdrawalVersion, undefined)
    assert.equal(row.separateDeliveryVersion, undefined)
    assert.equal(await next.act('deliverSeparately', a), m.id)
    await assert.rejects(next.act('deliverSeparately', { ...a, key: id() }), /queue changed/)
    await assert.rejects(next.act('withdrawMessage', withdraw), /no longer waiting/)
    assert.equal(nextDelivery(next.p, m.to, { steerOnly: true }), undefined)
  }
  assert.deepEqual(next.calls, [])
  assert.equal(next.p.messages.length, 1)
})

test('a recipient pause and prior deferred submission prevent accidental promotion', async (t) => {
  const { act, calls, view, m, p, review, source } = await fixture(t)
  await act('pauseWorker', { worker: m.to, paused: true, expectedRevision: 0 })
  const a = review()
  await act('pause', { paused: false })
  await assert.rejects(act('deliverSeparately', a), /queue changed/)
  const current = review()
  source.attempts = [{ id: id(), worker: m.to, status: 'interrupted', deferred: [m.id] }]
  assert.equal(view().separateDeliveryVersion, undefined)
  await assert.rejects(act('deliverSeparately', current), /queue changed/)
  delete source.attempts
  await act('deliverSeparately', current)
  await flush()
  assert.equal(p.workers[1].queuePaused, true)
  assert.equal(view().canWithdraw, true)
  assert.ok(view().resumeVersion)
  assert.deepEqual(calls, [])
})
