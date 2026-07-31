import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject, id } from '../server/store.mjs'

const handoff = { to: 'B', kind: 'handoff', text: 'Ready', files: 'api.ts', remaining: 'Review' }

// Use the real action router, delivery scheduler, issue handling and storage.
// Only the transport and checkout are synthetic.
function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Withdrawals', '/fixture', 'main')
  project.workers = ['A', 'B'].map((name) => ({ id: name, name, codex: name, chat: [] }))
  db.save(project)
  const starts = [],
    steers = []
  let c, client, p
  const restart = () => {
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, args) => {
      if (method === 'turn/start') {
        starts.push(args.threadId)
        return client.start?.promise ?? { turn: { id: id() } }
      }
      if (method === 'turn/steer') {
        steers.push(args.threadId)
        return client.steer?.promise
      }
      return {}
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async () => client.bind?.promise
    p = c.projects[0]
    client.emit('ready')
  }
  restart()
  const view = () => JSON.parse(JSON.stringify(c.snapshot().projects[0]))
  const worker = (name) => p.workers.find((w) => w.id === name)
  const receipt = (key) => view().messages.find((m) => m.id === key)
  const act = async (type, args) => {
    const result = await c.action({ type, project: p.id, key: id(), ...args })
    await flush()
    return result
  }
  const pause = (paused = true) =>
    act('pauseWorker', { worker: 'B', paused, expectedRevision: worker('B').queueRevision ?? 0 })
  const assign = (worker) => act('task', { worker, title: 'Build ' + worker })
  const send = (params) => act('message', { to: 'B', kind: 'message', text: 'Use v2', ...params })
  const peer = async (callId = id()) => {
    let output
    client.answer = (_, reply) => (output = reply)
    client.emit('request', {
      id: id(),
      method: 'item/tool/call',
      params: { threadId: 'A', turnId: worker('A').run.turn, callId, tool: 'relay_send', arguments: handoff },
    })
    assert.equal(output.success, true)
    await flush()
    return JSON.parse(output.contentItems[0].text).message
  }
  const review = (key) => {
    const m = receipt(key)
    assert.equal(m.canWithdraw, true)
    assert.ok(m.withdrawalVersion)
    return { key: id(), id: key, expectedVersion: m.withdrawalVersion }
  }
  const withdraw = (a) => act('withdrawMessage', a)
  const denied = async (a) => {
    const m = receipt(a.id)
    assert.equal(m.canWithdraw, undefined)
    assert.equal(m.withdrawalVersion, undefined)
    await assert.rejects(withdraw({ ...a, key: id() }), /no longer waiting/)
  }
  const finish = async (name) => {
    const w = worker(name)
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  return {
    db,
    starts,
    steers,
    restart,
    view,
    worker,
    receipt,
    act,
    pause,
    assign,
    send,
    peer,
    review,
    withdraw,
    denied,
    finish,
    get p() {
      return p
    },
    get client() {
      return client
    },
  }
}

test('withdrawal preserves the source handoff and task across concurrent requests, restart and replay', async (t) => {
  const f = fixture(t)
  const task = await f.assign('A')
  await f.finish('A')
  await f.pause()
  const original = { ...handoff, key: id(), from: 'A', task }
  const key = await f.send(original)
  const a = f.review(key)
  const before = structuredClone(f.view().tasks)
  assert.deepEqual(await Promise.all([f.withdraw(a), f.withdraw(a)]), [key, key])
  await f.denied(a)
  const m = f.receipt(key)
  assert.equal(m.state, 'sent')
  assert.equal(m.dismissed, true)
  assert.equal(m.dismissReason, 'Withdrawn before dispatch.')
  assert.ok(m.withdrawnAt >= m.at)
  assert.equal(m.failed, undefined)
  assert.equal(m.task, task)
  assert.equal(m.files, handoff.files)
  assert.equal(m.remaining, handoff.remaining)
  assert.equal(f.db.load()[0].messages[0].canWithdraw, undefined)
  f.restart()
  assert.equal(await f.withdraw(a), key)
  assert.equal(await f.send(original), key)
  await f.pause(false)
  assert.deepEqual(f.receipt(key), m)
  assert.deepEqual(f.view().tasks, before)
  assert.equal(f.view().messages.length, 1)
  assert.equal(f.db.history(f.p).filter((e) => e.ref === key && /Withdrew/.test(e.text)).length, 1)
  assert.deepEqual(f.starts, ['A'])
  assert.deepEqual(f.steers, [])
})

