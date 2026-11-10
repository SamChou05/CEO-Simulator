// Real scheduler and in-memory SQLite. Both account transports are local fakes.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { qualify } from '../server/accounts/handles.mjs'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { deferredPayload } from '../server/deferred-context.mjs'
import { deferredFor } from '../server/deferred-messages.mjs'
import { nextDelivery } from '../server/delivery.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

function fixture(t, { demo = false, accounts = false } = {}) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Garden', demo ? null : '/fixture', 'main')
  project.demo = demo
  project.paused = !demo
  project.workers = [
    { id: 'source', name: 'Ari', role: 'Build', skin: 0, chat: [] },
    { id: 'target', name: 'Bee', role: 'Review', skin: 1, chat: [] },
  ]
  if (accounts) {
    // Both providers use the same native ID. Only the account qualifies it.
    project.workers[0].codex = 'same'
    Object.assign(project.workers[1], { accountId: 'work', codex: qualify('work', 'same') })
  }
  db.save(project)
  const calls = []
  function connection(account) {
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async refreshAccount() {},
      async rpc(method, params) {
        calls.push({ account, method, params })
        if (method === 'turn/steer') return { turnId: params.expectedTurnId }
        throw Error('Unexpected provider request ' + method)
      },
    })
    return { id: account, name: account, client }
  }
  function boot() {
    const work = connection('work')
    const c = new Coordinator(db, new CodexPool([connection('default'), work]))
    const [p] = c.projects
    const [from, to] = p.workers
    const act = (type, data) => c.action({ type, project: p.id, key: id(), ...data })
    const rule = (fields = {}) =>
      act('completionRule', {
        from: from.id,
        to: to.id,
        endpoints: [from, to].map((w) => [w.id, w.name, w.role, w.accountId ?? 'default']),
        note: 'Verify.',
        includeResult: false,
        defer: true,
        expectedRule: null,
        ...fields,
      })
    function finish(fields = {}, result = 'Private report') {
      const task = {
        id: id(),
        title: 'Build project',
        at: Date.now(),
        worker: from.id,
        status: 'working',
        deps: [],
        ...fields,
      }
      p.tasks.push(task)
      c.complete(p, from, task, result)
      return task
    }
    return { c, p, db, from, to, act, finish, rule, boot, calls, work: work.client }
  }
  return boot()
}

for (const outcome of ['verified', 'changed', 'failed']) {
  test('automatic steering waits for a pooled account reconnect: ' + outcome, async (t) => {
    const { db, p, c, from, to, act, finish, rule, calls, work } = fixture(t, { accounts: true })
    await rule({ defer: false, includeResult: true })
    finish({}, 'Standing report')
    const key = await act('task', {
      worker: from.id,
      title: 'Send once',
      completionUpdate: {
        mode: 'once',
        from: from.id,
        to: to.id,
        endpoints: [from, to].map((w) => [w.id, w.name, w.role, w.accountId ?? 'default']),
        note: '',
        defer: false,
        includeResult: true,
      },
    })
    c.complete(
      p,
      from,
      p.tasks.find((t) => t.id === key),
      'One-time report',
    )
    const [once, standing] = p.messages
    assert.ok(once.oneTime && !standing.oneTime)
    const original = structuredClone(p.messages)
    to.run = { key: id(), turn: id() }
    const gate = Promise.withResolvers()
    work.refreshAccount = () => gate.promise
    const reconnect = act('reconnect')
    await flush()
    // Default is available. Only the Work profile is awaiting verification.
    assert.ok(c.connected(from) && !c.connected(to) && work.signedIn)
    await act('pause', { paused: false })
    await flush()
    assert.deepEqual(calls, [])
    await c.steer(p, to, standing.text, standing)
    assert.deepEqual(calls, [])
    // Explicit steering and manual traffic behind the reports retain their
    // existing delivery behavior on a live turn during a pool refresh.
    await act('chat', { worker: to.id, text: 'Check progress', expectedTurnId: to.run.turn })
    await act('message', { kind: 'message', to: to.id, text: 'Another instruction' })
    await flush()
    function held() {
      assert.equal(calls.length, 2)
      assert.doesNotMatch(JSON.stringify(calls), /Standing report|One-time report/)
      for (const project of [p, db.load()[0]]) {
        assert.deepEqual(
          project.messages.filter((m) => m.completionRule),
          original,
        )
        assert.equal(project.peerGuards, undefined)
        assert.ok(!project.workers[1].run.steering)
      }
    }
    held()
    work.accountChanged = outcome === 'changed'
    if (outcome === 'failed') gate.reject(Error('Account unavailable'))
    else gate.resolve()
    await reconnect
    await flush()
    if (outcome !== 'verified') {
      held()
      assert.ok(!c.connected(to))
      work.accountChanged = false
      work.emit('accountChanged', true)
      await flush()
    }
    c.pump(p)
    await flush()
    assert.equal(calls.length, 4)
    assert.ok(
      calls.every((r) => r.account === 'work' && r.method === 'turn/steer' && r.params.threadId === 'same'),
    )
    assert.match(calls[2].params.input[0].text, /Standing report/)
    assert.match(calls[3].params.input[0].text, /One-time report/)
    assert.ok([standing, once].every((m) => m.state === 'received' && m.attempt === to.run.key))
    assert.equal(p.peerGuards[0].times.length, 2)
  })
}

