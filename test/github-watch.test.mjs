import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const source = await readFile(new URL('../src/github/watch.ts', import.meta.url), 'utf8')
const { startWatch, refreshWatch, observeWatch, changes, acknowledgeWatch, decodeWatches, watchLimit } =
  await import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))

const issue = {
  kind: 'issue',
  number: 23,
  state: 'OPEN',
  title: 'private title',
  author: 'private author',
  body: 'private description',
}
const summary = {
  kind: 'pr',
  number: 24,
  state: 'OPEN',
  title: 'private title',
  mergeState: 'CLEAN',
  checksState: 'SUCCESS',
  reviewDecision: 'APPROVED',
}
const pr = {
  ...summary,
  body: 'private description',
  oid: 'a'.repeat(40),
  head: 'private branch',
  checks: [
    { name: 'private job', state: 'SUCCESS' },
    { name: 'private optional job', state: 'SKIPPED' },
  ],
  reviews: [
    {
      author: 'private reviewer',
      state: 'APPROVED',
      submittedAt: '2026-11-01T00:00:00Z',
      body: 'private feedback',
    },
  ],
}

test('issue tracking only keeps identity, owner and state, ignoring unrelated items and body edits', () => {
  const watch = startWatch(issue, 'sam')
  assert.throws(() => startWatch({ ...issue, state: 'private note' }, 'sam'), /Invalid GitHub status/)
  assert.deepEqual(watch, { kind: 'issue', number: 23, worker: 'sam', baseline: { state: 'OPEN' } })
  assert.equal(refreshWatch(watch, { ...issue, body: 'new description' }), watch)
  assert.equal(refreshWatch(watch, { ...issue, number: 22, state: 'CLOSED' }), watch)
  assert.equal(refreshWatch(watch, { ...issue, kind: 'pr', state: 'MERGED' }), watch)
  const closed = refreshWatch(watch, { ...issue, state: 'CLOSED' })
  assert.deepEqual(changes(closed), ['Status · Open → Closed'])
  const reverted = refreshWatch(closed, issue)
  assert.deepEqual(changes(reverted), ['Returned to acknowledged state'])
  assert.deepEqual(acknowledgeWatch(reverted), watch)
})

test('list refresh compares with the last acknowledgement and never loses a pending change on reread', () => {
  const watch = startWatch(pr, 'worker-id')
  assert.equal(refreshWatch(watch, summary), watch)
  const dirty = {
    ...summary,
    mergeState: 'DIRTY',
    checksState: 'FAILURE',
    reviewDecision: 'CHANGES_REQUESTED',
  }
  const update = refreshWatch(watch, dirty)
  assert.deepEqual(changes(update), [
    'Merge · Clean → Conflicts',
    'Checks · Passed → Failed',
    'Review · Approved → Changes requested',
  ])
  assert.equal(refreshWatch(update, dirty), update)
  const [restored] = decodeWatches(JSON.stringify([update]))
  assert.deepEqual(restored, update)
  const merged = refreshWatch(restored, { ...summary, state: 'MERGED', mergeState: 'DIRTY' })
  assert.deepEqual(changes(merged), ['Status · Open → Merged'])
  const acknowledged = acknowledgeWatch(update)
  assert.equal(acknowledged.worker, 'worker-id')
  assert.deepEqual(changes(acknowledged), [])
  // Reopening details after acknowledging a list update must not re-notify for the same change.
  const full = { ...pr, ...dirty, checks: [{ name: 'private job', state: 'FAILURE' }], reviews: [] }
  const withEvidence = refreshWatch(acknowledged, full)
  assert.deepEqual(changes(withEvidence), [])
  assert.equal(refreshWatch(withEvidence, full), withEvidence)
})

test('PR details detect check, review and revision changes without storing names or hashing prose', () => {
  const watch = startWatch(pr, 'worker-id')
  const edited = {
    ...pr,
    title: 'ignored',
    body: 'ignored',
    checks: pr.checks.toReversed(),
    reviews: [{ ...pr.reviews[0], body: 'ignored' }],
  }
  assert.equal(refreshWatch(watch, edited), watch)
  const result = refreshWatch(watch, {
    ...edited,
    oid: 'b'.repeat(40),
    checks: [pr.checks[0]],
    reviews: [{ ...pr.reviews[0], submittedAt: '2026-11-02T00:00:00Z' }],
  })
  assert.deepEqual(changes(result), [
    'Head · aaaaaaaa → bbbbbbbb',
    'Checks · Results changed',
    'Reviews · Feedback changed',
  ])
  assert.equal(refreshWatch(result, summary), result)
  assert.doesNotMatch(JSON.stringify(result), /private|ignored|2026-11/)
  assert.deepEqual(decodeWatches(JSON.stringify([result])), [result])
})

