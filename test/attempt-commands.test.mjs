import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { attemptCommands } from '../server/attempt-commands.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const scope = { task: 'assignment', attempt: 'attempt', worker: 'dev', turn: "turn'1" }
const command = 'printf "🌱"\nnode --test'

function event(ref, log = {}, receipt = {}) {
  return {
    id: 'log-' + ref,
    kind: 'command',
    worker: scope.worker,
    ref,
    at: 150,
    text: 'Command finished',
    detail: command + '\noutput',
    commandReceipt: {
      task: scope.task,
      attempt: scope.attempt,
      turn: scope.turn,
      exitCode: 0,
      commandLength: command.length,
      truncated: false,
      ...receipt,
    },
    ...log,
  }
}

function fixture(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const p = makeProject('Example', '/fixture', 'main')
  p.workers.push({ id: scope.worker, name: 'Dev', chat: [] }, { id: 'peer', name: 'Peer', chat: [] })
  const attempt = {
    id: scope.attempt,
    turn: scope.turn,
    worker: scope.worker,
    startedAt: 100,
    endedAt: 200,
    status: 'completed',
  }
  const task = {
    id: scope.task,
    worker: scope.worker,
    title: 'Test',
    status: 'completed',
    attempts: [attempt],
  }
  p.tasks.push(task)
  const read = (overrides) => attemptCommands(store, p, { ...scope, ...overrides })
  return { store, p, task, attempt, read }
}

test('read-only coordinator action uses only durable receipts in the exact project and turn beyond recent activity', async (t) => {
  const { store, p } = fixture(t)
  const first = event('one', { at: 100 })
  const last = event(
    'two',
    { at: 200, text: 'Command failed', detail: command + '\n' + 'x'.repeat(3000) },
    { exitCode: null, truncated: true },
  )
  p.events = [event('unsaved')]
  store.save(p, [
    event('one', { text: 'Running command', commandReceipt: undefined }),
    { ...first, extra: 'private', commandReceipt: { ...first.commandReceipt, extra: 'private' } },
    last,
    event('one', { worker: 'peer' }),
    event('one', { kind: 'reply' }),
    event('one', {}, { task: 'different' }),
    event('one', {}, { attempt: 'different' }),
    event('one', {}, { turn: 'different' }),
    ...Array.from({ length: 220 }, (_, i) => event('other-' + i, { commandReceipt: undefined })),
  ])
  store.save(makeProject('Example', '/other', 'main'), [event('one'), event('unrelated')])
  store.history = () => assert.fail('must not load project history')
  let changes = 0
  const c = new Coordinator(store, new EventEmitter(), () => changes++)
  const before = structuredClone(c.projects)
  store.db.exec('PRAGMA query_only = ON')
  const result = await c.action({ type: 'attemptCommands', project: p.id, key: id(), ...scope })
  assert.deepEqual(result, { ...scope, commands: [last, first], more: false })
  assert.deepEqual(c.projects, before)
  assert.equal(changes, 0)
})

test('latest 50 in durable sequence order, excluding duplicate item refs even across the cutoff', (t) => {
  const { store, p, read } = fixture(t)
  const rows = Array.from({ length: 50 }, (_, i) => event('cmd-' + i))
  store.save(p, [event('duplicate'), ...rows, event('duplicate', { id: 'replay' })])
  assert.deepEqual(read(), { ...scope, commands: rows.toReversed(), more: false })
  const latest = event('latest')
  store.save(p, [
    latest,
    ...Array.from({ length: 70 }, (_, i) => event('bad-' + i, {}, { commandLength: -1 })),
  ])
  assert.deepEqual(read(), { ...scope, commands: [latest, ...rows.toReversed().slice(0, 49)], more: true })
})

test('invalid history, malformed metadata, inconsistent boundaries and unbound activity supply no evidence', (t) => {
  const { store, p, read } = fixture(t)
  const logs = [
    { id: null },
    { ref: ' ' },
    { ref: 'x'.repeat(513) },
    { at: 99 },
    { at: 201 },
    { at: '150' },
    { text: 'Running command' },
    { detail: null },
    { detail: command + '\n' + 'x'.repeat(3001) },
    { detail: ' '.repeat(command.length) + '\noutput' },
    { commandReceipt: null },
  ]
  const receipts = [
    { exitCode: undefined },
    { exitCode: '0' },
    { exitCode: 0.5 },
    { commandLength: 0 },
    { commandLength: command.length - 1 },
    { commandLength: '2' },
    { truncated: null },
    { truncated: 1 },
  ]
  store.save(p, [
    ...logs.map((log, i) => event('bad-log-' + i, log)),
    ...receipts.map((receipt, i) => event('bad-receipt-' + i, {}, receipt)),
  ])
  store.db.prepare('INSERT INTO history(project,event) VALUES(?,?)').run(p.id, '{')
  assert.deepEqual(read(), { ...scope, commands: [], more: false })
})

