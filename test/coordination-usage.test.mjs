import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { CodexPool } from '../server/accounts/pool.mjs'
import { coordinationUsage, perVerified } from './helpers/coordination-usage.mjs'

const provider = (events) => coordinationUsage(events, { provenance: 'provider' })
const sample = (inputTokens, outputTokens, cachedInputTokens = 0, reasoningOutputTokens = 0) => ({
  inputTokens,
  cachedInputTokens,
  cacheWriteInputTokens: 0,
  outputTokens,
  reasoningOutputTokens,
  totalTokens: inputTokens + outputTokens,
})
const usage = (last, total = last) => ({ last, total, modelContextWindow: 258400 })
function turn(threadId, id, samples, status = 'completed') {
  return [
    { method: 'turn/started', params: { threadId, turn: { id, status: 'inProgress' } } },
    ...samples.map((tokenUsage) => ({
      method: 'thread/tokenUsage/updated',
      params: { threadId, turnId: id, tokenUsage },
    })),
    { method: 'turn/completed', params: { threadId, turn: { id, status } } },
  ]
}

test('efficiency includes every call per correct result and excludes unknown usage', () => {
  const { tokens } = provider(turn('a', '1', [usage(sample(80, 20, 46, 6))]))
  assert.deepEqual(perVerified(2, 7, 700, 224, tokens), {
    requests: 3.5,
    inputBytes: 350,
    toolBytes: 112,
    tokens: { input: 40, cachedInput: 23, output: 10, reasoningOutput: 3, total: 50 },
  })
  assert.equal(perVerified(2, 7, 700, 224, null).tokens, null)
  assert.equal(perVerified(0, 7, 700, 224, tokens), null)
})

test('one native turn can have multiple calls with identical last usage and distinct thread totals', () => {
  const call = sample(20, 6, 11, 3)
  const first = usage(call)
  const second = usage(call, sample(40, 12, 22, 6))
  const tool = turn('lead', 'start', [first, first, second, first])
  // The next turn may open with the exact prior reading before the real call.
  const wake = turn('lead', 'wake', [second, usage(sample(5, 2, 1, 1), sample(45, 14, 23, 7))])
  const helper = turn('peer', 'start', [usage(sample(8, 4, 3, 1))])
  const events = [...tool, ...helper, ...wake, ...structuredClone(tool)]
  const original = structuredClone(events)
  const result = provider(events)
  assert.deepEqual(events, original)
  assert.equal(result.complete, true)
  assert.equal(result.provenance, 'provider')
  assert.equal(result.turns, 3)
  assert.equal(result.reportedTurns, 3)
  assert.deepEqual(
    result.byTurn.map((r) => r.tokens.total),
    [52, 12, 7],
  )
  assert.deepEqual(result.tokens, { input: 53, cachedInput: 26, output: 18, reasoningOutput: 8, total: 71 })
})

test('CodexPool and native captures keep colliding native IDs separate and deduplicate late copies', () => {
  const client = () => Object.assign(new EventEmitter(), { online: true })
  const a = client()
  const b = client()
  const pool = new CodexPool([
    { id: 'default', client: a },
    { id: 'work', client: b },
  ])
  const events = []
  pool.on('event', (packet) => events.push(packet))
  const first = turn('same', 'same', [usage(sample(5, 2))])
  const other = turn('same', 'same', [usage(sample(12, 8))])
  for (const i of [0, 1, 2]) {
    a.emit('event', first[i])
    b.emit('event', other[i])
  }
  const result = provider([...events, ...other.map((p) => ({ ...p, accountId: 'work' }))])
  assert.deepEqual(
    result.byTurn.map((row) => [row.accountId, row.tokens.total]),
    [
      ['default', 7],
      ['work', 20],
    ],
  )
  assert.equal(result.tokens.total, 27)
})

test('an interrupted attempt cannot disappear behind a successful retry or become a free turn', () => {
  const retry = turn('a', 'retry', [usage(sample(10, 4), sample(18, 6))])
  const [start, reading, end] = retry
  const result = provider([...turn('a', 'lost', [usage(sample(8, 2))], 'interrupted'), start, end, reading])
  assert.equal(result.complete, false)
  assert.equal(result.tokens, null)
  assert.equal(result.turns, 2)
  assert.equal(result.reportedTurns, 1)
  assert.equal(result.byTurn[0].reason, 'incomplete-turn')
  assert.equal(result.byTurn[1].tokens.total, 14)
})

test('loopback usage is never a provider measurement, even as its cumulative counters grow', () => {
  const fixed = sample(3, 1)
  const tool = turn('a', 'tool', [usage(fixed), usage(fixed, sample(6, 2))])
  const next = turn('a', 'next', [usage(fixed, sample(9, 3))])
  const scripted = coordinationUsage([...tool, ...next], { provenance: 'scripted' })
  assert.equal(scripted.provenance, 'scripted')
  assert.equal(scripted.turns, 2)
  assert.equal(scripted.tokens, null)
  assert.equal(scripted.reportedTurns, 0)
  assert.equal(scripted.complete, false)
  assert.deepEqual(
    provider([...tool, ...next]).byTurn.map((r) => r.reason),
    ['loopback-pattern', 'loopback-pattern'],
  )
  const valid = turn('a', 'b', [usage(sample(100, 18))])
  assert.equal(coordinationUsage(valid).tokens, null)
  assert.equal(coordinationUsage(valid, { provenance: 'scripted' }).tokens, null)
})

test('partial coverage, gaps, resets, malformed identity or counters cannot produce a trial total', () => {
  const good = sample(20, 8, 5, 2)
  const one = turn('a', '1', [usage(good)])
  const invalid = [
    [],
    one.slice(0, 2),
    one.slice(1),
    turn('a', '1', []),
    turn('a', '1', [{}]),
    turn('a', '1', [usage(sample(0, 0))]),
    turn('a', '1', [{ total: good }]),
    turn('a', '1', [{ last: good }]),
    turn('a', '1', [usage(good, sample(150, 12, 50, 4))]),
    [...one, ...turn('a', '2', [usage(good)])],
    [...one, ...turn('a', '2', [usage(sample(8, 2))])],
    [...one, ...turn('a', '2', [usage(sample(8, 2), sample(28, 10, 6, 2))])],
    [...one, ...turn('b', '2', [])],
    [...one, ...turn('b', '', [usage(good)])],
    [...one, ...turn('b', '2', [usage(sample(Number.MAX_SAFE_INTEGER, 0))])],
  ]
  for (const patch of [
    { inputTokens: -1 },
    { inputTokens: '20' },
    { outputTokens: 0.5 },
    { cachedInputTokens: undefined },
    { cachedInputTokens: 21 },
    { reasoningOutputTokens: 9 },
    { reasoningOutputTokens: NaN },
    { totalTokens: 29 },
    { totalTokens: Infinity },
    { totalTokens: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    invalid.push(
      turn('a', '1', [usage({ ...good, ...patch }, good)]),
      turn('a', '1', [usage(good, { ...good, ...patch })]),
    )
  }
  for (const packets of invalid) {
    const result = provider(packets)
    assert.equal(result.tokens, null, JSON.stringify(packets))
    assert.equal(result.complete, false)
  }
})
