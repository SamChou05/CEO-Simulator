import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

// Both app-servers issue the same native IDs. Only the connection and the
// worker's durable account binding distinguish the two conversations.
const threadId = '11111111-1111-4111-8111-111111111111'
class Transport extends EventEmitter {
  online = true
  signedIn = true
  calls = []
  replies = []

  constructor(turnId) {
    super()
    this.turnId = turnId
  }
  async rpc(method, params) {
    this.calls.push({ method, params })
    if (method === 'thread/start' || method === 'thread/resume')
      return { thread: { id: threadId, status: { type: 'idle' } } }
    if (method === 'turn/start') return { turn: { id: this.turnId, status: 'inProgress' } }
    if (method === 'turn/steer') {
      if (this.steerGate) await this.steerGate.promise
      return { turnId: this.turnId }
    }
    return {}
  }
  sent(method) {
    return this.calls.filter((call) => call.method === method).map(({ params }) => params)
  }
  answer(id, result) {
    this.send({ id, result })
  }
  send(packet) {
    this.replies.push(packet)
  }
  requestApproval(command) {
    this.emit('request', {
      method: 'item/commandExecution/requestApproval',
      id: 7,
      params: { threadId, turnId: this.turnId, itemId: 'command', command },
    })
  }
  event(method, fields) {
    this.emit('event', { method, params: { threadId, turnId: this.turnId, ...fields } })
  }
  tokens(totalTokens) {
    this.event('thread/tokenUsage/updated', { tokenUsage: { total: { totalTokens }, last: { totalTokens } } })
  }
  finish(text) {
    this.event('item/completed', { item: { type: 'agentMessage', id: 'reply', text, phase: 'final_answer' } })
    this.emit('event', {
      method: 'turn/completed',
      params: { threadId, turn: { id: this.turnId, status: 'completed' } },
    })
  }
  disconnect() {
    this.online = false
    this.emit('offline', 'Default disconnected')
  }
}

async function fixture(t) {
  let store
  t.after(() => store?.close())
  const root = temporaryRepository(t)
  function start() {
    store?.close()
    store = new Store(join(root, '.git', 'relay.sqlite'))
    if (!store.load().length) store.save(makeProject('Local', root, 'main'))
    const turn = id()
    const a = new Transport(turn)
    const b = new Transport(turn)
    const pool = new CodexPool([
      { id: 'default', name: 'Default', client: a },
      { id: 'work', name: 'Work', client: b },
    ])
    const c = new Coordinator(store, pool, undefined, {
      observeCheckout: () => ({ branch: 'main', dirty: false }),
    })
    const [p] = c.projects
    const act = (type, data) => c.action({ type, project: p.id, key: id(), ...data })
    const usage = () => c.snapshot().projects[0].usage.workers
    return { p, act, usage, a, b, restart: start }
  }
  const f = start()
  const alice = await f.act('worker', { name: 'Alice', role: 'Developer' })
  const bob = await f.act('worker', { name: 'Bob', role: 'Developer', accountId: 'work' })
  const [first, second] = f.p.workers
  assert.equal(first.accountId ?? 'default', 'default')
  assert.equal(second.accountId, 'work')
  await f.act('task', { worker: alice, title: 'Default assignment' })
  await f.act('task', { worker: bob, title: 'Work assignment' })
  await flush()
  for (const [client, worker, title] of [
    [f.a, first, 'Default assignment'],
    [f.b, second, 'Work assignment'],
  ]) {
    const starts = client.sent('turn/start')
    assert.equal(starts.length, 1)
    assert.equal(starts[0].threadId, threadId)
    assert.equal(starts[0].input[0].text, title)
    assert.ok(worker.run?.turn)
  }
  return { ...f, alice, bob }
}

