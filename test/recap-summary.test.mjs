import assert from 'node:assert/strict'
import test from 'node:test'
import { threadKey } from '../src/attention/signals.mjs'
import { recap } from '../src/recap/summary.mjs'
import { nextReview, readReview } from '../src/recap/review.mjs'

const project = (extra) => ({
  id: 'release',
  tasks: [],
  events: [],
  issues: [],
  notes: [],
  messages: [],
  workers: [
    { id: 'dev', chat: [] },
    { id: 'qa', chat: [] },
  ],
  ...extra,
})
const task = (id, status, extra) => ({ id, title: id, worker: 'dev', at: 1, deps: [], status, ...extra })
const event = (at, kind, ref, text) => ({ id: kind + at, at, kind, ref, text })
const issue = (id, kind, extra) => ({ id, kind, title: id, at: 1, worker: 'dev', ...extra })
const ids = (rows) => rows.map((row) => row.panel.id)
const ended = (endedAt) => ({ status: 'completed', worker: 'dev', endedAt, turn: 'turn' })

test('only an actual completion, reviewed acceptance or matching final attempt can date a result', () => {
  const p = project({
    tasks: [
      task('reviewed', 'completed', { review: true, attempts: [ended(7)] }),
      task('lost', 'completed', { attempts: [ended(19)] }),
      task('pending', 'waiting', { attempts: [ended(20)] }),
      task('created', 'completed', { at: 15 }),
      task('prior', 'completed', { attempts: [ended(10)] }),
      task('different', 'completed', { attempts: [{ ...ended(20), worker: 'qa' }] }),
      task('clock', 'completed', { attempts: [{ ...ended(20), startedAt: 25 }] }),
      task('done', 'completed', { attempts: [ended(11)] }),
      task('fallback', 'completed', { attempts: [ended(13)] }),
    ],
    issues: [
      issue('accepted', 'review', { task: 'reviewed', closed: 'Accept result' }),
      issue('evicted', 'review', { task: 'lost', closed: 'Accept result' }),
    ],
    events: [
      event(15, 'task', 'created', 'Assigned “created”'),
      event(16, 'decision', 'accepted', 'Resolved review'),
      event(14, 'task', 'done', 'Completed “done”'),
      event(12, 'task', 'done', 'Completed “done”'),
    ],
  })
  const { finished, decisions } = recap(p, 10)
  assert.deepEqual(
    finished.map(({ at, panel }) => [at, panel]),
    [
      [16, { kind: 'task', id: 'reviewed' }],
      [14, { kind: 'task', id: 'done' }],
      [13, { kind: 'task', id: 'fallback' }],
    ],
  )
  assert.deepEqual(decisions, [])
})

test('a revised shared answer has one brief destination and leaves unanswered requests visible', () => {
  const p = project({
    issues: [
      issue('a', 'question', { closed: 'Yes' }),
      issue('b', 'question', { closed: 'Yes' }),
      issue('open', 'question'),
      issue('prompt', 'permission', { closed: 'Decline' }),
      issue('unknown', 'permission', { closed: 'Expired', at: 20 }),
    ],
    notes: [
      {
        id: 'shared',
        decision: true,
        issue: 'a',
        sources: [{ issue: 'a' }, { issue: 'b' }],
        text: 'Use two weeks',
        at: 11,
        updatedAt: 18,
        revision: 2,
      },
      { id: 'old', decision: true, text: 'Retired policy', at: 2, withdrawn: true, updatedAt: 17 },
    ],
    events: ['a', 'b', 'prompt'].map((ref, i) => event(12 + i, 'decision', ref, 'Resolved')),
  })
  const rows = recap(p, 10, { muted: true })
  assert.deepEqual(
    rows.decisions.map((r) => [r.label, r.at, r.panel]),
    [
      ['Decision revised', 18, { kind: 'brief', id: 'shared' }],
      ['Decision withdrawn', 17, { kind: 'brief', id: 'old' }],
      ['Request closed', 14, { kind: 'issue', id: 'prompt' }],
    ],
  )
  assert.equal(rows.decisions[2].detail, 'Decline')
  assert.deepEqual(ids(rows.risks), ['open'])
})

