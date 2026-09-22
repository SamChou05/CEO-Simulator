import assert from 'node:assert/strict'
import test from 'node:test'
import { peerHold } from '../server/recovery/peer-hold.mjs'

const scope = { project: 'local', task: 't', worker: 'A', attempt: 'run', turn: 'provider' }
const message = (id, fields) => ({
  id,
  from: 'B',
  to: 'A',
  at: 100,
  kind: 'message',
  state: 'sent',
  text: 'private',
  ...fields,
})
function fixture(messages = []) {
  const task = { id: 't', worker: 'A', title: 'private' }
  const attempt = { id: 'run', worker: 'A', turn: 'provider' }
  const project = {
    id: 'local',
    tasks: [task],
    messages,
    workers: ['A', 'B', 'C'].map((id) => ({ id, name: 'private', chat: [{ text: 'private' }] })),
  }
  return { project, task, attempt, hold: () => peerHold(project, task, attempt) }
}

test('pending incoming, outgoing and human messages retain only ordered receipt metadata', () => {
  const { hold, project } = fixture([
    message('closed', { state: 'acted' }),
    message('incoming', { kind: 'handoff', defer: true, files: 'private', remaining: 'private' }),
    message('human', { from: undefined, createdByUser: true, kind: 'question', at: 200 }),
    message('elsewhere', { to: 'C' }),
    message('outgoing', { from: 'A', to: 'C', state: 'received', result: 'private' }),
    message('gone', { dismissed: true }),
  ])
  const before = structuredClone(project)
  const expected = {
    ...scope,
    messages: [
      {
        id: 'incoming',
        from: 'B',
        to: 'A',
        at: 100,
        kind: 'handoff',
        state: 'sent',
        defer: true,
        dismissed: false,
        linked: false,
      },
      {
        id: 'human',
        from: null,
        to: 'A',
        at: 200,
        kind: 'question',
        state: 'sent',
        defer: false,
        dismissed: false,
        linked: false,
      },
      {
        id: 'outgoing',
        from: 'A',
        to: 'C',
        at: 100,
        kind: 'message',
        state: 'received',
        defer: false,
        dismissed: false,
        linked: false,
      },
    ],
    total: 3,
    related: false,
  }
  assert.deepEqual(hold(), expected)
  assert.equal(JSON.stringify(hold()), JSON.stringify(expected))
  assert.deepEqual(project, before)
  for (const m of project.messages) m.state = 'acted'
  assert.equal(hold(), undefined)
})

test('each exact task, resume or delivery link holds even dismissed or acted history, once per record', () => {
  for (const links of [
    { task: 't' },
    { resume: 't' },
    { attempt: 'run' },
    { task: 't', resume: 't', attempt: 'run' },
  ]) {
    const row = message('past', { to: 'C', state: 'acted', dismissed: true, ...links })
    const { hold } = fixture([row])
    assert.deepEqual(hold(), {
      ...scope,
      messages: [
        {
          id: 'past',
          from: 'B',
          to: 'C',
          at: 100,
          kind: 'message',
          state: 'acted',
          defer: false,
          dismissed: true,
          linked: true,
          ...links,
        },
      ],
      hasLinked: true,
      total: 1,
      related: false,
    })
  }
  const unrelated = message('other', {
    to: 'C',
    task: 'other',
    resume: 'other',
    attempt: 'provider',
    senderAttempt: 'run',
  })
  assert.equal(fixture([unrelated]).hold(), undefined)
})

test('each delegated or continuation condition holds independently of any receipt', () => {
  for (const change of [
    ({ task }) => (task.parent = 'lead'),
    ({ task }) => (task.peer = true),
    ({ task }) => (task.continuation = 'private'),
    ({ attempt }) => (attempt.dismissedQuestion = 'question'),
    ({ attempt }) => (attempt.deliveries = ['delivery']),
    ({ attempt }) => (attempt.deferred = ['finding']),
    ({ project }) => project.tasks.push({ id: 'child', parent: 't', status: 'cancelled' }),
  ]) {
    const f = fixture()
    f.attempt.deliveries = []
    f.attempt.deferred = []
    assert.equal(f.hold(), undefined)
    change(f)
    assert.deepEqual(f.hold(), { ...scope, messages: [], total: 0, related: true })
    f.project.messages.push(message('active'))
    assert.equal(f.hold().related, true)
    assert.equal(f.hold().total, 1)
  }
})

test('invalid and ambiguous blockers still count when no receipt can be opened', () => {
  const invalid = [
    { id: undefined },
    { id: 42 },
    { id: '' },
    { id: 'bad id' },
    { attempt: 'invalid attempt' },
    { resume: 5 },
    { id: 'x'.repeat(257) },
    { from: 'missing' },
    { from: 'A' },
    { from: null, createdByUser: false },
    { to: null },
    { to: 'unknown' },
    { from: 'bad id' },
    { to: 'bad id' },
    { from: 'C' },
    { to: 'C' },
    { at: 0 },
    { at: 1.5 },
    { at: 8640000000000001 },
    { at: 'today' },
    { kind: 'other' },
    { state: 'unknown' },
    { defer: 1 },
    { dismissed: 'yes' },
    { id: 'repeated' },
    { id: 'repeated' },
    { id: 'history' },
  ].map((fields, i) => message('m' + i, { task: 't', ...fields }))
  const { project, hold } = fixture([...invalid, message('history', { state: 'acted', to: 'C' })])
  project.workers.push({ id: 'C' }, { id: 'bad id' })
  assert.deepEqual(hold(), { ...scope, messages: [], total: invalid.length, related: false, hasLinked: true })
})

test('the five verified links prioritize task history and disqualify late duplicates', () => {
  const rows = Array.from({ length: 8 }, (_, i) => message('row-' + i))
  const { hold } = fixture([...rows, message('row-0', { state: 'acted' }), message('row-1', { to: 'C' })])
  const result = hold()
  assert.equal(result.total, 8)
  assert.deepEqual(
    result.messages.map((m) => m.id),
    ['row-2', 'row-3', 'row-4', 'row-5', 'row-6'],
  )
  Object.assign(rows[7], { task: scope.task, state: 'acted' })
  assert.equal(hold().hasLinked, true)
  assert.deepEqual(
    hold().messages.map((m) => m.id),
    ['row-7', 'row-2', 'row-3', 'row-4', 'row-5'],
  )
  rows[2].dismissed = true
  assert.deepEqual(
    hold().messages.map((m) => m.id),
    ['row-7', 'row-3', 'row-4', 'row-5', 'row-6'],
  )
})

test('linked and pending groups retain snapshot order without spending slots on ambiguous history', () => {
  const { project, hold } = fixture([
    message('first'),
    message('question', { task: scope.task, kind: 'question' }),
    message('second'),
    message('ambiguous', { task: scope.task }),
    message('delivery', { attempt: scope.attempt, state: 'acted' }),
    message('third'),
    message('answer', { resume: scope.task, dismissed: true }),
    message('ambiguous', { state: 'acted' }),
  ])
  const before = structuredClone(project)
  const result = hold()
  assert.equal(result.total, 7)
  assert.equal(result.hasLinked, true)
  assert.deepEqual(
    result.messages.map((m) => m.id),
    ['question', 'delivery', 'answer', 'first', 'second'],
  )
  assert.deepEqual(project, before)
})
