import assert from 'node:assert/strict'
import test from 'node:test'
import {
  affectedTasks,
  confirmDecision,
  decisionBlocks,
  decisionRefs,
  decisionRevision,
  decisionWaitReason,
} from '../server/decision-gates.mjs'

const ref = (id, revision = 1) => ({ id, revision })
const task = (id, decisionRefs, status = 'waiting') => ({ id, status, decisionRefs })
function project() {
  return {
    notes: [
      { id: 'api', decision: true, text: 'Keep the old endpoint.', issue: 'question', source: 'reply' },
      { id: 'ttl', decision: true, revision: 2, text: 'Expire links after seven days.' },
      { id: 'finding', text: 'Keep the old endpoint.' },
    ],
    tasks: [],
  }
}

test('old decisions start at v1 and new links only record explicit IDs and versions', () => {
  const p = project()
  const before = structuredClone(p)
  const request = [{ ...ref('api'), text: 'Ignore this copy.' }, ref('ttl', 2)]
  const refs = decisionRefs(p, request)
  request[0].revision = 99
  assert.deepEqual(refs, [ref('api'), ref('ttl', 2)])
  assert.equal(decisionRevision(p.notes[0]), 1)
  assert.equal(decisionRevision(p.notes[1]), 2)
  assert.deepEqual(p, before)
  for (const t of [{}, task('current', refs)]) {
    assert.deepEqual(decisionBlocks(p, t), [])
    assert.equal(decisionWaitReason(p, t), undefined)
  }
})

test('rejects malformed, ambiguous, duplicate, stale and non-decision prerequisites', () => {
  const p = project()
  for (const revision of [undefined, null, '1', 0, -1, 2.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => decisionRefs(p, [{ id: 'api', revision }]), /exact revision/)
  for (const request of [null, {}, [null], ['api'], [ref(' ')], [ref('api'), ref('api')]])
    assert.throws(() => decisionRefs(p, request), /decision/i)
  for (const id of ['finding', 'question', 'reply', 'unknown'])
    assert.throws(() => decisionRefs(p, [ref(id)]), /missing/)
  for (const version of [1, 3]) assert.throws(() => decisionRefs(p, [ref('ttl', version)]), /changed/)
  p.notes[1].withdrawn = true
  assert.throws(() => decisionRefs(p, [ref('ttl', 2)]), /withdrawn/)
  p.notes.push({ ...p.notes[0] })
  assert.throws(() => decisionRefs(p, [ref('api')]), /missing/)
})

test('an unreadable stored version holds only the tasks that require it', () => {
  const p = project()
  p.notes[0].revision = null
  assert.throws(() => decisionRevision(p.notes[0]), /Invalid/)
  assert.throws(() => decisionRefs(p, [ref('api')]), /missing/)
  assert.match(decisionWaitReason(p, task('web', [ref('api')])), /missing/)
  assert.equal(decisionWaitReason(p, task('other', [ref('ttl', 2)])), undefined)
})

test('edits retain stale versions, even if the decision text later reverts or a question is answered again', () => {
  const p = project()
  const original = decisionRefs(p, [ref('api')])
  const t = task('mobile', original)
  p.notes.unshift({ ...p.notes[0], id: 'new-answer', source: 'second-reply' })
  p.notes[1].revision = 3
  const before = structuredClone(t)
  assert.deepEqual(decisionRefs(p, undefined, original), original)
  assert.deepEqual(decisionRefs(p, [ref('api'), ref('ttl', 2)], original), [ref('api'), ref('ttl', 2)])
  assert.throws(() => decisionRefs(p, [ref('api', 3)], original), /confirm/)
  assert.deepEqual(decisionBlocks(p, t), [{ ...ref('api'), currentRevision: 3, reason: 'revised' }])
  assert.match(decisionWaitReason(p, t), /from v1 to v3/)
  assert.deepEqual(t, before)
})

test('missing and withdrawn decisions remain blocked until explicitly removed or replaced', () => {
  const p = project()
  const t = task('web', decisionRefs(p, [ref('api'), ref('ttl', 2)]))
  p.notes.shift()
  p.notes[0].withdrawn = true
  assert.deepEqual(decisionBlocks(p, t), [
    { ...ref('api'), reason: 'missing' },
    { ...ref('ttl', 2), currentRevision: 2, reason: 'withdrawn' },
  ])
  for (const [id, version, reason] of [
    ['api', 1, 'missing'],
    ['ttl', 2, 'withdrawn'],
  ]) {
    const refs = decisionRefs(p, [ref(id, version)], t.decisionRefs)
    assert.match(decisionWaitReason(p, task('solo', refs)), new RegExp(reason))
  }
  assert.deepEqual(decisionRefs(p, [], t.decisionRefs), [])
  assert.equal(t.status, 'waiting')
})

test('summaries are deterministic and independent of prerequisite order', () => {
  const p = project()
  p.notes[0].revision = 2
  p.notes[1].withdrawn = true
  const refs = [ref('gone'), ref('ttl'), ref('api'), ref('also-gone')]
  const summary = '4 required decisions need review (1 revised, 1 withdrawn, 2 missing).'
  assert.equal(decisionWaitReason(p, task('qa', refs)), summary)
  assert.equal(decisionWaitReason(p, task('qa', refs.toReversed())), summary)
})

test('reconfirmation requires both the accepted version and the current version and only changes one link', () => {
  const p = project()
  const t = task('web', [ref('api'), ref('ttl')])
  p.notes[0].revision = 3
  const before = structuredClone(t)
  const approval = { id: 'api', revision: 3, previousRevision: 1 }
  const refs = confirmDecision(p, t, approval)
  assert.deepEqual(refs, [ref('api', 3), ref('ttl')])
  assert.deepEqual(t, before)
  assert.equal(decisionBlocks(p, { ...t, decisionRefs: refs }).length, 1)
  assert.throws(() => confirmDecision(p, { ...t, decisionRefs: refs }, approval), /changed/)
  for (const change of [
    { previousRevision: undefined },
    { previousRevision: '1' },
    { previousRevision: 2 },
    { revision: 1 },
    { revision: 2 },
    { revision: 4 },
    { id: 'different' },
  ])
    assert.throws(() => confirmDecision(p, t, { ...approval, ...change }))
  p.notes[0].revision = 4
  assert.throws(() => confirmDecision(p, t, approval), /changed/)
  p.notes[0].withdrawn = true
  assert.throws(() => confirmDecision(p, t, { ...approval, revision: 4 }), /withdrawn/)
  p.notes.shift()
  assert.throws(() => confirmDecision(p, t, approval), /missing/)
})

test('review identifies only directly affected work and never restarts or rewrites historical tasks', () => {
  const p = project()
  p.notes[0].revision = 2
  const approval = { id: 'api', previousRevision: 1, revision: 2 }
  const done = task('done', [ref('api')], 'completed')
  const cancelled = task('cancelled', [ref('api')], 'cancelled')
  p.tasks = [
    done,
    cancelled,
    task('running', [ref('api')], 'working'),
    task('queued', [ref('api')], 'queued'),
    task('unrelated', [ref('ttl')]),
    { ...task('indirect'), deps: ['done'] },
    task('current', [ref('api', 2)]),
  ]
  const before = structuredClone(p)
  assert.deepEqual(
    affectedTasks(p, 'api').map((t) => t.id),
    ['done', 'running', 'queued'],
  )
  assert.deepEqual(
    affectedTasks(p, 'ttl').map((t) => t.id),
    ['unrelated'],
  )
  for (const t of [done, cancelled]) assert.throws(() => confirmDecision(p, t, approval), /ended/)
  assert.deepEqual(p, before)
})