test('only unresolved, matching delivery attempts stay actionable after a retry', () => {
  const stopped = { id: 'turn', worker: 'qa', status: 'interrupted', startedAt: 1, endedAt: 4 }
  const receipt = { to: 'qa', attempt: stopped.id, attempts: [stopped], state: 'received' }
  const p = project({
    messages: [
      { ...receipt, id: 'pending', text: 'Review this' },
      { ...receipt, id: 'retried', text: 'Retried', attempt: 'new' },
      { ...receipt, id: 'other', text: 'Different owner', to: 'dev' },
      { ...receipt, id: 'acted', text: 'Answered', state: 'acted' },
      { ...receipt, id: 'dismissed', text: 'Dismissed', dismissed: true },
    ],
  })
  const { risks } = recap(p, 100, { muted: true })
  assert.deepEqual(
    risks.map((row) => row.panel),
    [{ kind: 'message', id: 'pending' }],
  )
  assert.equal(risks[0].at, 4)
})

test('muted projects keep current actionable risks with exact targets, never retired log warnings', () => {
  const p = project({
    tasks: [
      task('auth', 'blocked'),
      task('edit', 'waiting'),
      task('build', 'waiting'),
      task('checkout', 'waiting', { waitReason: 'Missing commit' }),
      task('stopped', 'failed'),
      task('retired', 'cancelled'),
      task('dependent', 'waiting', { deps: ['retired'] }),
      task('ordinary', 'waiting', { deps: ['build'] }),
      task('done', 'completed', { attempts: [ended(25)] }),
    ],
    issues: [
      issue('budget:mission:m', 'budget', { at: 50 }),
      issue('decision-change:edit', 'decision change', { task: 'edit' }),
      issue('task-check:build', 'check', { task: 'build' }),
      issue('guard', 'exchange', { message: 'a', deliveries: ['a', 'b'] }),
      issue('authz', 'permission', { task: 'auth', reason: 'secret command', permissions: { secret: true } }),
      issue('past', 'failed', { task: 'stopped', closed: 'Dismiss' }),
    ],
    messages: ['a', 'b', 'other', 'ignored'].map((id) => ({
      id,
      to: 'qa',
      text: id,
      failed: true,
      state: 'sent',
      dismissed: id === 'ignored',
    })),
    events: [event(30, 'warning', 'done', 'Budget decision needed in Usage')],
    notes: [{ id: 'n', text: 'Routine note', at: 21 }],
  })
  const result = recap(p, 20, { muted: true })
  assert.equal(result.risks[0].panel.id, 'authz')
  assert.deepEqual(result.risks.map((r) => [r.panel.kind, r.panel.id]).sort(), [
    ['issue', 'authz'],
    ['issue', 'guard'],
    ['message', 'other'],
    ['task', 'build'],
    ['task', 'checkout'],
    ['task', 'dependent'],
    ['task', 'edit'],
    ['task', 'stopped'],
    ['usage', 'budget:mission:m'],
  ])
  assert.equal(result.risks.find((r) => r.panel.kind === 'usage').at, undefined)
  assert.doesNotMatch(JSON.stringify(result), /secret/)
  assert.deepEqual([...result.finished, ...result.evidence], [])
})