test('colliding native thread and turn IDs keep steering, peer messages, replies and usage on the right account', async (t) => {
  const { p, a, b, alice, bob, act, usage } = await fixture(t)
  await act('chat', { worker: alice, text: 'Default direction' })
  await act('message', { from: alice, to: bob, kind: 'message', text: 'Question for Work' })
  await flush()
  assert.equal(p.messages[0].state, 'received')
  assert.equal(a.sent('turn/steer')[0].input[0].text, 'Default direction')
  assert.match(b.sent('turn/steer')[0].input[0].text, /Question for Work/)
  for (const client of [a, b]) {
    const steers = client.sent('turn/steer')
    assert.equal(steers.length, 1)
    assert.equal(steers[0].threadId, threadId)
    assert.equal(steers[0].expectedTurnId, client.turnId)
  }
  b.tokens(37)
  a.tokens(11)
  b.tokens(37)
  b.finish('Work report')
  await flush()
  assert.equal(p.tasks[0].status, 'working')
  assert.equal(p.tasks[1].result, 'Work report')
  a.finish('Default report')
  await flush()
  assert.deepEqual(
    p.workers.map((w) => w.chat.at(-1).text),
    ['Default report', 'Work report'],
  )
  assert.deepEqual(
    usage().map((u) => [u.worker, u.turns, u.tokens]),
    [
      [alice, 1, 11],
      [bob, 1, 37],
    ],
  )
  assert.deepEqual(
    p.tasks.map((task) => task.attempts[0].meter.tokens),
    [11, 37],
  )
})

function approvals({ p, a, b, alice, bob }) {
  a.requestApproval('Default check')
  b.requestApproval('Work check')
  const issues = [alice, bob].map((worker) =>
    p.issues.find((i) => i.worker === worker && i.kind === 'permission' && !i.closed),
  )
  assert.deepEqual(
    issues.map((i) => i?.reason),
    ['Default check', 'Work check'],
  )
  assert.deepEqual(
    p.tasks.map((t) => t.status),
    ['blocked', 'blocked'],
  )
  return issues
}

test('matching numeric approval requests receive only their own decisions in reverse order', async (t) => {
  const f = await fixture(t)
  const [first, second] = approvals(f)
  await f.act('resolve', { id: second.id, answer: 'Decline' })
  assert.deepEqual(f.b.replies, [{ id: 7, result: { decision: 'decline' } }])
  assert.deepEqual(f.a.replies, [])
  assert.equal(f.p.tasks[0].status, 'blocked')
  await f.act('resolve', { id: first.id, answer: 'Allow once' })
  assert.deepEqual(f.a.replies, [{ id: 7, result: { decision: 'accept' } }])
  assert.deepEqual(
    f.p.tasks.map((t) => t.status),
    ['working', 'working'],
  )
})

test('losing Default interrupts only its turn and preserves Work’s pending approval and completion', async (t) => {
  const f = await fixture(t)
  const [first, second] = approvals(f)
  f.a.disconnect()
  await flush()
  assert.deepEqual(
    f.p.tasks.map((t) => t.status),
    ['interrupted', 'blocked'],
  )
  assert.equal(first.closed, 'Expired')
  assert.equal(second.closed, undefined)
  await assert.rejects(f.act('resolve', { id: first.id, answer: 'Allow once' }))
  await f.act('resolve', { id: second.id, answer: 'Decline' })
  assert.deepEqual(f.b.replies, [{ id: 7, result: { decision: 'decline' } }])
  assert.deepEqual(f.a.replies, [])
  f.b.finish('Still working')
  await flush()
  assert.deepEqual(
    f.p.tasks.map((t) => t.status),
    ['interrupted', 'completed'],
  )
  assert.equal(f.p.tasks[1].result, 'Still working')
})

test('Default disconnect cannot retire a pending Work steering receipt', async (t) => {
  const { p, a, b, bob, act } = await fixture(t)
  b.steerGate = Promise.withResolvers()
  const message = { key: id(), worker: bob, text: 'Inspect the Work checkout' }
  const delivery = act('chat', message)
  await flush()
  assert.equal(b.sent('turn/steer').length, 1)
  a.disconnect()
  b.steerGate.resolve()
  await delivery
  await act('chat', message)
  assert.equal(b.sent('turn/steer').length, 1)
  assert.equal(p.workers[1].chat.filter((row) => row.text === message.text).length, 1)
})

