import test from 'node:test'
import assert from 'node:assert/strict'
import { catchUp } from '../src/attention/catchup.mjs'

const project = (overrides = {}) => ({
  id: 'orbit',
  workers: [{ id: 'w', name: 'Nova', chat: [] }],
  tasks: [],
  issues: [],
  notes: [],
  events: [],
  messages: [],
  ...overrides,
})
const event = (at, kind, ref, text) => ({ id: 'e' + at, at, worker: 'w', kind, ref, text })
const issue = (id, kind, at, extra) => ({ id, kind, at, worker: 'w', title: id, ...extra })
const task = (id, status, endedAt) => ({
  id,
  status,
  worker: 'w',
  title: id,
  at: 1,
  attempts: endedAt ? [{ status, endedAt }] : [],
})
const chat = (at, text) => ({ id: 'c' + at, role: 'agent', at, text })
const summary = (rows) => rows.map(({ at, kind, panel }) => [at, kind, panel.kind, panel.id])

test('catch-up crosses projects with stable keys, a strict boundary and deterministic ties', () => {
  const first = project({
    issues: [issue('a', 'permission', 10), issue('b', 'permission', 11), issue('c', 'failed', 11)],
    notes: [{ id: 'note', text: 'Use the new API', at: 12 }],
  })
  const second = project({ id: 'demo', demo: true, issues: [issue('b', 'permission', 11)] })
  const before = structuredClone(first)
  const rows = catchUp([first, second], 10)
  assert.deepEqual(summary(rows), [
    [12, 'finding', 'brief', 'note'],
    [11, 'risk', 'issue', 'c'],
    [11, 'decision', 'issue', 'b'],
    [11, 'decision', 'issue', 'b'],
  ])
  assert.equal(rows[0].project, first)
  assert.equal(new Set(rows.map((r) => r.key)).size, 4)
  assert.deepEqual(catchUp([second, first], 10), rows)
  assert.deepEqual(first, before)
  assert.equal(catchUp([first], 0).length, 4)
  assert.deepEqual(catchUp([first], 12), [])
})

test('completion uses the task event, retained attempt or review acceptance, never assignment time', () => {
  const p = project({
    tasks: [
      { ...task('api', 'completed', 15), result: 'Tests passed' },
      task('schema', 'completed', 13),
      task('legacy', 'completed'),
      task('reviewed', 'completed', 5),
      { ...task('pending', 'blocked'), attempts: [{ status: 'completed', endedAt: 18 }] },
      { ...task('unknown', 'completed'), at: 18 },
    ],
    workers: [{ id: 'w', name: 'Nova', chat: [chat(15, 'Tests passed')] }],
    issues: [
      issue('review', 'review', 6, { task: 'reviewed', closed: 'Accept result' }),
      issue('hold', 'review', 18, { task: 'pending' }),
    ],
    events: [
      event(11, 'task', 'legacy', 'Completed “Legacy”'),
      event(16, 'task', 'api', 'Completed “API”'),
      event(17, 'decision', 'review', 'Resolved “Review”'),
      event(19, 'command', 'run', 'Command finished'),
      event(20, 'task', 'unknown', 'Assigned “Unknown”'),
    ],
  })
  const rows = catchUp([p], 10)
  assert.deepEqual(summary(rows), [
    [18, 'decision', 'issue', 'hold'],
    [17, 'result', 'task', 'reviewed'],
    [16, 'result', 'task', 'api'],
    [13, 'result', 'task', 'schema'],
    [11, 'result', 'task', 'legacy'],
  ])
  assert.equal(rows[2].detail, 'Tests passed')
})

test('a resolution supersedes an open issue, recorded decision and matching chat evidence', () => {
  const p = project({
    issues: [
      issue('expiry', 'question', 1, { closed: 'Keep seven days' }),
      issue('policy', 'question', 12, { closed: 'Keep existing links' }),
      issue('stale', 'permission', 17, { closed: 'Expired' }),
    ],
    notes: [
      { id: 'n1', issue: 'expiry', decision: true, text: 'Use seven days', at: 13 },
      { id: 'n2', issue: 'policy', decision: true, text: 'Keep existing links', at: 14 },
      { id: 'n3', worker: 'w', source: 'c11', text: 'New finding', at: 2 },
    ],
    events: [event(15, 'decision', 'policy', 'Resolved policy'), event(16, 'note', 'n3', 'Updated note')],
    workers: [{ id: 'w', chat: [chat(11, 'New finding')] }],
  })
  const rows = catchUp([p], 10)
  assert.deepEqual(summary(rows), [
    [16, 'finding', 'brief', 'n3'],
    [15, 'decision', 'issue', 'policy'],
    [13, 'decision', 'issue', 'expiry'],
  ])
  assert.equal(rows[1].detail, 'Keep existing links')
})

