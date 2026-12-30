import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../scripts/parallel/report.mjs', import.meta.url))
const data = new URL('../scripts/parallel/results.jsonl', import.meta.url)
const audit = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })

test('only matched first-pass successes count, and partial token totals stay unknown', () => {
  const report = audit()
  assert.equal(report.status, 0, report.stderr)
  const summaries = report.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  assert.ok(summaries.some((s) => s.matched === 'parallel'))
  for (const row of summaries) {
    if (row.matched) {
      assert.equal(row.solo.attempts, row.team.attempts)
      assert.equal(row.solo.verified, row.solo.attempts)
      assert.equal(row.team.verified, row.team.attempts)
    } else if (row.observed.incomplete) assert.equal(row.observed.tokens, null)
  }
})

test('the offline audit detects changed tasks, incorrect counters and false overlap', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-timing-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'altered.jsonl')
  for (const change of [
    (r) => {
      r.workload = 'different'
    },
    (r) => {
      r.roles[0].tokens++
    },
    (r) => {
      r.overlapMs++
    },
    (r) => {
      r.final.at(-1).passed--
    },
  ]) {
    const records = readFileSync(data, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    change(records.find((r) => r.mode === 'parallel' && r.verified))
    writeFileSync(path, records.map((r) => JSON.stringify(r)).join('\n'))
    const result = audit(path)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /AssertionError/)
  }
})
