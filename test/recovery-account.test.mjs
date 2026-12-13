import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { stopBinding } from '../server/recovery/index.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

// Both native accounts return identical provider IDs. Keep their actual
// dispatched inputs across a coordinator restart, with distinct final replies.
async function interrupted(t, { approval = false } = {}) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Local', temporaryRepository(t), 'main')
  db.save(seed)
  const threadId = id()
  const turn = id()
  const calls = []
  const inputs = new Map()
  const hooks = {}
  function transport(account) {
    return Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method, params) {
        calls.push({ account, method, thread: params.threadId })
        if (method === 'thread/start' || method === 'thread/resume' || method === 'thread/read')
          return { thread: { id: threadId, cwd: seed.cwd, status: { type: 'idle' } } }
        if (method === 'turn/start') {
          inputs.set(account, {
            type: 'userMessage',
            id: 'input',
            clientId: params.clientUserMessageId,
            content: params.input,
          })
          return { turn: { id: turn, status: 'inProgress' } }
        }
        if (method === 'thread/turns/list') return { data: [{ id: turn, threadId, status: 'completed' }] }
        if (method === 'thread/items/list') {
          await hooks.onItems?.()
          const reply = { type: 'agentMessage', id: 'reply', phase: 'final_answer', text: account + ' reply' }
          return { data: [reply, inputs.get(account)].map((item) => ({ turnId: turn, threadId, item })) }
        }
        assert.equal(method, 'thread/name/set')
        return {}
      },
    })
  }
  let c, primary
  function start() {
    primary = transport('default')
    const pool = new CodexPool([
      { id: 'default', name: 'Default', client: primary },
      { id: 'work', name: 'Work', client: transport('work') },
    ])
    c = new Coordinator(db, pool, undefined, {
      observeCheckout: () => ({ branch: 'main', revision: 'a'.repeat(40), dirty: false }),
    })
    return c.projects.find((p) => p.id === seed.id)
  }
  const act = async (type, fields) => {
    const result = await c.action({ type, project: seed.id, key: id(), ...fields })
    await flush()
    return result
  }
  const initial = start()
  if (!approval) {
    const worker = await act('worker', { name: 'Default', role: 'Developer' })
    await act('task', { worker, title: 'First assignment' })
    await c.finish(initial, initial.workers[0], { id: turn, status: 'completed' })
    await flush()
  }
  const worker = await act('worker', { name: 'Work', role: 'Developer', accountId: 'work' })
  const task = await act('task', { worker, title: 'Review changes' })
  const p = start()
  const owner = p.workers.find((w) => w.id === worker)
  const row = p.tasks.find((t) => t.id === task)
  const [attempt] = row.attempts
  assert.equal(row.status, 'interrupted')
  assert.equal(attempt.turn, turn)
  assert.equal(attempt.accountId, 'work')
  assert.equal(attempt.recovery.thread, owner.codex)
  assert.match(owner.codex, /^acct:work:/)
  const scope = { task, worker, attempt: attempt.id }
  const expectedAssignmentVersion = c
    .snapshot()
    .projects.find((x) => x.id === p.id)
    .tasks.find((t) => t.id === task).assignmentVersion
  const target = { ...scope, turn, expectedAssignmentVersion }
  calls.length = 0
  return {
    c,
    p,
    db,
    act,
    primary,
    owner,
    attempt,
    scope,
    threadId,
    calls,
    hooks,
    read: () => act('readRecovery', scope),
    review: () => act('reviewRecovery', target),
    recover: (review) => act('recoverResult', { ...target, review }),
  }
}

test('colliding native turns keep peer receipts and the recovered result on the original account', async (t) => {
  const f = await interrupted(t)
  const { p, act, owner, scope, threadId, calls } = f
  const [other] = p.workers
  assert.equal(other.codex, threadId)
  assert.equal(p.tasks[0].attempts[0].turn, f.attempt.turn)
  const send = (to) => act('message', { to, kind: 'message', defer: true, text: 'private ' + to })
  const wanted = await send(owner.id)
  const unrelated = await send(other.id)
  await assert.rejects(act('readRecovery', { ...scope, worker: other.id }))
  const blocked = await f.review()
  assert.equal(blocked.eligible, false)
  assert.equal(blocked.peerHold.worker, owner.id)
  assert.deepEqual(
    blocked.peerHold.messages.map((m) => m.id),
    [wanted],
  )
  assert.doesNotMatch(JSON.stringify(blocked), /private/)
  assert.equal(calls.length, 0)
  assert.equal((await f.read()).reply, 'work reply')
  await act('dismissDeferred', { id: wanted })
  const report = await f.review()
  assert.ok(report.eligible, report.reason)
  assert.equal(report.thread, owner.codex)
  assert.equal(report.reply, 'work reply')
  const issue = await f.recover(report.review)
  const [saved] = f.db.load()
  assert.equal(saved.issues[0].id, issue)
  assert.equal(saved.issues[0].worker, owner.id)
  assert.equal(saved.issues[0].result, 'work reply')
  assert.equal(saved.tasks[1].status, 'blocked')
  assert.equal(saved.messages.find((m) => m.id === unrelated).state, 'sent')
  assert.ok(
    calls.length &&
      calls.every(
        (x) =>
          x.account === 'work' &&
          x.thread === threadId &&
          ['thread/read', 'thread/turns/list', 'thread/items/list'].includes(x.method),
      ),
  )
})

