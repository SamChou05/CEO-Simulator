import assert from 'node:assert/strict'
import test from 'node:test'
import { accountUsage } from '../server/accounts/usage.mjs'
import { usageStarted, usageEvent, usageEnded, usageSnapshot } from '../server/usage/index.mjs'

const accounts = [
  { id: 'default', name: 'Default' },
  { id: 'team', name: 'Studio' },
]

test('one project groups the original worker meters after reassignment, including archived agents', () => {
  const old = { id: 'one', codex: 'thread' }
  const next = { id: 'two', accountId: 'team', codex: 'acct:team:thread' }
  const task = { id: 'work', worker: old.id }
  const p = { workers: [old, next], tasks: [task], messages: [], issues: [] }
  old.run = { key: 'a', task: task.id, turn: 'one' }
  usageStarted(p, old)
  const packet = {
    method: 'thread/tokenUsage/updated',
    params: {
      threadId: old.codex,
      turnId: old.run.turn,
      tokenUsage: { total: { totalTokens: 9999 }, last: { totalTokens: 35 } },
    },
  }
  assert.equal(usageEvent(p, old, packet), true)
  assert.equal(usageEvent(p, old, packet), false)
  usageEnded(p, old)
  delete old.run
  old.archived = true
  task.worker = next.id
  next.run = { key: 'b', task: task.id }
  usageStarted(p, next)
  const { workers } = usageSnapshot(p)
  const projected = accountUsage(p.workers, workers, accounts)
  assert.equal(projected.legacy, true)
  assert.deepEqual(projected.rows, [
    { id: 'default', label: 'Default', turns: 1, active: 0, tokens: 35, partial: true },
    { id: 'team', label: 'Studio', turns: 1, active: 1, tokens: undefined, partial: true },
  ])
  assert.equal(projected.labels.get(old.id), 'Default')
  assert.equal(projected.labels.get(next.id), 'Studio')
})

test('each cumulative meter counts once, preserving reported zero, partial sums and idle accounts', () => {
  const workers = ['x', 'y', 'z'].map((id) => ({ id, accountId: 'team' }))
  const meter = { worker: 'x', turns: 3, tokens: 0, active: false }
  const missing = { worker: 'y', turns: 1, active: false }
  const extra = { worker: 'z', turns: 1, tokens: 85, active: false }
  const zero = accountUsage(workers, [meter], accounts)
  assert.equal(zero.rows[0].tokens, undefined)
  assert.equal(zero.rows[0].partial, false)
  assert.equal(zero.rows[1].tokens, 0)
  assert.equal(zero.rows[1].partial, false)
  const result = accountUsage(workers, [meter, missing, extra, { ...extra }], accounts)
  assert.equal(result.meters.length, 3)
  assert.equal(result.rows[1].tokens, 85)
  assert.equal(result.rows[1].partial, true)
  assert.equal(result.rows[1].turns, 5)
})

test('missing accounts and ambiguous workers never fall back to Default', () => {
  const workers = [
    { id: 'a', accountId: 'removed' },
    { id: 'b', accountId: 'team' },
    { id: 'b', accountId: 'default' },
  ]
  const meters = ['a', 'b', 'gone'].map((worker) => ({ worker, turns: 1, tokens: 6, active: false }))
  const result = accountUsage(workers, meters, accounts.slice(0, 1))
  assert.deepEqual(
    result.rows.map((row) => [row.label, row.turns]),
    [
      ['Default', 0],
      ['Unavailable · removed', 1],
      ['Unknown account', 2],
    ],
  )
  assert.equal(accountUsage([{ id: 'a' }], meters.slice(0, 1)), undefined)
  assert.equal(accountUsage([{ id: 'a', accountId: 'default' }], [], accounts.slice(0, 1)), undefined)
})

test('replacement profiles cannot inherit earlier meters, even with identical IDs and labels', () => {
  for (const [before, after, label] of [
    [undefined, 'claude', 'Codex'],
    ['claude', 'codex', 'Claude Code'],
  ]) {
    const workers = [
      { id: 'first', accountId: 'team', provider: before, archived: true },
      { id: 'second', accountId: 'team', provider: before, threadAccountMismatch: true },
      { id: 'current', accountId: 'team', provider: after },
    ]
    const meters = [
      { worker: 'first', turns: 1, active: false, tokens: 41, partial: true },
      { worker: 'second', turns: 1, active: false },
      { worker: 'current', turns: 1, active: true, tokens: 0 },
    ]
    const { rows, labels } = accountUsage(workers, meters, [accounts[0], { ...accounts[1], provider: after }])
    const original = label + ' · team (historical)'
    assert.deepEqual(
      rows.map((r) => [r.label, r.active, r.turns, r.tokens, r.partial]),
      [
        ['Default', 0, 0, undefined, false],
        ['Studio', 1, 1, 0, false],
        [original, 0, 2, 41, true],
      ],
    )
    assert.deepEqual([...labels.values()], [original, original, 'Studio'])
  }
})