test('an exhausted message budget releases the eligible assignment behind it without charging the message', async (t) => {
  const f = fixture(t)
  await f.act('usageLimits', { concurrent: 0, turns: 1, peer: 0 })
  const source = await f.assign('A')
  const key = await f.peer()
  const tail = await f.assign('B')
  assert.equal(f.view().usage.waits[0].message, key)
  assert.deepEqual(f.starts, ['A'])
  await f.withdraw(f.review(key))
  assert.deepEqual(f.view().usage.waits, [])
  assert.equal(f.view().issues.length, 0)
  assert.equal(f.worker('B').run.task, tail)
  assert.equal(f.worker('B').run.delivery, undefined)
  assert.deepEqual(f.starts, ['A', 'B'])
  assert.equal(f.p.usage.roots['task:' + source].total, 1)
  assert.equal(f.p.usage.roots['task:' + source].peer, 0)
  assert.equal(f.p.usage.roots['task:' + tail].total, 1)
  assert.equal(f.receipt(key).attempts, undefined)
})

test('a retried agent send returns the withdrawn receipt and cannot dispatch it to an active worker', async (t) => {
  const f = fixture(t)
  const source = await f.assign('A')
  await f.assign('B')
  await f.pause()
  const key = await f.peer('call')
  await f.withdraw(f.review(key))
  await f.pause(false)
  assert.equal(await f.peer('call'), key)
  await f.finish('B')
  f.restart()
  await f.act('resume', { id: source })
  assert.equal(await f.peer('call'), key)
  assert.equal(f.view().messages.length, 1)
  assert.deepEqual(f.starts, ['A', 'B', 'A'])
  assert.deepEqual(f.steers, [])
})

test('a stale tab cannot recall a reservation, submitted turn, receipt or completed action', async (t) => {
  const f = fixture(t)
  await f.pause()
  const a = f.review(await f.send())
  const bind = (f.client.bind = Promise.withResolvers())
  const start = (f.client.start = Promise.withResolvers())
  await f.pause(false)
  await f.denied(a)
  assert.deepEqual(f.starts, [])
  bind.resolve()
  await flush()
  assert.deepEqual(f.starts, ['B'])
  await f.denied(a)
  start.resolve({ turn: { id: id() } })
  await flush()
  assert.equal(f.receipt(a.id).state, 'received')
  await f.denied(a)
  await f.act('ack', { id: a.id, result: 'Done' })
  assert.equal(f.receipt(a.id).state, 'acted')
  await f.denied(a)
})

test('a failed steer and a resumed retry are excluded even after the retry releases its bind reservation', async (t) => {
  const f = fixture(t)
  await f.assign('B')
  await f.pause()
  const a = f.review(await f.send())
  const steer = (f.client.steer = Promise.withResolvers())
  await f.pause(false)
  await f.denied(a)
  steer.reject(new Error('Lost confirmation'))
  await flush()
  const issue = f.view().issues[0]
  assert.equal(issue.kind, 'delivery')
  await f.denied(a)
  // A separate message behind this review is still safe to withdraw.
  const safe = f.review(await f.send())
  await f.withdraw(safe)
  assert.equal(f.view().issues[0].closed, undefined)
  await f.finish('B')
  await f.pause()
  await f.act('resolve', { id: issue.id, answer: 'Resume' })
  assert.equal(f.receipt(a.id).attempt, null)
  await f.denied(a)
  const bind = (f.client.bind = Promise.withResolvers())
  await f.pause(false)
  await f.pause()
  bind.resolve()
  await flush()
  f.restart()
  assert.equal(f.receipt(a.id).attempt, undefined)
  assert.equal(f.receipt(a.id).attempts, undefined)
  await f.denied(a)
  await f.pause(false)
  assert.equal(f.receipt(a.id).state, 'received')
  assert.deepEqual(f.starts, ['B', 'B'])
  assert.deepEqual(f.steers, ['B'])
})

test('an uncertain submitted delivery cannot be withdrawn across restart or explicit Resume', async (t) => {
  const f = fixture(t)
  await f.pause()
  const a = f.review(await f.send(handoff))
  f.client.start = Promise.withResolvers()
  await f.pause(false)
  await f.pause()
  f.restart()
  await f.denied(a)
  const issue = f.view().issues[0]
  assert.equal(issue.kind, 'interrupted')
  await f.act('resolve', { id: issue.id, answer: 'Resume' })
  assert.equal(f.receipt(a.id).attempts.length, 1)
  await f.denied(a)
  assert.deepEqual(f.starts, ['B'])
})