test('a reconnect during binding releases a fresh automatic turn until verification', async (t) => {
  const { p, c, to, act, finish, rule, calls, work } = fixture(t, { accounts: true })
  await rule({ defer: false, includeResult: true })
  finish()
  const [m] = p.messages
  const bind = Promise.withResolvers()
  const refresh = Promise.withResolvers()
  t.mock.method(c, 'bind', () => bind.promise)
  work.refreshAccount = () => refresh.promise
  await act('pause', { paused: false })
  assert.equal(m.attempt, to.run.key)
  const reconnect = act('reconnect')
  bind.resolve()
  await flush()
  assert.equal(to.run, null)
  assert.equal(m.attempt, undefined)
  assert.equal(m.state, 'sent')
  assert.deepEqual(calls, [])
  const starts = t.mock.method(c, 'start', () => {})
  refresh.resolve()
  await reconnect
  assert.equal(starts.mock.callCount(), 1)
  assert.deepEqual(starts.mock.calls[0].arguments, [p, to, undefined, m])
})

test('a mismatched active thread cannot consume a direct steer or reserve an automatic delivery', async (t) => {
  const { db, p, c, to, act, finish, rule, calls, work } = fixture(t, { accounts: true })
  await rule({ defer: false, includeResult: true })
  finish()
  const [m] = p.messages
  const original = to.codex
  to.codex = 'same' // A conflicting handle routes to Default on a pooled client.
  to.run = { key: id(), turn: id() }
  const manual = { key: id(), worker: to.id, text: 'Review now', expectedTurnId: to.run.turn }
  await assert.rejects(act('chat', manual), /account/)
  await act('pause', { paused: false })
  c.pump(p)
  await flush()
  for (const state of [p, db.load()[0]]) {
    assert.equal(state.calls['action:' + manual.key], undefined)
    assert.equal(state.workers[1].run.steering, undefined)
    assert.equal(state.peerGuards, undefined)
    assert.equal(state.messages[0].attempt, undefined)
    assert.equal(state.messages[0].state, 'sent')
    assert.deepEqual(state.workers[1].chat, [])
  }
  assert.deepEqual(calls, [])

  to.codex = original
  work.accountChanged = true
  c.pump(p)
  await assert.rejects(act('chat', manual), /sign-in changed/)
  await flush()
  assert.deepEqual(calls, [])
  work.accountChanged = false
  c.pump(p)
  await flush()
  assert.equal(m.state, 'received')
  assert.equal(m.attempt, to.run.key)
  assert.match(calls[0].params.input[0].text, /Private report/)
  await act('chat', manual)
  assert.deepEqual(
    calls.map(({ account, method, params }) => [account, method, params.threadId]),
    [
      ['work', 'turn/steer', 'same'],
      ['work', 'turn/steer', 'same'],
    ],
  )
})