test('draft PR, missing rollup and missing decision are distinct from open, passed and approved', () => {
  const watch = startWatch({ ...pr, draft: true, checksState: undefined, reviewDecision: undefined }, 'agent')
  assert.deepEqual(changes(refreshWatch(watch, pr)), [
    'Status · Draft → Open',
    'Checks · No status → Passed',
    'Review · No decision → Approved',
  ])
})

test('storage decoder discards invalid or repeated rows, unexpected text and oversized input', () => {
  const watch = startWatch(pr, 'worker')
  for (const invalid of [null, 'bad json', '{}', '[null]', JSON.stringify([watch]) + ' '.repeat(17000)]) {
    assert.deepEqual(decodeWatches(invalid), [])
  }
  for (const invalid of [
    { number: 0 },
    { number: -1 },
    { number: 1.5 },
    { number: '42' },
    { number: 2 ** 31 },
    { worker: '' },
    { worker: 'x'.repeat(129) },
    { worker: 'bad\nvalue' },
    { kind: 'pull' },
    { baseline: { state: 'BOGUS' } },
    { kind: 'issue', baseline: { state: 'MERGED' } },
    { current: { state: 'OPEN', checksState: 'private' } },
    { current: { state: 'OPEN', oid: 'invalid' } },
    { current: { state: 'OPEN', reviewsHash: 'private' } },
    { current: null },
  ])
    assert.deepEqual(decodeWatches(JSON.stringify([{ ...watch, ...invalid }])), [])
  const extra = { ...watch, body: 'private', baseline: { ...watch.baseline, text: 'private' } }
  assert.deepEqual(decodeWatches(JSON.stringify([extra, { ...watch, worker: 'other' }])), [watch])
  const many = Array.from({ length: watchLimit + 1 }, (_, i) => ({ ...watch, number: i + 1 }))
  assert.deepEqual(decodeWatches(JSON.stringify(many)), many.slice(0, watchLimit))
})

test('manual list reads bind the rollup to its head and detect retargets without storing branch text', () => {
  const original = { ...pr, base: 'private-base' }
  const watch = startWatch(original, 'ari')
  const next = { ...summary, base: original.base, oid: 'b'.repeat(40) }
  const updated = refreshWatch(watch, next)
  assert.deepEqual(changes(updated), ['Head · aaaaaaaa → bbbbbbbb'])
  assert.equal(updated.current.checksHash, undefined)
  assert.equal(updated.current.reviewsHash, undefined)
  const retargeted = refreshWatch(updated, { ...next, base: 'release-private' })
  assert.match(changes(retargeted).join(' '), /Base branch changed/)
  assert.doesNotMatch(JSON.stringify(retargeted), /private/)
  const [saved] = decodeWatches(JSON.stringify([retargeted]))
  assert.deepEqual(saved, retargeted)
  const read = { ...pr, ...next, base: 'release-private' }
  assert.deepEqual(changes(refreshWatch(acknowledgeWatch(saved), read)), [])
  // A legacy record lacks the fingerprint. A first observation only seeds it.
  assert.deepEqual(changes(refreshWatch(startWatch(pr, 'ari'), original)), [])
})

test('local observation age follows verified changes and excludes inherited detail', () => {
  const start = 1700000000000
  const later = start + 3600000
  const saved = startWatch(pr, 'sam')
  const list = { ...summary, oid: pr.oid }
  for (const detail of [
    { ...pr, reviews: [] },
    { ...pr, checks: [] },
  ]) {
    const changed = observeWatch(saved, detail, start)
    assert.equal(changed.observedAt, start)
    assert.equal(observeWatch(changed, list, later), changed)
    assert.equal(observeWatch(changed, { ...detail, truncated: true }, later), changed)
    assert.equal(observeWatch(changed, { ...list, mergeState: 'DIRTY' }, later).observedAt, undefined)
    assert.equal(observeWatch(changed, detail, later).observedAt, later)
    assert.equal(acknowledgeWatch(changed).observedAt, undefined)
  }
  const failed = { ...list, checksState: 'FAILURE' }
  const pending = observeWatch(saved, failed, start)
  assert.equal(observeWatch(pending, failed, start + 1), pending)
  assert.equal(observeWatch(pending, failed, later).observedAt, later)
  assert.equal(observeWatch(pending, { ...failed, checksState: 'PENDING' }, start + 1).observedAt, start + 1)
  for (const observedAt of ['secret', 0, Number.MAX_SAFE_INTEGER]) {
    const [watch] = decodeWatches(JSON.stringify([{ ...pending, observedAt }]))
    assert.equal(watch.observedAt, undefined)
  }
})
