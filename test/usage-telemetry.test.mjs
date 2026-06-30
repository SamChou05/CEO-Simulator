import assert from 'node:assert/strict'
import test from 'node:test'
import { recordTokens, tokenSummary } from '../server/usage/telemetry.mjs'

const packet = (turnId, total, last, threadId = 'thread-A') => ({
  method: 'thread/tokenUsage/updated',
  params: {
    threadId,
    turnId,
    tokenUsage: {
      total: { totalTokens: total },
      last: last === undefined ? undefined : { totalTokens: last },
      modelContextWindow: 128000,
    },
  },
})

test('a tool loop reports cumulative snapshots, not additive thread totals or extra turns', () => {
  let meter = { fresh: true }
  const first = packet('a', 12, 12)
  Object.assign(first.params.tokenUsage.total, {
    inputTokens: 9,
    cachedInputTokens: 6,
    outputTokens: 3,
    reasoningOutputTokens: 2,
  })
  assert.equal(recordTokens(meter, first), true)
  assert.equal(recordTokens(meter, first), false)
  assert.equal(recordTokens(meter, packet('a', 26, 14)), true)
  assert.deepEqual(tokenSummary(meter, 1), { tokens: 26, partial: false })
  meter = JSON.parse(JSON.stringify(meter))
  assert.equal(recordTokens(meter, packet('a', 26, 14)), false)
  recordTokens(meter, packet('a', 41, 6))
  recordTokens(meter, packet('b', 49, 8))
  assert.deepEqual(tokenSummary(meter, 2), { tokens: 49, partial: false })
  assert.equal(meter.reportedTurns, 2)
})

test('imports and forks never inherit a source thread’s reported tokens', () => {
  const owner = { fresh: true }
  const fork = {}
  recordTokens(owner, packet('a', 3600, 30))
  recordTokens(fork, packet('b', 3620, 20, 'thread-B'))
  recordTokens(fork, packet('b', 3650, 30, 'thread-B'))
  assert.deepEqual(tokenSummary(owner, 1), { tokens: 3600, partial: false })
  assert.deepEqual(tokenSummary(fork, 1), { tokens: 50, partial: true })

  // A new binding of the same worker cannot use the old thread as a baseline.
  recordTokens(owner, packet('c', 8900, 14, 'thread-C'))
  assert.deepEqual(tokenSummary(owner, 2), { tokens: 3614, partial: true })
})

test('missing readings stay unknown and external work between turns is not attributed', () => {
  assert.deepEqual(tokenSummary(undefined, 1), { tokens: undefined, partial: true })
  const meter = {}
  recordTokens(meter, packet('b', 800))
  assert.deepEqual(tokenSummary(meter, 1), { tokens: undefined, partial: true })
  recordTokens(meter, packet('b', 805))
  assert.deepEqual(tokenSummary(meter, 1), { tokens: 5, partial: true })
  recordTokens(meter, packet('d', 1200, 3))
  assert.deepEqual(tokenSummary(meter, 3), { tokens: 8, partial: true })
  assert.equal(meter.reportedTurns, 2)
  const zero = { fresh: true }
  recordTokens(zero, packet('a', 0, 0))
  assert.deepEqual(tokenSummary(zero, 1), { tokens: 0, partial: false })
  assert.deepEqual(tokenSummary(zero, 2), { tokens: 0, partial: true })
})

test('stale totals cannot rewind a turn and resets across turns retain prior usage', () => {
  const meter = { fresh: true }
  recordTokens(meter, packet('a', 80, 80))
  recordTokens(meter, packet('a', 30, 30))
  assert.equal(recordTokens(meter, packet('a', 30, 30)), false)
  assert.equal(recordTokens(meter, packet('a', 80, 80)), false)
  recordTokens(meter, packet('a', 88, 8))
  assert.equal(recordTokens(meter, packet('b', 88, 8)), false)
  recordTokens(meter, packet('b', 5, 5))
  recordTokens(meter, packet('b', 11, 6))
  assert.deepEqual(tokenSummary(meter, 2), { tokens: 99, partial: true })
  assert.equal(meter.reportedTurns, 2)
})

test('unrelated packets, invalid counters and uncorrelated last-only updates have no effect', () => {
  const meter = {}
  for (const event of [
    undefined,
    { method: 'thread/tokenUsage/updated' },
    { ...packet('a', 100, 6), method: 'turn/started' },
    packet('', 10, 10),
    packet('a', 10, 10, null),
    packet('a', undefined, 6),
    packet('a', -1, 1),
    packet('a', '12', 5),
    packet('a', 5.5, 2),
    packet('a', Number.MAX_SAFE_INTEGER + 1, 2),
    packet('a', 5, NaN),
    packet('a', 5, 10),
  ])
    assert.equal(recordTokens(meter, event), false)
  assert.deepEqual(meter, {})
})