test('after restart, a conflicting sender handle holds both kinds of report but allows manual traffic', async (t) => {
  const { db, boot, rule, finish } = fixture(t, { accounts: true })
  const initial = await rule({ includeResult: true })
  finish()
  await rule({ expectedRule: initial, defer: false, includeResult: true })
  finish()
  const [stored] = db.load()
  stored.workers[0].codex = qualify('work', 'replacement')
  db.save(stored)
  const { p, from, to, c, work, act } = boot()
  const [immediate, later] = p.messages
  const [visible] = c.snapshot().projects
  assert.equal(visible.workers[0].threadAccountMismatch, true)
  assert.equal(nextDelivery(visible, to.id), undefined)
  assert.deepEqual(deferredFor(visible, to.id), [])

  // The raw rows do not have the derived snapshot flag. Exercise both
  // dispatch paths against those actual rows, with an offline RPC recorder.
  const requests = []
  t.mock.method(c, 'bind', async () => {})
  t.mock.method(c, 'observeCheckout', () => ({ branch: 'main', revision: 'fixture', dirty: false }))
  t.mock.method(work, 'rpc', async (method, params) => {
    requests.push({ method, params })
    if (method === 'turn/start') return { turn: { id: 'local-turn' } }
    if (method === 'turn/steer') return { turnId: params.expectedTurnId }
    if (method === 'thread/name/set') return {}
    throw Error('Unexpected provider request ' + method)
  })
  to.run = { key: id(), turn: 'active' }
  await act('pause', { paused: false })
  await flush()
  assert.deepEqual(requests, [])
  const send = (text, defer) =>
    act('message', { exactAddress: true, to: to.id, kind: 'message', text, defer })
  await send('Direct manual update', false)
  await flush()
  assert.deepEqual(
    requests.map(({ method }) => method),
    ['turn/steer'],
  )
  assert.match(requests[0].params.input[0].text, /Direct manual update/)
  to.run = null
  await send('Deferred manual update', true)
  await act('task', { worker: to.id, title: 'Review UI' })
  await flush()
  const submitted = requests.find((r) => r.method === 'turn/start')
  assert.ok(submitted)
  assert.match(JSON.stringify(submitted.params), /Deferred manual update/)
  assert.doesNotMatch(JSON.stringify(requests), /Private report/)
  assert.deepEqual(
    p.messages.filter((m) => !!m.completionRule),
    stored.messages,
  )
  assert.deepEqual(
    db.load()[0].messages.filter((m) => !!m.completionRule),
    stored.messages,
  )

  // Restoring the same owner releases the original records, not copies.
  from.codex = 'same'
  c.pump(p)
  await flush()
  assert.equal(immediate.state, 'received')
  assert.equal(later.state, 'sent')
  assert.deepEqual(deferredFor(p, to.id, undefined, c.queueMismatch), [later])
  assert.equal(requests.filter((r) => r.method === 'turn/steer').length, 2)
})

test('a sender conflict during binding releases the immediate reservation before any RPC', async (t) => {
  const { p, from, to, c, rule, finish, act, calls } = fixture(t, { accounts: true })
  await rule({ defer: false, includeResult: true })
  finish()
  const [m] = p.messages
  const gate = Promise.withResolvers()
  t.mock.method(c, 'bind', () => gate.promise)
  await act('pause', { paused: false })
  assert.equal(m.attempt, to.run.key)
  from.codex = qualify('work', 'replacement')
  gate.resolve()
  await flush()
  assert.deepEqual(calls, [])
  assert.equal(to.run, null)
  assert.equal(m.state, 'sent')
  assert.equal(m.attempt, undefined)
  assert.deepEqual(p.issues, [])
})

test('paused queue preview and resume checks prefer eligible messages over a held automatic update', async (t) => {
  const { db, c, to, rule, finish, act, boot, calls } = fixture(t, { accounts: true })
  await act('pauseWorker', { worker: to.id, expectedRevision: 0, paused: true })
  await rule({ defer: false })
  finish()
  const manual = await act('message', { kind: 'message', to: to.id, text: 'Directly from me' })
  const [before] = c.snapshot().projects
  const automatic = before.messages.find((m) => m.completionRule)
  assert.deepEqual(before.workers[1].resumeQueue.next, [automatic.id])
  assert.match(automatic.resumeVersion, /^[a-f0-9]{64}$/)
  const [stored] = db.load()
  stored.workers[0].codex = qualify('work', 'another')
  db.save(stored)
  const next = boot()
  const [current] = next.c.snapshot().projects
  assert.deepEqual(current.workers[1].resumeQueue.next, [manual])
  assert.equal(current.messages.find((m) => m.id === automatic.id).resumeVersion, undefined)
  await assert.rejects(
    next.act('resumeRecipient', {
      id: automatic.id,
      worker: to.id,
      expectedVersion: automatic.resumeVersion,
    }),
    /queue changed/,
  )
  assert.equal(next.to.queuePaused, true)
  const expectedVersion = current.messages.find((m) => m.id === manual).resumeVersion
  await next.act('resumeRecipient', { id: manual, worker: to.id, expectedVersion })
  assert.equal(next.to.queuePaused, false)
  assert.deepEqual(calls, [])
})