test('a colliding turn on the same account, an unknown owner or any duplicate Relay attempt still blocks recovery', async (t) => {
  const f = await interrupted(t)
  const other = f.p.tasks[0].attempts[0]
  for (const collision of [
    { ...f.attempt, id: id() },
    { ...other, id: undefined },
    { ...other, worker: 'missing' },
    { ...other, accountId: 'work' },
    { ...other, recovery: { thread: f.owner.codex } },
    { ...other, id: f.attempt.id, turn: id() },
  ]) {
    f.p.messages.push({ id: id(), state: 'acted', attempts: [collision] })
    const result = await f.review()
    assert.equal(result.eligible, false)
    assert.match(result.reason, /uniquely bound/)
    f.p.messages.pop()
  }
  assert.equal(f.calls.length, 0)
  const report = await f.review()
  assert.ok(report.eligible)
  other.id = f.attempt.id
  await assert.rejects(f.recover(report.review), /uniquely bound/)
})

test('a pending approval with the same native IDs only clears the turn conflict on a proven separate account', async (t) => {
  const f = await interrupted(t, { approval: true })
  const other = makeProject('Separate', temporaryRepository(t), 'main')
  f.c.projects.push(other)
  const worker = await f.act('worker', { project: other.id, name: 'Default', role: 'Developer' })
  await f.act('task', { project: other.id, worker, title: 'Other work' })
  const turnId = f.attempt.turn
  f.primary.emit('request', {
    method: 'item/commandExecution/requestApproval',
    id: 7,
    params: { threadId: f.threadId, turnId, itemId: 'pending', command: 'fixture' },
  })
  await flush()
  const [request] = f.c.requests.values()
  assert.equal(request.issue.kind, 'permission')
  assert.equal(request.turn, turnId)
  assert.equal(request.thread, f.threadId)
  const denied = async () => {
    const report = await f.review()
    assert.equal(report.eligible, false)
    assert.match(report.reason, /pending requests/)
  }
  for (const [object, key, value] of [
    [other, 'cwd', f.p.cwd],
    [request, 'thread', undefined],
    [request, 'thread', f.owner.codex],
    [request, 'w', undefined],
    [request.w, 'accountId', 'work'],
    [request.run, 'key', f.attempt.id],
    [request.issue, 'worker', f.owner.id],
    [request.issue, 'task', f.scope.task],
  ]) {
    const old = object[key]
    object[key] = value
    await denied()
    object[key] = old
  }
  const report = await f.review()
  assert.ok(report.eligible, report.reason)
  await f.recover(report.review)
  assert.equal(f.c.requests.size, 1)
  assert.ok(!request.issue.closed)
})

test('Check turn rejects a changed account or thread before reading and after an asynchronous read', async (t) => {
  const f = await interrupted(t)
  const { p, scope, owner, attempt, threadId, hooks, calls } = f
  const stop = () => stopBinding(p, { ...scope, stop: {} })
  for (const [row, key, value] of [
    [attempt, 'accountId', 'default'],
    [attempt.recovery, 'thread', threadId],
  ]) {
    const old = row[key]
    row[key] = value
    const count = calls.length
    assert.throws(stop, /original worker/)
    await assert.rejects(f.read(), /original worker/)
    assert.equal(calls.length, count)
    row[key] = old
    hooks.onItems = () => {
      row[key] = value
    }
    await assert.rejects(f.read(), /original worker/)
    row[key] = old
  }
  hooks.onItems = () => {
    delete attempt.recovery
  }
  await assert.rejects(f.read(), /thread changed/)
  delete hooks.onItems
  // Old attempts can lack a recovery binding. The recorded account is still authoritative.
  assert.equal(stop().threadId, owner.codex)
  assert.equal((await f.read()).reply, 'work reply')
  Object.assign(owner, { accountId: 'default', codex: threadId })
  await assert.rejects(f.read(), /original worker/)
  assert.ok(calls.every((x) => x.account === 'work'))
})

test('a legacy default turn cannot follow its worker to a different account', async (t) => {
  const { p, act, calls, owner, threadId } = await interrupted(t)
  const [worker] = p.workers
  const [task] = p.tasks
  const [attempt] = task.attempts
  task.status = attempt.status = 'interrupted'
  delete task.result
  delete attempt.accountId
  delete attempt.recovery
  const scope = { task: task.id, worker: worker.id, attempt: attempt.id }
  const stop = () => stopBinding(p, { ...scope, stop: {} })
  assert.equal(stop().threadId, threadId)
  assert.equal((await act('readRecovery', scope)).reply, 'default reply')
  calls.length = 0
  Object.assign(worker, { accountId: owner.accountId, codex: owner.codex })
  assert.throws(stop, /original worker/)
  await assert.rejects(act('readRecovery', scope), /original worker/)
  assert.equal(calls.length, 0)
})
