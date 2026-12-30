// Audit captured counters and timelines without calling a model.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { trial as inbox } from './inbox.mjs'
import { trial as search } from './search.mjs'

const rows = readFileSync(process.argv[2] ?? new URL('./results.jsonl', import.meta.url), 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))
const modes = ['solo', 'parallel', 'lead']
const rounds = new Set(rows.map((r) => r.round))
assert.ok(rounds.size >= 2)
const jobs = []
for (const trial of [inbox, search]) {
  const digest = createHash('sha256').update(JSON.stringify(trial)).digest('hex')
  const runs = rows.filter((r) => r.name === trial.name)
  for (const mode of modes) {
    const series = runs.filter((r) => r.mode === mode)
    assert.equal(new Set(series.map((r) => r.fixture)).size, 1, 'Different prompts within a series')
    for (const round of rounds) {
      const attempts = series.filter((r) => r.round === round)
      assert.ok(attempts.length > 0 && attempts.length <= 2, 'Missing comparison or excess retries')
      assert.ok(
        attempts.every((r, i) => r.attempt === i + 1),
        'Invalid attempt order',
      )
      assert.ok(
        attempts.slice(0, -1).every((r) => !r.verified),
        'Unexpected run after success',
      )
      jobs.push({ name: trial.name, mode, round, attempts })
    }
  }
  for (const r of runs) {
    assert.equal(r.workload, digest)
    assert.equal(r.model, rows[0].model)
    assert.equal(r.effort, rows[0].effort)
    assert.ok(r.wallMs > 0)
    assert.equal(r.turns, r.roles.length)
    if (!r.complete) {
      assert.ok(!r.verified)
      continue
    }
    assert.equal(r.excessStarts, 0)
    assert.equal(r.tokens, r.input + r.output)
    assert.ok(r.input >= r.cached && r.cached >= 0)
    assert.equal(
      r.tokens,
      r.roles.reduce((n, x) => n + x.tokens, 0),
    )
    assert.equal(r.calls, r.roles.flatMap((x) => x.tools).length)
    for (const x of r.roles)
      assert.ok(x.tokens > 0 && x.startMs >= 0 && x.endMs > x.startMs && x.endMs <= r.wallMs)
    if (r.verified) {
      assert.ok(r.endMs <= r.wallMs && r.roles.every((x) => x.endMs <= r.endMs))
      assert.equal(r.final.length, 3)
      assert.ok(
        r.final.every(
          (s, i) => s.ok && s.tests === s.passed && s.tests === r.initial[i].tests && !r.initial[i].ok,
        ),
      )
    }
    if (!r.verified && !r.overlapMs) continue
    if (r.mode === 'solo') {
      assert.ok(r.roles.every((x) => x.role === 'Engineer'))
      continue
    }
    // Sweep the actual Codex turn intervals. Do not count the lead or review.
    const engineers = r.roles.filter((x) => trial.parts.some((p) => p.name === x.role))
    assert.equal(new Set(engineers.map((x) => x.role)).size, 2)
    const events = engineers
      .flatMap((x) => [
        [x.startMs, 1],
        [x.endMs, -1],
      ])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1])
    let prev = 0,
      active = 0,
      overlap = 0
    for (const [ms, change] of events) {
      if (active === 2) overlap += ms - prev
      prev = ms
      active += change
    }
    assert.equal(overlap, r.overlapMs)
    assert.ok(overlap > 0)
    if (r.verified && r.mode === 'lead') {
      const review = r.roles.filter((x) => x.role === 'review').flatMap((x) => x.tools)
      assert.ok(review.some((t) => t.diff) && review.some((t) => t.check === 'passed'))
      assert.ok(r.roles.flatMap((x) => x.tools).filter((t) => t.kind === 'relay_delegate').length >= 2)
    }
  }
}
assert.equal(jobs.flatMap((j) => j.attempts).length, rows.length)
function totals(group) {
  const sum = (k) => group.reduce((n, r) => n + (r[k] ?? 0), 0)
  return {
    attempts: group.length,
    verified: group.filter((r) => r.verified).length,
    incomplete: group.filter((r) => !r.complete).length,
    wallMs: sum('wallMs'),
    tokens: group.every((r) => r.complete) ? sum('tokens') : null,
    observedTokens: sum('tokens'),
    uncached: sum('input') - sum('cached'),
    cached: sum('cached'),
    output: sum('output'),
    turns: sum('turns'),
    calls: sum('calls'),
    overlapMs: sum('overlapMs'),
  }
}
for (const mode of modes) {
  const series = jobs.filter((j) => j.mode === mode)
  const all = series.flatMap((j) => j.attempts)
  const first = series.map((j) => j.attempts[0])
  console.log(JSON.stringify({ mode, first: totals(first), observed: totals(all) }))
  if (mode === 'solo') continue
  const matches = series
    .map((job) => [
      jobs.find((j) => j.name === job.name && j.round === job.round && j.mode === 'solo').attempts[0],
      job.attempts[0],
    ])
    .filter((pair) => pair.every((r) => r.verified))
  if (!matches.length) continue
  const [solo, team] = [0, 1].map((i) => totals(matches.map((pair) => pair[i])))
  const savings = (k) => Number((100 * (1 - team[k] / solo[k])).toFixed(1))
  console.log(
    JSON.stringify({
      matched: mode,
      solo,
      team,
      timeSavedPercent: savings('wallMs'),
      tokensSavedPercent: savings('tokens'),
    }),
  )
}