for (const changed of ['source', 'target']) {
  test('a replaced ' + changed + ' account cannot inherit report sharing after restart', async (t) => {
    const { db, boot, rule, calls, finish, p, to } = fixture(t, { accounts: true })
    const original = await rule({ includeResult: true })
    const deferred = finish()
    const saved = await rule({ includeResult: true, defer: false, expectedRule: original })
    const immediate = finish()
    assert.equal(nextDelivery(p, to.id).task, immediate.id)
    assert.equal(deferredFor(p, to.id)[0].task, deferred.id)
    const [stored] = db.load()
    const [connection] = stored.completionRules
    for (const row of [connection, ...stored.messages]) {
      assert.equal(row.fromAccount, 'default')
      assert.equal(row.toAccount, 'work')
    }
    // Model a stale database with valid thread and profile bindings but a
    // changed owner. The old human approval belongs to the original pair.
    const worker = stored.workers.find((w) => w.id === changed)
    worker.accountId = changed === 'target' ? 'default' : 'work'
    worker.codex = qualify(worker.accountId, 'replacement')
    db.save(stored)
    const next = boot()
    assert.equal(nextDelivery(next.p, to.id), undefined)
    assert.deepEqual(deferredFor(next.p, to.id), [])
    const job = next.finish()
    assert.equal(job.status, 'completed')
    assert.deepEqual(next.p.messages, stored.messages)
    assert.deepEqual(db.load()[0].messages, stored.messages)

    // Re-review starts a fresh rule for the new pair and never releases old reports.
    const renewed = await next.rule({ expectedRule: saved, includeResult: true })
    assert.notEqual(renewed, saved)
    const future = next.finish()
    assert.equal(nextDelivery(next.p, to.id), undefined)
    assert.deepEqual(
      deferredFor(next.p, to.id).map((m) => [m.task, m.completionRule]),
      [[future.id, renewed]],
    )
    assert.deepEqual(calls, [])
  })
}

test('a save failure holds automatic delivery and retry preserves the task’s peer limit', async (t) => {
  const { db, c, p, to, rule, finish, act, calls } = fixture(t, { accounts: true })
  const saved = await rule({ defer: false })
  const task = id()
  const root = 'task:' + task
  p.usage = {
    limits: { concurrent: 0, turns: 0, peer: 1 },
    roots: { [root]: { total: 1, turns: 1, peer: 1 } },
    workers: {},
    waits: {},
  }
  const start = t.mock.method(c, 'start', () => {})
  const save = t.mock.method(db, 'save', () => {
    throw Error('disk unavailable')
  })
  p.paused = false
  finish({ id: task })
  const [m] = p.messages
  assert.equal(m.usageRoot, root)
  assert.deepEqual(db.load()[0].messages, [])
  c.pump(p)
  const hold = c.runtimeWrites.hold(p)
  assert.ok(hold)
  assert.equal(start.mock.callCount(), 0)
  await assert.rejects(rule({ expectedRule: saved }), /Retry saving/)
  save.mock.restore()
  await act('retryStorage', { id: hold.id })
  const [stored] = db.load()
  assert.deepEqual(stored.messages, [m])
  assert.equal(stored.events.filter((e) => e.ref === m.id && e.kind === 'message').length, 1)
  const wait = p.usage.waits['worker:' + to.id]
  assert.equal(wait.kind, 'peer')
  assert.equal(wait.root, root)
  assert.equal(wait.message, m.id)
  assert.equal(start.mock.callCount(), 0)
  await act('usageRenew', { root, total: 1 })
  assert.equal(start.mock.callCount(), 1)
  assert.equal(start.mock.calls[0].arguments[3], m)
  assert.deepEqual(calls, [])
})

test('review uses the approved rule at acceptance, excludes superseded results and obeys replay', async (t) => {
  const { c, p, from, rule, act, finish, boot } = fixture(t)
  const original = await rule({ includeResult: true })
  const task = finish({ review: true, files: 'private.txt', context: 'Private context' })
  await act('resolve', { id: p.issues[0].id, revise: true, answer: 'Accept result' })
  assert.deepEqual(p.messages, [])
  c.complete(p, from, task, 'Revised report')
  const accept = { key: id(), id: p.issues[0].id, answer: 'Accept result' }
  await rule({ expectedRule: original, note: 'Check final build.' })
  await act('resolve', accept)
  const next = boot()
  await next.act('resolve', accept)
  assert.equal(next.p.messages.length, 1)
  const [m] = next.p.messages
  assert.equal(m.completionRule, original)
  assert.equal(m.task, task.id)
  assert.deepEqual(deferredPayload(next.p, [m]), [
    {
      id: m.id,
      from: from.name,
      kind: 'message',
      text: 'Automatic update · Completed “Build project”\n\nCheck final build.',
    },
  ])
})

