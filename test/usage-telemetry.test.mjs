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
  // Later packets have totals only. Keep the first 12 tokens classified
  // without treating the remaining 14 as uncached input.
  const breakdown = { inputTokens: 9, cachedInputTokens: 6, outputTokens: 3, reasoningTokens: 2 }
  assert.deepEqual(tokenSummary(meter, 1), { tokens: 26, partial: false, breakdown })
  meter = JSON.parse(JSON.stringify(meter))
  assert.equal(recordTokens(meter, packet('a', 26, 14)), false)
  recordTokens(meter, packet('a', 41, 6))
  recordTokens(meter, packet('b', 49, 8))
  assert.deepEqual(tokenSummary(meter, 2), { tokens: 49, partial: false, breakdown })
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
  // Persist a new turn's opening counter once, without charging it.
  assert.equal(recordTokens(meter, packet('b', 88, 8)), true)
  assert.equal(recordTokens(meter, packet('b', 88, 8)), false)
  assert.equal(meter.reportedTurns, 1)
  recordTokens(meter, packet('b', 5, 5))
  recordTokens(meter, packet('b', 11, 6))
  assert.deepEqual(tokenSummary(meter, 2), { tokens: 99, partial: true })
  assert.equal(meter.reportedTurns, 2)
})

test('an unchanged opening reading anchors growth in this turn only', () => {
  for (const last of [undefined, 10]) {
    let meter = { fresh: true }
    recordTokens(meter, packet('a', 90, 90))
    recordTokens(meter, packet('b', 90, last))
    assert.deepEqual(tokenSummary(meter, 2), { tokens: 90, partial: true })
    meter = JSON.parse(JSON.stringify(meter))
    const update = packet('b', 10100, last)
    assert.equal(recordTokens(meter, update), true)
    assert.equal(recordTokens(meter, update), false)
    assert.deepEqual(tokenSummary(meter, 2), { tokens: 10100, partial: false })
    recordTokens(meter, packet('c', 10100, last))
    recordTokens(meter, packet('d', 20100, 5))
    assert.deepEqual(tokenSummary(meter, 4), { tokens: 10105, partial: true })
    assert.equal(meter.reportedTurns, 3)
  }
})

test('a call larger than the increase cannot confirm a retry’s opening baseline', () => {
  const meter = { fresh: true }
  recordTokens(meter, packet('a', 90, 90))
  recordTokens(meter, packet('b', 90, 90))
  recordTokens(meter, packet('b', 100, 80))
  assert.deepEqual(tokenSummary(meter, 2), { tokens: 90, partial: true })
  assert.equal(meter.reportedTurns, 1)
})

test('a delayed duplicate of the opening counter cannot undo a retry reset', () => {
  const meter = { fresh: true }
  const opening = packet('b', 90, 10)
  recordTokens(meter, packet('a', 90, 10))
  recordTokens(meter, opening)
  recordTokens(meter, packet('b', 5, 5))
  const restored = JSON.parse(JSON.stringify(meter))
  assert.equal(recordTokens(restored, opening), false)
  recordTokens(restored, packet('b', 11, 6))
  assert.equal(recordTokens(restored, opening), false)
  assert.deepEqual(tokenSummary(restored, 2), { tokens: 101, partial: true })
  assert.equal(restored.reportedTurns, 2)
})

test('a malformed first retry reading does not disappear on a lower valid update', () => {
  const meter = { fresh: true }
  recordTokens(meter, packet('a', 600, 600))
  recordTokens(meter, packet('b', 800, -2))
  recordTokens(meter, packet('b', 700, 100))
  assert.deepEqual(tokenSummary(meter, 2), { tokens: 700, partial: true })
  recordTokens(meter, packet('b', 800, 100))
  assert.deepEqual(tokenSummary(meter, 2), { tokens: 800, partial: false })
})

test('inconsistent growth makes the previous reading partial until a valid counter covers it', () => {
  const meter = { fresh: true }
  recordTokens(meter, packet('a', 600, 600))
  assert.equal(recordTokens(meter, packet('a', 650, 100)), true)
  assert.deepEqual(tokenSummary(meter, 1), { tokens: 600, partial: true })
  assert.equal(recordTokens(meter, packet('a', 800, -2)), true)
  assert.equal(recordTokens(meter, packet('a', 800, -2)), false)
  assert.deepEqual(tokenSummary(meter, 1), { tokens: 600, partial: true })
  recordTokens(meter, packet('a', 700, 100))
  assert.deepEqual(tokenSummary(meter, 1), { tokens: 700, partial: true })
  const nextTurn = structuredClone(meter)
  recordTokens(nextTurn, packet('b', 700, 100))
  recordTokens(nextTurn, packet('b', 900, 200))
  assert.equal(tokenSummary(nextTurn, 2).partial, true)
  recordTokens(meter, packet('a', 800, 100))
  assert.deepEqual(tokenSummary(meter, 1), { tokens: 800, partial: false })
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
