import assert from 'node:assert/strict'
import test from 'node:test'
import { passingCheck, setCheckRequirement } from '../server/checks/requirements.mjs'

test('ambiguous or contradictory receipts never release a check prerequisite', () => {
  const p = { cwd: '/test', workers: [{ id: 'A' }] }
  const t = { worker: 'A' }
  setCheckRequirement(p, t, true)
  delete t.checkReason
  const stream = { bytes: 0, digest: '1'.repeat(64) }
  const pass = {
    id: 'run',
    worker: 'A',
    cwd: p.cwd,
    branch: 'main',
    revision: 'a'.repeat(40),
    name: 'test',
    source: 'relay.json',
    identity: 'b'.repeat(64),
    fingerprint: 'c'.repeat(64),
    generation: t.checkGeneration,
    startedAt: 1000,
    endedAt: 2000,
    status: 'passed',
    code: 0,
    stdout: stream,
    stderr: stream,
  }
  t.checkRuns = [pass]
  assert.equal(passingCheck(p, t), pass)
  for (const change of [
    { id: [] },
    { id: ' ' },
    { reason: 'failed' },
    { endedAt: Number.MAX_SAFE_INTEGER },
    { stdout: { ...stream, digest: [stream.digest] } },
  ]) {
    t.checkRuns = [{ ...pass, ...change }]
    assert.equal(passingCheck(p, t), undefined)
  }
  t.checkRuns = [{ ...pass, status: 'failed' }, pass]
  assert.equal(passingCheck(p, t), undefined)
})