test('a generated update ID cannot stand in for an older client’s manual send or reply', async (t) => {
  const { p, db, rule, finish, from, to, act, boot } = fixture(t)
  await rule({ includeResult: true })
  finish()
  const [automatic] = p.messages
  const message = { from: to.id, to: from.id, kind: 'message', text: 'For the builder', defer: true }
  const key = id()
  assert.equal(await act('message', { key, ...message }), key)
  // Older clients persisted the send and the request receipt separately.
  delete p.calls['action:' + key]
  db.save(p)
  const next = boot()
  const before = structuredClone(next.p.messages)
  await assert.rejects(next.act('message', { key: automatic.id, ...message }), /new request key/)
  await assert.rejects(next.act('ack', { key: automatic.id, id: key, result: 'Done' }), /new request key/)
  assert.equal(await next.act('message', { key, ...message }), key)
  assert.equal(await boot().act('message', { key, ...message }), key)
  const [stored] = db.load()
  assert.equal(stored.calls['action:' + automatic.id], undefined)
  assert.deepEqual(stored.messages, before)
})

test('a repeated completion cannot backfill earlier tasks or revive a cancelled assignment', async (t) => {
  const { c, p, from, rule, finish, boot } = fixture(t)
  const earlier = finish({}, 'Original result')
  const cancelled = { ...earlier, id: id(), status: 'cancelled', result: undefined }
  p.tasks.push(cancelled)
  await rule({ includeResult: true })
  c.complete(p, from, earlier, 'Duplicate observation')
  c.complete(p, from, cancelled, 'Too late')
  const pending = finish({ review: true }, 'For review')
  c.complete(p, from, pending, 'Late second report')
  const next = boot()
  assert.deepEqual(next.p.messages, [])
  assert.equal(next.p.tasks[0].result, 'Original result')
  assert.equal(next.p.tasks[1].status, 'cancelled')
  assert.equal(next.p.tasks[1].result, undefined)
  assert.equal(next.p.issues.length, 1)
  assert.equal(next.p.tasks[2].result, 'For review')
  assert.equal(next.p.issues[0].result, 'For review')
})

test('only the current task and its actual account can trigger a direct observation', async (t) => {
  const { c, p, from, to, rule, finish } = fixture(t, { accounts: true })
  await rule({ includeResult: true })
  const task = { id: id(), worker: from.id, title: 'Current task', status: 'working', deps: [] }
  p.tasks.push(task)
  c.complete(p, from, { ...task }, 'Detached task')
  c.complete(p, to, task, 'Different worker')
  finish({ attempts: [{ id: id(), worker: from.id, status: 'completed', accountId: 'work' }] })
  assert.deepEqual(p.messages, [])
  const verified = finish({ attempts: [{ id: id(), worker: from.id, status: 'completed' }] })
  assert.deepEqual(
    p.messages.map((m) => m.task),
    [verified.id],
  )
})

test('interrupted or duplicated turns cannot release an update before review or replay it afterwards', async (t) => {
  const { c, p, from, rule, act, boot, calls } = fixture(t, { accounts: true })
  await rule({ includeResult: true })
  const task = {
    id: id(),
    worker: from.id,
    title: 'Audit a change',
    review: true,
    deps: [],
    status: 'working',
  }
  p.tasks.push(task)
  from.run = { key: id(), task: task.id, turn: 'old', output: 'Incomplete work' }
  await c.finish(p, from, { id: 'old', status: 'interrupted' })
  assert.equal(task.status, 'interrupted')
  assert.deepEqual(p.messages, [])
  await act('resolve', { id: p.issues[0].id, answer: 'Resume' })
  task.status = 'working'
  from.run = { key: id(), task: task.id, turn: 'new', output: 'Approved work' }
  await c.finish(p, from, { id: 'old', status: 'completed' })
  assert.equal(task.status, 'working')
  const finish = () => c.finish(p, from, { id: 'new', status: 'completed' })
  await Promise.all([finish(), finish()])
  assert.equal(task.status, 'blocked')
  assert.equal(p.issues.filter((i) => i.kind === 'review').length, 1)
  assert.deepEqual(p.messages, [])
  const accept = { key: id(), id: p.issues[0].id, answer: 'Accept result' }
  const next = boot()
  await Promise.all([next.act('resolve', accept), next.act('resolve', accept)])
  await next.c.finish(next.p, next.from, { id: 'new', status: 'completed' })
  const current = boot()
  await current.act('resolve', accept)
  assert.equal(current.p.messages.length, 1)
  assert.match(current.p.messages[0].text, /Approved work/)
  assert.doesNotMatch(current.p.messages[0].text, /Incomplete work/)
  assert.deepEqual(calls, [])
})