test('invalid scope, unrecorded, recovered or ambiguous turns fail before reading history', (t) => {
  const { store, p, task, attempt, read } = fixture(t)
  let reads = 0
  store.commandReceipts = () => {
    reads++
    return []
  }
  for (const key of Object.keys(scope))
    for (const value of [undefined, null, '', ' ', 0, [], 'x'.repeat(513), 'a\n', '\ud800', 'other'])
      assert.throws(() => read({ [key]: value }))
  for (const extra of [{ project: 'other' }, { type: 'history' }, { limit: 1 }])
    assert.throws(() => read(extra))
  for (const delta of [
    { status: 'working' },
    { status: 'failed' },
    { recoveredAt: 200 },
    { recoveredItem: 'reply' },
    { worker: 'peer' },
    { turn: undefined },
    { startedAt: 0 },
    { endedAt: 99 },
    { endedAt: undefined },
    { startedAt: 99.5 },
    { endedAt: Number.MAX_SAFE_INTEGER },
  ]) {
    task.attempts = [{ ...attempt, ...delta }]
    assert.throws(() => read())
  }
  task.attempts = [attempt]
  for (const [list, duplicate] of [
    [p.workers, { id: scope.worker }],
    [p.tasks, { ...task }],
    [task.attempts, { ...attempt }],
    [p.tasks, { id: 'other', attempts: [{ ...attempt, turn: 'other' }] }],
    [p.messages, { id: 'other', attempts: [{ ...attempt, id: 'other' }] }],
  ]) {
    list.push(duplicate)
    assert.throws(() => read())
    list.pop()
  }
  p.demo = true
  assert.throws(() => read())
  assert.equal(reads, 0)
})

test('a later reassignment does not change the original recorded worker or turn', (t) => {
  const { store, p, task, attempt, read } = fixture(t)
  p.workers[0].archived = true
  task.worker = 'peer'
  task.attempts.push({ ...attempt, id: 'retry', turn: 'new', worker: 'peer' })
  const original = event('original')
  store.save(p, [original, event('later', { worker: 'peer' }, { attempt: 'retry', turn: 'new' })])
  assert.deepEqual(read(), { ...scope, commands: [original], more: false })
  assert.throws(() => read({ worker: 'peer' }))
})

test('reused native turn IDs across accounts keep command output on its original attempt after reload', (t) => {
  const { store, p, task, attempt } = fixture(t)
  const [, peer] = p.workers
  peer.accountId = 'work'
  const other = { ...attempt, id: 'other', worker: peer.id, accountId: peer.accountId }
  const follow = { ...scope, worker: peer.id, attempt: other.id }
  task.worker = peer.id
  task.attempts.push(other)
  const mine = event('initial')
  const theirs = event(
    'later',
    { worker: peer.id, detail: command + '\nOther account' },
    { attempt: other.id },
  )
  store.save(p, [mine, theirs])
  const [restored] = store.load()
  assert.deepEqual(attemptCommands(store, restored, scope).commands, [mine])
  assert.deepEqual(attemptCommands(store, restored, follow).commands, [theirs])
  assert.throws(() => attemptCommands(store, restored, { ...scope, worker: peer.id }), /ambiguous/)

  // Delivery turns share their account's namespace too.
  task.attempts.pop()
  p.messages.push({ id: 'delivery', attempts: [other] })
  assert.deepEqual(attemptCommands(store, p, scope).commands, [mine])
  for (const mutate of [
    (q, a) => (a.id = attempt.id),
    (q, a) => (a.worker = 'unknown'),
    (q, a) => (a.accountId = 'default'),
    (q) => q.workers.push({ ...peer }),
    (q) => (q.workers[0].accountId = 'changed'),
    (q) => (q.workers[1].accountId = 'changed'),
    (q, a) => (a.accountId = q.workers[1].accountId = 'bad:account'),
    (q, a) => (a.accountId = q.workers[1].accountId = 'default'),
  ]) {
    const q = structuredClone(p)
    mutate(q, q.messages[0].attempts[0])
    assert.throws(() => attemptCommands(store, q, scope), /ambiguous/, String(mutate))
  }
})