test('check links target the recorded run and shared checkout changes never imply authorship', () => {
  const before = { revision: 'a'.repeat(40), dirty: false, branch: 'main' }
  const after = { ...before, revision: 'b'.repeat(40) }
  const check = {
    id: 'run',
    name: 'Lint',
    worker: 'qa',
    cwd: '/fixture',
    branch: 'main',
    source: 'package.json',
    stdout: { bytes: 10, digest: 'b'.repeat(64) },
    stderr: { bytes: 0, digest: 'a'.repeat(64) },
    revision: after.revision,
    status: 'passed',
    code: 0,
    startedAt: 12,
    endedAt: 15,
  }
  const run = {
    ...ended(14),
    before,
    after,
    shared: true,
    startedAt: 11,
    verified: [{ task: 'prereq', revision: before.revision }],
  }
  const p = project({
    tasks: [
      task('prereq', 'completed'),
      task('compile', 'completed', { checkRuns: [check], attempts: [run] }),
      task('dirty', 'working', { attempts: [{ ...run, after: { ...after, dirty: true }, verified: [] }] }),
      task('stale', 'queued', { checkRuns: [check, { ...check, status: 'running' }] }),
      task('invalid', 'working', { checkRuns: [{ ...check, code: 1 }] }),
      task('malformed', 'waiting', { checkRuns: {} }),
      task('clock', 'working', { checkRuns: [{ ...check, startedAt: 19 }] }),
      task('unverified', 'working', { checkRuns: [{ ...check, stdout: undefined }] }),
    ],
    events: [event(18, 'command', 'compile', 'Tests passed'), event(16, 'note', 'n', 'Updated note')],
    notes: [{ id: 'n', text: 'A saved finding', at: 1 }],
  })
  const { evidence } = recap(p, 10)
  assert.deepEqual(
    evidence.map(({ at, label }) => [at, label]),
    [
      [16, 'Updated note'],
      [15, 'Check passed'],
      [14, 'Shared checkout changed'],
      [11, 'Prerequisites verified'],
    ],
  )
  assert.deepEqual(evidence[1].panel, { kind: 'task', id: 'compile', tab: 'checks', source: 'run' })
  assert.equal(evidence[2].detail, 'aaaaaaaa → bbbbbbbb')
  assert.deepEqual(ids(recap({ ...p, demo: true }, 10).evidence), ['n'])
  const quiet = new Map([[threadKey(p, 'dev'), {}]])
  assert.deepEqual(ids(recap(p, 10, { quiet }).evidence), ['n', 'compile'])
  assert.deepEqual(recap(p, 10, { quiet }).finished, [])
})

test('bounded history, invalid cutoffs, key collisions and timestamp ties are deterministic', () => {
  const p = project({
    issues: [issue('x', 'review')],
    tasks: [task('x', 'completed', { attempts: [ended(20)] })],
    notes: ['z', 'x'].map((id) => ({ id, text: 'Finding ' + id, at: 20 })),
    events: Array.from({ length: 200 }, (_, i) => event(i + 10, 'command', 'x', 'ok')),
  })
  const copy = structuredClone(p)
  const summary = recap(p, 0)
  assert.equal(summary.limited, true)
  assert.equal(recap(p, 10).limited, false)
  assert.equal(recap(p, 10, { seen: new Set() }).limited, true)
  const all = [...summary.finished, ...summary.risks, ...summary.evidence]
  assert.equal(new Set(all.map((row) => row.key)).size, 4)
  assert.deepEqual(recap(p, 0), summary)
  assert.deepEqual(p, copy)
  assert.deepEqual(recap({ ...p, notes: [...p.notes].reverse() }, 0), summary)
  for (const cutoff of [undefined, -1, NaN, '1', 20]) {
    const result = recap(p, cutoff)
    assert.deepEqual(result.finished, [])
    assert.deepEqual(result.evidence, [])
    assert.deepEqual(ids(result.risks), ['x'])
  }
})

test('a review remembers only the newest millisecond and distinguishes revisions and destinations', () => {
  const p = project({
    tasks: [task('x', 'completed', { attempts: [ended(20)] })],
    notes: [
      { id: 'x', text: 'Original', decision: true, at: 20 },
      { id: 'older', text: 'Earlier', at: 19 },
    ],
  })
  const mark = (marker) => {
    const { finished, decisions, evidence } = recap(p, marker.at, { seen: marker.seen })
    const next = nextReview(marker, [...finished, ...decisions, ...evidence], 25)
    return next && readReview(JSON.stringify(next), 25)
  }
  const first = mark({ at: 0 })
  assert.equal(first.at, 20)
  assert.equal(first.seen.size, 2)
  assert.equal(mark(first), undefined)
  Object.assign(p.notes[0], { text: 'Revised', revision: 2, updatedAt: 20 })
  p.tasks = []
  const second = mark(first)
  assert.equal(second.seen.size, 3)
  assert.equal(mark(second), undefined)
  p.notes.push({ id: 'later', text: 'Later', at: 21 }, { id: 'future', text: 'Future', at: 26 })
  const third = mark(second)
  assert.equal(third.at, 21)
  assert.equal(third.seen.size, 1)
  assert.equal(mark(third), undefined)
})

test('legacy review times stay exclusive and invalid or future markers leave history available', () => {
  assert.deepEqual(readReview('10', 20), { at: 10 })
  for (const text of ['', 'bad', '{', '21', '{"v":2,"at":21,"seen":[]}', '{"v":2,"at":10,"seen":[2]}']) {
    assert.deepEqual(readReview(text, 20), { at: 0 })
  }
})