test('only rules committed before acceptance participate, even with overlapping requests', async (t) => {
  const { p, rule, finish, act, boot } = fixture(t)
  const review = () => finish({ review: true })
  const accept = () => act('resolve', { id: p.issues[0].id, answer: 'Accept result' })
  const earlier = review()
  const [, first] = await Promise.all([accept(), rule({ includeResult: true })])
  assert.equal(earlier.status, 'completed')
  assert.deepEqual(p.messages, [])
  const later = review()
  await Promise.all([rule({ expectedRule: first, note: 'New checks' }), accept()])
  const { messages } = boot().p
  assert.equal(messages.length, 1)
  assert.equal(messages[0].task, later.id)
  assert.equal(messages[0].completionRule, first)
  assert.match(messages[0].text, /New checks/)
  assert.doesNotMatch(messages[0].text, /Private report/)
})

for (const mismatch of ['review author', 'report text', 'attempt account']) {
  test('a restored ' + mismatch + ' mismatch cannot forward private work at acceptance', async (t) => {
    const { db, boot, rule, finish, from, to, calls } = fixture(t, { accounts: true })
    await rule({ includeResult: true })
    const job = finish({ review: true })
    const [stored] = db.load()
    if (mismatch === 'review author') stored.issues[0].worker = to.id
    if (mismatch === 'report text') stored.tasks[0].result = 'Different private report'
    if (mismatch === 'attempt account')
      stored.tasks[0].attempts = [{ id: id(), worker: from.id, accountId: 'work', status: 'completed' }]
    db.save(stored)
    const next = boot()
    await next.act('resolve', { id: stored.issues[0].id, answer: 'Accept result' })
    const [after] = db.load()
    assert.equal(after.tasks[0].status, 'completed')
    assert.deepEqual(after.messages, [])
    assert.ok(after.events.some((e) => e.ref === job.id && e.text === 'Skipped automatic update'))
    assert.deepEqual(calls, [])
  })
}

test('an unconfirmed automatic steer stays held across restart until explicit retry', async (t) => {
  const { c, p, to, rule, finish, act, boot, work, calls } = fixture(t, { accounts: true })
  await rule({ defer: false })
  finish()
  const [original] = p.messages
  const pending = Promise.withResolvers()
  const rpc = t.mock.method(work, 'rpc', () => pending.promise)
  to.run = { key: id(), turn: 'active' }
  await act('pause', { paused: false })
  assert.equal(rpc.mock.callCount(), 1)
  assert.equal(original.attempt, to.run.key)
  // The recipient finished before the steer acknowledgement was observed.
  await c.finish(p, to, { id: 'active', status: 'completed' })
  c.recover('Connection lost', 'work')
  pending.resolve({ turnId: 'active' })
  await flush()
  assert.equal(rpc.mock.callCount(), 1)
  assert.equal(original.failed, true)
  const next = boot()
  next.c.pump(next.p)
  const [message] = next.p.messages
  assert.equal(message.id, original.id)
  assert.equal(message.state, 'sent')
  assert.equal(next.p.issues.length, 1)
  assert.equal(next.p.issues[0].message, original.id)
  assert.deepEqual(calls, [])
  next.to.run = { key: id(), turn: 'restored' }
  const retry = { key: id(), id: next.p.issues[0].id, answer: 'Resume' }
  await next.act('resolve', retry)
  await flush()
  await next.act('resolve', retry)
  assert.equal(message.state, 'received')
  assert.equal(message.attempt, next.to.run.key)
  assert.equal(next.p.messages.length, 1)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].params.expectedTurnId, 'restored')
})

test('planning turns and ambiguous task receipts do not trigger a report', async (t) => {
  const { p, rule, finish, from } = fixture(t)
  await rule({ includeResult: true })
  const plan = finish({ planOnly: true })
  assert.equal(plan.status, 'completed')
  const collision = id()
  p.tasks.push({ id: collision, worker: from.id, title: 'Prior task', deps: [], status: 'cancelled' })
  finish({ id: collision })
  assert.deepEqual(p.messages, [])
  const next = finish()
  assert.deepEqual(
    p.messages.map((m) => m.task),
    [next.id],
  )
})

test('automatic title and report limits cannot split surrogate pairs', async (t) => {
  const { db, rule, finish } = fixture(t)
  await assert.rejects(rule({ note: '\ud800' }), /delivery settings/)
  await rule({ includeResult: true })
  const title = 'a'.repeat(239)
  const report = 'b'.repeat(2399)
  finish({ title: title + '📦more' }, report + '📦more')
  const [m] = db.load()[0].messages
  assert.ok(m.text.isWellFormed())
  assert.ok(m.text.includes(title) && m.text.includes(report))
  assert.ok(!m.text.includes('more'))
})

