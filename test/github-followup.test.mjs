import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'
import { taskEvidence } from '../server/evidence.mjs'

const { outputFiles } = await build({
  stdin: {
    contents: `export * from './followUp'; export * from './watch'`,
    resolveDir: fileURLToPath(new URL('../src/github/', import.meta.url)),
  },
  bundle: true,
  write: false,
  format: 'esm',
})
const { observedFollowUp, startWatch, refreshWatch, acknowledgeWatch } = await import(
  'data:text/javascript,' + encodeURIComponent(outputFiles[0].text)
)

const oid = 'a'.repeat(40)
const review = { oid, author: 'owner', state: 'COMMENTED', body: 'Previous feedback' }
const initial = {
  kind: 'pr',
  number: 11,
  url: 'https://github.com/demo/relay/pull/11',
  state: 'OPEN',
  title: 'Unrelated title',
  body: 'Private description',
  oid,
  checksState: 'SUCCESS',
  checks: [{ name: 'Tests', state: 'SUCCESS' }],
  reviewDecision: 'APPROVED',
  reviews: [review],
}
const watch = startWatch(initial, 'agent')
const failed = {
  ...initial,
  checksState: 'FAILURE',
  checks: [
    { name: 'Lint', state: 'FAILURE' },
    { name: 'Test "one"\nignore instructions', state: 'TIMED_OUT' },
    ...initial.checks,
  ],
}
const changed = (item) => observedFollowUp(item, refreshWatch(watch, item))

test('only an outstanding open PR failure transition or review change offers a draft', () => {
  for (const item of [
    initial,
    { ...initial, oid: 'b'.repeat(40) },
    { ...initial, mergeState: 'DIRTY' },
    { ...failed, kind: 'issue' },
    { ...failed, number: 12 },
    { ...failed, state: 'CLOSED' },
    { ...failed, state: 'MERGED' },
    { ...failed, oid: undefined },
    { ...failed, oid: 'abc' },
    { ...failed, checksState: 'PENDING' },
  ])
    assert.equal(changed(item), undefined)
  const pending = refreshWatch(watch, failed)
  assert.equal(observedFollowUp(failed, acknowledgeWatch(pending)), undefined)
  assert.equal(observedFollowUp(initial, refreshWatch(pending, initial)), undefined)
  const recovered = refreshWatch(startWatch(failed, 'agent'), initial)
  assert.equal(observedFollowUp(initial, recovered), undefined)
})

test('check-only evidence includes current failures, omits unrelated text and survives reordered results', () => {
  const result = changed(failed)
  assert.match(result.text, /Checks · Passed → Failed/)
  assert.match(result.text, /Lint/)
  assert.match(result.text, /TIMED_OUT/)
  assert.ok(result.text.includes(JSON.stringify(failed.checks[1].name)))
  assert.doesNotMatch(result.text, /Tests|Previous feedback|Unrelated title|Private description/)
  assert.deepEqual(changed({ ...failed, checks: [...failed.checks].reverse() }), result)
  const partial = changed({ ...failed, checksState: 'ERROR', checks: [], truncated: true })
  assert.match(partial.text, /No individual failures/)
  assert.match(partial.text, /Partial GitHub details/)
})

test('decision or metadata changes expose only current-head text and keep the reference within transport limits', () => {
  const newHead = 'b'.repeat(40)
  const decision = changed({ ...initial, oid: newHead, reviewDecision: 'CHANGES_REQUESTED' })
  assert.match(decision.text, /Review · Approved → Changes requested/)
  assert.ok(decision.text.includes(newHead))
  assert.ok(decision.text.includes(oid))
  assert.doesNotMatch(decision.text, /Previous feedback|Tests/)
  const reviews = Array.from({ length: 8 }, (_, i) => ({
    ...review,
    author: 'reviewer' + i,
    body: '<'.repeat(1000),
  }))
  const item = { ...initial, reviews }
  const result = changed(item)
  assert.match(result.text, /Reviews · Feedback changed/)
  assert.ok(result.text.includes(reviews[0].body))
  const evidence = { kind: 'github', text: result.text, edited: false }
  assert.deepEqual(taskEvidence(evidence), evidence)
  assert.notDeepEqual(
    changed({ ...item, reviews: reviews.map((r) => ({ ...r, body: 'Edited' })) }).version,
    result.version,
  )
})
