import assert from 'node:assert/strict'
import test from 'node:test'
import { recordTokens, tokenSummary } from '../server/usage/telemetry.mjs'

const detail = (inputTokens, cachedInputTokens, outputTokens, reasoningTokens = 0) => ({
  inputTokens,
  cachedInputTokens,
  outputTokens,
  reasoningTokens,
})
const counts = (input, cached, output, reasoning = 0) => ({
  totalTokens: input + output,
  inputTokens: input,
  cachedInputTokens: cached,
  outputTokens: output,
  reasoningOutputTokens: reasoning,
})
const update = (total, last = total, turnId = 'turn') => ({
  method: 'thread/tokenUsage/updated',
  params: { threadId: 'thread', turnId, tokenUsage: { total, last } },
})

// Adapted from T3 Code's TurnTokenUsage.test.ts. See server/usage/t3code/LICENSE.
test('resumed history and duplicate responses contribute no extra input or cached tokens', () => {
  const meter = {}
  const first = update(counts(1010, 505, 102), counts(10, 5, 2))
  recordTokens(meter, first)
  assert.equal(recordTokens(meter, first), false)
  const restored = JSON.parse(JSON.stringify(meter))
  recordTokens(restored, update(counts(1030, 515, 108, 4), counts(20, 10, 6, 4)))
  assert.deepEqual(tokenSummary(restored, 1), {
    tokens: 38,
    partial: true,
    breakdown: detail(30, 15, 8, 4),
  })
})

test('an out-of-order counter cannot masquerade as compaction or re-bill a cached prefix', () => {
  const meter = { fresh: true }
  for (const n of [80, 30, 30, 80]) recordTokens(meter, update(counts(n, n / 2, 0)))
  recordTokens(meter, update(counts(88, 44, 0), counts(8, 4, 0)))
  assert.deepEqual(tokenSummary(meter, 1), { tokens: 88, partial: true, breakdown: detail(88, 44, 0) })
})

test('an opening replay, reset and delayed duplicate keep the correct subsets after restart', () => {
  const meter = { fresh: true }
  const opening = update(counts(70, 20, 20, 12), counts(8, 0, 2), 'retry')
  recordTokens(meter, update(counts(70, 20, 20, 12)))
  recordTokens(meter, opening)
  recordTokens(meter, update(counts(3, 1, 2, 1), undefined, 'retry'))
  const restored = structuredClone(meter)
  assert.equal(recordTokens(restored, opening), false)
  recordTokens(restored, update(counts(7, 3, 4, 1), counts(4, 2, 2), 'retry'))
  assert.deepEqual(tokenSummary(restored, 2), {
    tokens: 101,
    partial: true,
    breakdown: detail(77, 23, 24, 13),
  })
})

test('incomplete fields and impossible subsets leave trusted totals intact', () => {
  for (const invalid of [
    { cachedInputTokens: undefined },
    { cachedInputTokens: 9 },
    { reasoningOutputTokens: 3 },
    { reasoningOutputTokens: -1 },
    { inputTokens: 7 },
    { outputTokens: 2.5 },
  ]) {
    const meter = { fresh: true }
    recordTokens(meter, update({ ...counts(8, 3, 2), ...invalid }))
    assert.deepEqual(tokenSummary(meter, 1), { tokens: 10, partial: false })
    recordTokens(meter, update(counts(16, 6, 4), counts(8, 3, 2)))
    assert.deepEqual(tokenSummary(meter, 1), { tokens: 20, partial: false, breakdown: detail(8, 3, 2) })
  }
})

test('a cumulative delta covers missed responses only inside the confirmed turn', () => {
  const meter = { fresh: true }
  recordTokens(meter, update(counts(40, 20, 10, 4), counts(5, 3, 1)))
  recordTokens(meter, update(counts(80, 40, 20, 9), counts(5, 3, 1)))
  recordTokens(meter, update(counts(180, 90, 40, 18), counts(7, 2, 3, 2), 'next'))
  assert.deepEqual(tokenSummary(meter, 2), { tokens: 110, partial: true, breakdown: detail(87, 42, 23, 11) })
})

test('a resumed turn uses its opening counters even when only the categories changed', () => {
  const meter = { fresh: true }
  recordTokens(meter, update(counts(80, 5, 20)))
  // The new turn repeats the overall total but supplies a different cache baseline.
  recordTokens(meter, update(counts(79, 10, 21), counts(5, 0, 1), 'resume'))
  const restored = JSON.parse(JSON.stringify(meter))
  // Two new responses, only the last of which has an individual observation.
  recordTokens(restored, update(counts(87, 12, 23), counts(5, 1, 1), 'resume'))
  assert.deepEqual(tokenSummary(restored, 2), {
    tokens: 110,
    partial: false,
    breakdown: detail(88, 7, 22),
  })
})

test('a complete last response takes precedence over a conflicting category difference', () => {
  const meter = { fresh: true }
  recordTokens(meter, update(counts(80, 5, 20)))
  recordTokens(meter, update(counts(87, 12, 23), counts(8, 2, 2)))
  assert.deepEqual(tokenSummary(meter, 1), {
    tokens: 110,
    partial: false,
    breakdown: detail(88, 7, 22),
  })
})