test('the exchange review retains all held messages until its own decision', async (t) => {
  const f = fixture(t)
  await f.assign('A')
  await f.assign('B')
  let key
  for (let i = 0; i < 7; i++) key = await f.peer()
  const [issue] = f.view().issues
  assert.equal(issue.kind, 'exchange')
  await f.denied({ id: key })
  assert.deepEqual(f.view().issues[0].deliveries, [key])
  assert.equal(f.steers.length, 6)
})

test('standalone sends require the exact reviewed version and a distinct mutation key', async (t) => {
  const f = fixture(t)
  await f.pause()
  const a = f.review(await f.send())
  const other = f.review(await f.send(handoff))
  for (const changed of [
    { id: 'missing' },
    { id: other.id },
    { expectedVersion: undefined },
    { expectedVersion: null },
    { expectedVersion: 'invalid' },
    { expectedVersion: other.expectedVersion },
    { key: a.id },
  ])
    await assert.rejects(f.withdraw({ ...a, ...changed }))
  assert.equal(f.receipt(a.id).canWithdraw, true)
  assert.equal(f.receipt(other.id).canWithdraw, true)
  const [winner, loser] = await Promise.allSettled([f.withdraw(a), f.withdraw({ ...a, key: id() })])
  assert.equal(winner.status, 'fulfilled')
  assert.equal(loser.status, 'rejected')
  await assert.rejects(f.withdraw({ ...other, key: a.key }), /request key/)
  await f.pause(false)
  assert.equal(f.receipt(other.id).state, 'received')
  assert.deepEqual(f.starts, ['B'])
})

test('a failed store commit leaves the same request retryable and the live receipt unchanged', async (t) => {
  const f = fixture(t)
  await f.pause()
  const a = f.review(await f.send())
  const before = f.view()
  const save = f.db.save
  f.db.save = () => {
    throw new Error('Storage unavailable')
  }
  await assert.rejects(f.withdraw(a), /Storage unavailable/)
  assert.deepEqual(f.view(), before)
  f.db.save = save
  await f.withdraw(a)
  assert.equal(f.receipt(a.id).dismissed, true)
})

test('a paused question, standalone answer and deferred handoff keep their own workflows', async (t) => {
  const f = fixture(t)
  await f.pause()
  const question = await f.send({ kind: 'question' })
  const deferred = await f.send({ ...handoff, defer: true })
  await f.denied({ id: question })
  await f.denied({ id: deferred })
  await f.act('dismissDeferred', { id: deferred })
  assert.equal(f.receipt(deferred).withdrawnAt, undefined)
  await f.pause(false)
  assert.equal(f.receipt(question).state, 'received')
  await f.finish('B')
  const from = 'A'
  const another = await f.send({
    kind: 'question',
    from,
    expectedSource: {
      project: f.p.id,
      worker: from,
      task: null,
      run: null,
      turn: null,
    },
  })
  await f.act('pause', { paused: true })
  const reply = await f.send({ from: 'B', to: 'A', replyTo: another })
  assert.equal(f.receipt(reply).resume, undefined)
  await f.denied({ id: reply })
})

test('legacy evidence, automatic notices, duplicates and mismatched snapshots fail closed', async (t) => {
  const f = fixture(t)
  await f.pause()
  const a = f.review(await f.send(handoff))
  const [original] = f.p.messages
  for (const fields of [
    { attempt: null },
    { attempts: [{ id: id() }] },
    { receivedAt: 1 },
    { actedAt: 1 },
    { resume: 'task' },
    { dismissed: true },
    { failed: true },
    { createdByUser: false },
  ]) {
    f.p.messages = [{ ...original, ...fields }]
    await f.denied(a)
  }
  for (const fields of [
    { at: original.at + 1 },
    { task: 'different' },
    { from: 'A' },
    { to: 'A' },
    { kind: 'message' },
    { text: 'Changed' },
    { files: 'changed.ts' },
    { remaining: 'More' },
  ]) {
    f.p.messages = [{ ...original, ...fields }]
    assert.notEqual(f.review(a.id).expectedVersion, a.expectedVersion)
    await assert.rejects(f.withdraw(a), /no longer waiting/)
  }
  f.p.messages = [original, { ...original, state: 'acted' }]
  await f.denied(a)
  f.p.messages = [original]
  for (const record of [{ message: a.id }, { deliveries: [a.id] }]) {
    f.p.issues = [{ ...record, worker: 'B', kind: 'delivery', closed: 'Resume' }]
    await f.denied(a)
  }
  f.p.issues = []
  for (const record of [{ delivery: a.id }, { deliveries: [a.id] }]) {
    f.worker('B').run = { ...record, checking: true, key: id() }
    await f.denied(a)
  }
})
