// Offline audit of the recorded live runs. Include retries in total usage.
// Missing readings prevent a claim about exact tokens per result.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const rows = readFileSync(process.argv[2] ?? new URL('./results.jsonl', import.meta.url), 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))

const same = (items, key) => {
  assert.ok(items[0]?.[key] && items.every((r) => r[key] === items[0][key]), 'Missing or mismatched ' + key)
}
same(rows, 'model')
same(rows, 'effort')
const versions = ['before', 'after', 'solo']
const rounds = new Set(rows.map((r) => r.round))
const cases = ['usage', 'files']
assert.ok(rounds.size >= 2)
for (const name of cases) {
  const runs = rows.filter((r) => r.name === name)
  same(runs, 'workload')
  for (const mode of ['solo', 'delegated'])
    same(
      runs.filter((r) => r.mode === mode),
      'fixture',
    )
  for (const round of rounds) {
    for (const version of versions) {
      const attempts = runs.filter((r) => r.round === round && r.version === version)
      assert.ok(attempts.length, 'Missing comparison run')
      assert.ok(
        attempts.slice(0, -1).every((r) => !r.verified),
        'Duplicate successful run',
      )
    }
  }
}
for (const r of rows) {
  assert.ok(cases.includes(r.name) && versions.includes(r.version))
  assert.equal(r.mode, r.version === 'solo' ? 'solo' : 'delegated')
  if (!r.complete) {
    assert.equal(r.verified, false)
    continue
  }
  assert.equal(r.tokens, r.input + r.output)
  assert.ok(r.cached >= 0 && r.cached <= r.input)
  assert.equal(
    r.tokens,
    r.roles.reduce((sum, x) => sum + x.tokens, 0),
  )
  assert.equal(r.calls, r.roles.flatMap((x) => x.tools).length)
  if (!r.verified) continue
  assert.equal(r.final.length, 2)
  assert.ok(
    r.final.every(
      (s, i) => s.ok && s.tests === s.passed && s.tests === r.initial[i].tests && !r.initial[i].ok,
    ),
  )
  const solo = r.mode === 'solo'
  assert.deepEqual(
    r.roles.map((x) => x.role),
    solo ? ['engineer'] : ['lead', 'engineer', 'review'],
  )
  for (const { role, tools } of r.roles) {
    if (role === 'lead') assert.ok(tools.some((t) => t.kind === 'relay_delegate'))
    else assert.ok(tools.some((t) => t.check === 'passed'))
    if (role === 'review') assert.ok(tools.some((t) => t.diff))
  }
}

// A lower total for a version that completed less work is misleading.
// Also compare only the first attempts that passed on both servers.
const paired = new Set()
for (const name of cases) {
  for (const round of rounds) {
    const inRound = rows.filter((r) => r.name === name && r.round === round)
    const first = ['before', 'after'].map((v) => inRound.find((r) => r.version === v))
    if (first.every((r) => r.verified)) for (const r of first) paired.add(r)
  }
}
for (const version of versions) {
  for (const name of [...cases, 'all', 'paired']) {
    const group = rows.filter(
      (r) =>
        r.version === version && (name === 'all' || r.name === name || (name === 'paired' && paired.has(r))),
    )
    if (!group.length) continue
    const successes = group.filter((r) => r.verified)
    const verified = successes.length
    const incomplete = group.filter((r) => !r.complete).length
    const sum = (k, sample = group) => sample.reduce((n, r) => n + (r[k] ?? 0), 0)
    const tools = group.flatMap((r) => r.roles.flatMap((x) => x.tools))
    console.log(
      JSON.stringify({
        version,
        name,
        attempts: group.length,
        verified,
        incomplete,
        verifiedCalls: sum('calls', successes),
        verifiedTokens: sum('tokens', successes),
        verifiedUncached: sum('input', successes) - sum('cached', successes),
        verifiedOutput: sum('output', successes),
        observedCalls: sum('calls'),
        relayCalls: tools.filter((t) => t.kind.startsWith('relay_')).length,
        observedTokens: sum('tokens'),
        cached: sum('cached'),
        uncached: sum('input') - sum('cached'),
        output: sum('output'),
        tokensPerResult: incomplete || !verified ? null : sum('tokens') / verified,
      }),
    )
  }
}
