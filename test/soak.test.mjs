import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'

test('offline soak recovers pending approvals and matches durable attempts to provider starts', () => {
  const report = JSON.parse(
    execFileSync(process.execPath, ['scripts/soak.mjs', '--cycles', '3'], { timeout: 60000 }),
  )
  assert.equal(report.provider, 'simulated')
  assert.equal(report.crashes, 3)
  assert.equal(report.restarts, 3)
  assert.equal(report.tasks, 3)
  assert.equal(report.starts, 6)
  assert.equal(report.tokens, 30)
  assert.ok(report.history >= 3)
})