test('a fresh pool resumes the persisted Work thread without routing through Default', async (t) => {
  const first = await fixture(t)
  first.a.tokens(19)
  first.b.tokens(31)
  first.a.finish('A')
  first.b.finish('B')
  await flush()
  const { p, a, b, act, usage } = first.restart()
  assert.deepEqual(
    p.workers.map((w) => [w.id, w.accountId ?? 'default']),
    [
      [first.alice, 'default'],
      [first.bob, 'work'],
    ],
  )
  assert.equal(p.tasks[1].attempts[0].accountId, 'work')
  assert.deepEqual(
    usage().map((row) => row.tokens),
    [19, 31],
  )
  await act('task', { worker: first.bob, title: 'Follow up' })
  await flush()
  assert.equal(a.sent('thread/resume').length, 0)
  assert.equal(a.sent('turn/start').length, 0)
  assert.deepEqual(
    b.sent('thread/resume').map((args) => args.threadId),
    [threadId],
  )
  assert.equal(b.sent('thread/start').length, 0)
  assert.equal(b.sent('turn/start')[0].input[0].text, 'Follow up')
  b.finish('Follow-up result')
  await flush()
  assert.equal(p.tasks.at(-1).result, 'Follow-up result')
})

test('identical native IDs keep token breakdowns separate across accounts and restart', async (t) => {
  const { a, b, restart } = await fixture(t)
  const send = (client, inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens) => {
    const total = {
      totalTokens: inputTokens + outputTokens,
      inputTokens,
      cachedInputTokens,
      outputTokens,
      reasoningOutputTokens,
    }
    client.event('thread/tokenUsage/updated', { tokenUsage: { total, last: total } })
  }
  send(a, 10, 3, 2, 1)
  send(b, 90, 42, 6, 4)
  send(b, 90, 42, 6, 4)
  a.finish('A')
  b.finish('B')
  await flush()
  assert.deepEqual(
    [a, b].map((c) => c.sent('turn/start').length),
    [1, 1],
  )
  const { p, usage } = restart()
  const expected = [
    { inputTokens: 10, cachedInputTokens: 3, outputTokens: 2, reasoningTokens: 1 },
    { inputTokens: 90, cachedInputTokens: 42, outputTokens: 6, reasoningTokens: 4 },
  ]
  assert.deepEqual(
    usage().map((m) => m.tokens),
    [12, 96],
  )
  assert.deepEqual(
    usage().map((m) => m.breakdown),
    expected,
  )
  assert.deepEqual(
    p.tasks.map((task) => task.attempts[0].meter.breakdown),
    expected,
  )
})

test('identical native thread, turn and command IDs keep separate evidence through restart', async (t) => {
  const { a, b, restart } = await fixture(t)
  const item = { type: 'commandExecution', command: 'npm test', id: 'shared-command' }
  const outputs = ['Default tests passed', 'Work tests passed']
  for (const [i, client] of [a, b].entries()) {
    client.event('item/started', { item: { ...item, status: 'inProgress' } })
    client.event('item/completed', {
      item: { ...item, status: 'completed', exitCode: 0, aggregatedOutput: outputs[i] },
    })
    client.finish('Reviewed')
  }
  await flush()
  const next = restart()
  const [first, second] = next.p.tasks
  assert.equal(first.attempts[0].turn, second.attempts[0].turn)
  for (const [i, task] of next.p.tasks.entries()) {
    const [source] = task.attempts
    const scope = { worker: source.worker, task: task.id, attempt: source.id, turn: source.turn }
    const { commands } = await next.act('attemptCommands', scope)
    assert.deepEqual(
      commands.map((e) => [e.ref, e.detail]),
      [[item.id, item.command + '\n' + outputs[i]]],
    )
    const other = i ? first : second
    await assert.rejects(next.act('attemptCommands', { ...scope, worker: other.worker }), /ambiguous/)
  }
  for (const client of [next.a, next.b]) assert.equal(client.sent('turn/start').length, 0)
})
