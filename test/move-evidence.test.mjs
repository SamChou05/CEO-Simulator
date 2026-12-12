import assert from 'node:assert/strict'
import test from 'node:test'
import { evidenceLimit, moveEvidenceOptions, reviewedMoveEvidence } from '../server/move-evidence.mjs'

const record = { worker: 'a', cwd: '/private', startedAt: 1, endedAt: 2 }
const checkout = { branch: 'private', revision: 'a'.repeat(40), dirty: false }
const attempt = {
  ...record,
  id: 'one',
  status: 'interrupted',
  after: checkout,
  before: { ...checkout, revision: 'b'.repeat(64) },
}
const stream = { bytes: 0, digest: 'd'.repeat(64) }
const check = {
  ...record,
  id: 'two',
  source: 'relay.json',
  name: 'test:api',
  branch: checkout.branch,
  revision: checkout.revision,
  fingerprint: 'c'.repeat(64),
  generation: 'g',
  identity: 'e'.repeat(64),
  status: 'passed',
  code: 0,
  stdout: stream,
  stderr: stream,
}
const task = { attempts: [attempt], checkRuns: [check] }

test('only known observations and complete historical passes can be selected', () => {
  const options = moveEvidenceOptions(task)
  assert.deepEqual(
    options.map((row) => row.kind),
    ['after', 'before', 'check'],
  )
  assert.match(options[2].summary, /relay.json \/ test:api · passed/)
  assert.match(options[1].summary, /b{64}$/)
  assert.doesNotMatch(
    JSON.stringify(reviewedMoveEvidence(task, options)),
    /private|digest|fingerprint|review/,
  )
  const recovered = { ...attempt, recoveredAt: 3 }
  assert.deepEqual(
    moveEvidenceOptions({ attempts: [recovered] }).map((row) => row.kind),
    ['before'],
  )
  for (const changes of [
    { status: 'running' },
    { name: 'lint\nprivate' },
    { source: 'other' },
    { revision: '0'.repeat(40) },
    { branch: '' },
    { endedAt: NaN },
    { stdout: { bytes: 0, digest: [stream.digest] } },
    { code: 1 },
    { reason: 'error' },
    { identity: '' },
  ])
    assert.deepEqual(moveEvidenceOptions({ checkRuns: [{ ...check, ...changes }] }), [])
  assert.deepEqual(moveEvidenceOptions({ attempts: [attempt, attempt], checkRuns: [check, check] }), [])
})

test('server rejects forged, stale, ambiguous, removed, repeated and oversized selections', () => {
  const [end, , run] = moveEvidenceOptions(task)
  for (const selection of [
    null,
    [],
    [null],
    [end, end],
    [{ ...end, summary: 'replacement' }],
    [{ ...run, log: 'secret' }],
    [{ ...end, kind: 'before' }],
  ])
    assert.throws(() => reviewedMoveEvidence(task, selection), /evidence/)
  for (const changes of [
    { cwd: '/different' },
    { fingerprint: 'f'.repeat(64) },
    { branch: 'other' },
    { revision: 'd'.repeat(40) },
    { generation: 'next' },
  ])
    assert.throws(() => reviewedMoveEvidence({ checkRuns: [{ ...check, ...changes }] }, [run]), /evidence/)
  for (const attempts of [[], [attempt, attempt], [{ ...attempt, after: { ...checkout, dirty: true } }]])
    assert.throws(() => reviewedMoveEvidence({ attempts }, [end]), /evidence/)
  const many = {
    checkRuns: Array.from({ length: evidenceLimit + 1 }, (_, i) => ({ ...check, id: String(i) })),
  }
  const all = moveEvidenceOptions(many)
  assert.equal(reviewedMoveEvidence(many, all.slice(1)).length, evidenceLimit)
  assert.throws(() => reviewedMoveEvidence(many, all), /evidence/)
})