test('archiving and restoring a sender keeps queued receipts but never recreates its rules on replay', async (t) => {
  const { p, rule, act, from, to, finish, boot } = fixture(t)
  const key = id()
  const original = await rule({ key })
  finish()
  const [queued] = p.messages
  await assert.rejects(act('archive', { id: to.id }), /outstanding messages/)
  await act('archive', { id: from.id })
  await act('restore', { id: from.id })
  const next = boot()
  assert.equal(await next.rule({ key }), original)
  assert.deepEqual(next.p.completionRules, [])
  next.finish()
  assert.deepEqual(next.p.messages, [queued])
})

test('missing saved profile approvals cannot become Default in a simulated project', async (t) => {
  const { db, boot, from, to, act, rule, calls } = fixture(t, { demo: true })
  await rule({ defer: false, includeResult: true })
  await act('pauseWorker', { worker: to.id, expectedRevision: 0, paused: true })
  const work = await act('task', { worker: from.id, title: 'Example' })
  await act('complete', { id: work })
  const [stored] = db.load()
  delete stored.completionRules[0].fromAccount
  delete stored.messages[0].toAccount
  db.save(stored)
  const next = boot()
  await next.act('pauseWorker', { worker: to.id, expectedRevision: 1, paused: false })
  const later = await next.act('task', { worker: from.id, title: 'Another example' })
  await next.act('complete', { id: later })
  assert.deepEqual(next.p.messages, stored.messages)
  assert.equal(next.p.messages[0].state, 'sent')
  assert.deepEqual(next.to.chat, [])
  assert.deepEqual(calls, [])
})

test('demo simulates only fresh completions and honors queue pauses without any transport calls', async (t) => {
  const { p, from, to, act, rule, calls } = fixture(t, { demo: true })
  const old = await act('task', { worker: from.id, title: 'Already finished' })
  await act('complete', { id: old })
  const work = await act('task', { worker: from.id, title: 'Now running' })
  await rule({ defer: false })
  assert.deepEqual(p.messages, [])
  await act('pauseWorker', { worker: to.id, expectedRevision: 0, paused: true })
  const done = { key: id(), id: work, result: 'Built' }
  await act('complete', done)
  await act('complete', done)
  assert.equal(p.messages.length, 1)
  const [m] = p.messages
  assert.equal(m.task, work)
  assert.equal(m.state, 'sent')
  await act('pause', { paused: true })
  await act('pauseWorker', { worker: to.id, expectedRevision: 1, paused: false })
  assert.equal(m.state, 'sent')
  await act('pause', { paused: false })
  assert.equal(m.state, 'received')
  assert.equal(to.chat.length, 1)
  await act('ack', { id: m.id, result: 'Verified' })
  assert.equal(m.state, 'acted')
  assert.equal(p.messages.length, 1)
  assert.deepEqual(calls, [])
})

test('one-time receipts require both thread owners and wait for the original recipient sign-in', async (t) => {
  const { p, c, act, boot, from, to, calls } = fixture(t, { accounts: true })
  function create(defer) {
    return act('task', {
      worker: from.id,
      title: 'Check results',
      completionUpdate: {
        mode: 'once',
        from: from.id,
        to: to.id,
        endpoints: [from, to].map((w) => [w.id, w.name, w.role, w.accountId ?? 'default']),
        note: '',
        defer,
        includeResult: true,
      },
    })
  }
  const correct = to.codex
  to.codex = 'same'
  await assert.rejects(create(false), /accounts/)
  to.codex = correct
  const blocked = await create(true)
  to.codex = 'same'
  c.complete(
    p,
    from,
    p.tasks.find((t) => t.id === blocked),
    'Skip this',
  )
  assert.deepEqual(p.messages, [])
  to.codex = correct
  for (const defer of [true, false]) {
    const key = await create(defer)
    c.complete(
      p,
      from,
      p.tasks.find((t) => t.id === key),
      'Private report',
    )
  }
  assert.equal(p.messages.length, 2)
  assert.ok(p.messages.every((m) => m.oneTime && m.toAccount === 'work' && m.fromAccount === 'default'))
  const next = boot()
  const [immediate, later] = next.p.messages
  next.to.run = { key: id(), turn: id() }
  next.to.codex = 'same'
  await next.act('pause', { paused: false })
  const pending = () => deferredFor(next.p, next.to.id, undefined, next.c.queueMismatch)
  for (const mismatch of ['recipient', 'sender', 'sign-in']) {
    next.to.codex = mismatch === 'recipient' ? 'same' : correct
    next.from.codex = mismatch === 'sender' ? qualify('work', 'different') : 'same'
    next.work.accountChanged = mismatch === 'sign-in'
    next.c.pump(next.p)
    await flush()
    assert.deepEqual(calls, [])
    assert.deepEqual(next.p.messages, p.messages)
    if (mismatch !== 'sign-in') assert.deepEqual(pending(), [])
  }
  // The active turn can consume only the immediate update. A new assignment
  // cannot be dispatched to consume the deferred update during the hold.
  const run = next.to.run
  next.to.run = null
  const starts = t.mock.method(next.c, 'start', () => {})
  await next.act('task', { worker: next.to.id, title: 'Read the report' })
  assert.equal(starts.mock.callCount(), 0)
  next.to.run = run
  next.work.accountChanged = false
  next.c.pump(next.p)
  await flush()
  assert.equal(immediate.state, 'received')
  assert.deepEqual(pending(), [later])
  assert.equal(later.state, 'sent')
  assert.deepEqual(
    calls.map(({ account, method, params }) => [account, method, params.threadId]),
    [['work', 'turn/steer', 'same']],
  )
  assert.match(calls[0].params.input[0].text, /Private report/)
})