test('risks target current evidence, excluding superseded warnings and duplicate failures', () => {
  const p = project({
    tasks: [
      task('fixed', 'completed', 7),
      task('stopped', 'interrupted', 14),
      task('test', 'failed', 16),
      { ...task('qa', 'waiting'), waitReason: 'Missing commit c2a' },
      task('live', 'working'),
    ],
    issues: [
      issue('turn', 'failed', 16, { task: 'test', reason: 'No connection' }),
      issue('delivery', 'delivery', 17, { message: 'm' }),
      issue('old', 'failed', 2, { task: 'stopped', closed: 'Resume' }),
    ],
    messages: [{ id: 'm', text: 'Question', at: 13, failed: true, to: 'w' }],
    events: [
      event(5, 'warning', 'fixed', 'Old overlap'),
      event(15, 'task', 'qa', 'Waiting for code in this checkout'),
      event(18, 'warning', 'live', 'Shared edits'),
    ],
  })
  const rows = catchUp([p], 4)
  assert.deepEqual(summary(rows), [
    [18, 'risk', 'thread', 'w'],
    [17, 'risk', 'issue', 'delivery'],
    [16, 'risk', 'issue', 'turn'],
    [15, 'risk', 'task', 'qa'],
    [14, 'risk', 'task', 'stopped'],
    [7, 'result', 'task', 'fixed'],
  ])
  assert.equal(rows[0].panel.tab, 'activity')
  assert.equal(rows[0].panel.source, 'e18')
  assert.equal(rows[3].detail, 'Missing commit c2a')
})

test('one link per peer reply or action, including delayed delivery and agent answers to user messages', () => {
  const p = project({
    messages: [
      {
        id: 'q',
        kind: 'question',
        text: 'How long?',
        to: 'w',
        state: 'acted',
        at: 2,
        actedAt: 15,
        result: '7 days',
      },
      {
        id: 'reply',
        replyTo: 'q',
        from: 'w',
        to: 'b',
        kind: 'message',
        state: 'sent',
        at: 15,
        text: '7 days',
      },
      {
        id: 'm',
        kind: 'handoff',
        from: 'w',
        to: 'b',
        state: 'received',
        at: 2,
        receivedAt: 11,
        text: 'Ready',
        remaining: 'Run the browser tests.',
      },
      {
        id: 'answer',
        kind: 'question',
        createdByUser: true,
        to: 'w',
        at: 3,
        state: 'acted',
        actedAt: 16,
        text: 'Ready?',
        result: 'Yes',
      },
      { id: 'skip', kind: 'message', createdByUser: true, to: 'w', at: 20, text: 'Outgoing' },
      { id: 'dismissed', dismissed: true, at: 21, text: 'Dismissed' },
    ],
    workers: [{ id: 'w', name: 'Nova', chat: [chat(16, 'Yes')] }],
  })
  const rows = catchUp([p], 10)
  assert.deepEqual(summary(rows), [
    [16, 'message', 'message', 'answer'],
    [15, 'message', 'message', 'reply'],
    [11, 'message', 'message', 'm'],
  ])
  assert.equal(rows[0].detail, 'Yes')
  assert.equal(rows[2].title, 'Handoff from Nova')
  assert.match(rows[2].detail, /Run the browser tests/)
  assert.equal(rows[2].worker, 'b')
})

test('chat catch-up retains one complete response per thread and anchors it to the actual item', () => {
  const p = project({
    workers: [
      { id: 'w', chat: [chat(11, 'Progress'), chat(12, 'A\n\n long response '.repeat(40))] },
      { id: 'active', run: {}, chat: [chat(14, 'Streaming…')] },
      { id: 'reporter', run: {}, chat: [chat(3, 'Result ready'), chat(17, 'Streaming…')] },
    ],
    events: [{ ...event(15, 'reply', 'c3', 'Result ready'), worker: 'reporter' }],
  })
  const rows = catchUp([p], 10)
  assert.deepEqual(summary(rows), [
    [15, 'message', 'thread', 'reporter'],
    [12, 'message', 'thread', 'w'],
  ])
  assert.equal(rows[1].panel.source, 'c12')
  assert.equal(rows[1].title.length, 96)
  assert.ok(!rows[1].title.includes('\n'))
})
