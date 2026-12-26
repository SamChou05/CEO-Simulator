import test from 'node:test'
import assert from 'node:assert/strict'
import { compare, template, timer } from '../scripts/compare.mjs'

// Synthetic numbers for scoring rules only, including eligibility checks.
function sample() {
  const data = template()
  data.source = 'live'
  data.independentReview = true
  for (const pair of data.pairs) {
    Object.assign(pair, {
      startCommit: 'a'.repeat(40),
      category: 'repair',
      sameOperator: false,
      goalId: pair.task,
      model: 'fixture',
      effort: 'low',
      permissions: 'default',
      timeLimitSeconds: 600,
      acceptanceCheck: 'example',
    })
    for (const tool of ['codex', 'relay'])
      Object.assign(pair[tool], {
        mode: 'solo',
        activeSeconds: tool === 'codex' ? 100 : 70,
        elapsedSeconds: 120,
        forwards: 0,
        interruptions: 0,
        starts: 2,
        helperTurns: 0,
        retries: 1,
        tokens: 70,
        finalCommit: 'b'.repeat(40),
        testedCommit: 'b'.repeat(40),
        verdict: 'pass',
        escapedDefects: 0,
      })
  }
  return data
}
test('scoring includes unsuccessful attempts and keeps unknown prices and tokens unknown', () => {
  const data = sample()
  assert.equal(compare(data).targetMet, true)
  const row = data.pairs[0].relay
  row.tokens = null
  row.verdict = 'timeout'
  const out = compare(data)
  assert.equal(out.relay.activeSecondsPerPass, 700 / 9)
  assert.equal(out.relay.tokensPerPass, null)
  assert.equal(out.relay.costPerPassUSD, null)
  assert.equal(out.targetMet, false)
  row.verdict = 'pass'
  row.escapedDefects++
  assert.equal(compare(data).targetMet, false)
  row.escapedDefects--
  row.releaseBlockers.push('duplicate dispatch')
  assert.equal(compare(data).targetMet, false)
})
test('a scripted run, missing independent evaluation or zero correct changes cannot establish savings against target', () => {
  const data = sample()
  data.source = 'scripted'
  assert.equal(compare(data).targetMet, null)
  data.source = 'live'
  data.independentReview = false
  assert.equal(compare(data).targetMet, null)
  data.independentReview = true
  for (const pair of data.pairs) pair.codex.verdict = 'fail'
  assert.equal(compare(data).activeReductionPercent, null)
  assert.equal(compare(data).targetMet, null)
})
test('incomplete and unpaired inputs cannot be scored', () => {
  const data = sample()
  data.pairs[0].relay.testedCommit = 'c'.repeat(40)
  assert.throws(() => compare(data), /tested revision/)
  data.pairs.pop()
  assert.throws(() => compare(data), /ten matched pairs/)
  const duplicate = sample()
  duplicate.pairs[3].task = duplicate.pairs[0].task
  assert.throws(() => compare(duplicate), /unique ID/)
})
test('timer excludes waiting only from developer time', async () => {
  const times = [0, 3000, 9200, 10200]
  assert.deepEqual(await timer(['wait', 'work', 'done'], () => times.shift()), {
    activeSeconds: 4,
    elapsedSeconds: 10.2,
  })
})