test('restored invalid origins or settings cannot create an unbound automatic report', async (t) => {
  const { db, rule, boot } = fixture(t)
  await rule({ includeResult: true })
  const [valid] = db.load()
  for (const change of [
    { id: undefined },
    { id: '' },
    { origin: null },
    { origin: 'bad origin' },
    { defer: undefined },
    { paused: 0 },
    { includeResult: 'true' },
    { note: '\ud800' },
  ]) {
    db.save({ ...valid, completionRules: [{ ...valid.completionRules[0], ...change }] })
    const next = boot()
    const task = next.finish()
    assert.equal(task.status, 'completed')
    assert.deepEqual(next.p.messages, [])
    assert.ok(next.p.events.some((e) => e.ref === task.id && e.text === 'Skipped automatic update'))
  }
})

test('duplicate stored directions cannot overfill a queue or suppress an unrelated connection', async (t) => {
  const { p, db, act, rule, to, from, boot } = fixture(t)
  const other = { id: 'other', name: 'Cole', role: 'QA', skin: 2, chat: [] }
  p.workers.push(other)
  await rule({ includeResult: true })
  await rule({ to: other.id, endpoints: [from, other].map((w) => [w.id, w.name, w.role, 'default']) })
  for (let i = 0; i < 7; i++)
    await act('message', { kind: 'message', to: to.id, defer: true, text: 'Queued ' + i })
  const [valid] = db.load()
  const [first] = valid.completionRules
  for (const duplicate of [
    first,
    { ...first, id: id(), paused: true },
    { ...first, id: id(), defer: false },
  ]) {
    db.save({ ...valid, completionRules: [...valid.completionRules, duplicate] })
    const next = boot()
    const task = next.finish()
    assert.equal(task.status, 'completed')
    assert.deepEqual(
      next.p.messages.filter((m) => m.to === to.id),
      valid.messages,
    )
    assert.deepEqual(
      next.p.messages.filter((m) => m.task === task.id).map((m) => m.to),
      [other.id],
    )
  }
})

test('losing a saved origin cannot release reports on restart, retry or manual replay', async (t) => {
  const { db, to, from, rule, finish, boot, calls } = fixture(t, { accounts: true })
  const saved = await rule({ includeResult: true })
  finish()
  await rule({ expectedRule: saved, defer: false, includeResult: true })
  finish()
  const [state] = db.load()
  const [direct, later] = state.messages
  delete direct.completionRule
  delete later.completionRule
  direct.failed = true
  state.issues.push({
    id: id(),
    at: Date.now(),
    worker: to.id,
    kind: 'delivery',
    message: direct.id,
    title: 'Unknown delivery',
    reason: 'Retry required',
  })
  db.save(state)
  const next = boot()
  await next.act('resolve', { id: state.issues[0].id, answer: 'Resume' })
  assert.equal(next.p.messages[0].failed, false)
  assert.equal(nextDelivery(next.p, to.id), undefined)
  assert.deepEqual(deferredFor(next.p, to.id), [])
  for (const row of state.messages)
    await assert.rejects(
      next.act('message', { key: row.id, from: from.id, to: to.id, kind: 'message', text: 'Manual' }),
      /new request key/,
    )
  const restarted = boot()
  restarted.to.run = { key: id(), turn: id() }
  await restarted.act('pause', { paused: false })
  await flush()
  assert.deepEqual(calls, [])
  const manual = await restarted.act('message', { from: from.id, to: to.id, kind: 'message', text: 'Manual' })
  await flush()
  assert.equal(restarted.p.messages.find((m) => m.id === manual).state, 'received')
  assert.equal(calls.length, 1)
  assert.doesNotMatch(JSON.stringify(calls), /Private report/)
  restarted.to.accountId = 'default'
  assert.equal(nextDelivery(restarted.p, to.id), undefined)
  assert.deepEqual(deferredFor(restarted.p, to.id), [])
})
