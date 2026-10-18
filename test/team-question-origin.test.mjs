import test from 'node:test'
import assert from 'node:assert/strict'
import { teamSignals } from '../server/team-signals.mjs'
import { makeProject } from '../server/store.mjs'

function fixture() {
  const p = makeProject('Work', '/repo', 'main')
  p.workers = ['Lead', 'QA', 'API'].map((name) => ({ id: name + '-id', name }))
  return p
}

const question = (overrides = {}) => ({
  kind: 'question',
  from: 'QA-id',
  to: 'API-id',
  state: 'received',
  ...overrides,
})

test('relay_team includes only a verified originating assignment', () => {
  const p = fixture()
  p.tasks.push({ id: 'waiting', worker: 'QA-id', status: 'waiting' })
  p.messages.push(question({ task: 'waiting' }))
  assert.deepEqual(teamSignals(p).questions, [{ from: 'QA', to: 'API', state: 'received', task: 'waiting' }])
})

test('question assignment metadata omits unsafe, stale, and user-authored links', () => {
  const p = fixture()
  const run = { id: 'new', worker: 'QA-id' }
  const current = { id: 'working', worker: 'QA-id', status: 'working', attempts: [run] }
  const linked = { task: current.id, senderAttempt: run.id }
  const received = { from: 'QA', to: 'API', state: 'received' }
  for (const [scenario, fields, override] of [
    ['valid', {}, {}],
    ['stale attempt', {}, { senderAttempt: 'old' }],
    ['invalid matching ID', { attempts: [{ ...run, id: ' ' }] }, { senderAttempt: ' ' }],
    ['duplicate attempt', { attempts: [run, run] }, {}],
    ['wrong attempt owner', { attempts: [{ ...run, worker: 'API-id' }] }, {}],
    ['unknown status', { status: 'mystery' }, {}],
    ['finished task', { status: 'completed' }, {}],
    ['cancelled task', { status: 'cancelled' }, {}],
    ['reassigned', { worker: 'Lead-id' }, {}],
    ['duplicate task', {}, {}],
    ['missing task', {}, { task: 'missing' }],
    ['invalid task ID', { id: 'bad\nvalue' }, { task: 'bad\nvalue' }],
    ['user-authored', {}, { createdByUser: true }],
    ['legacy working', {}, { senderAttempt: undefined }],
    ['legacy user-authored', { status: 'waiting' }, { senderAttempt: undefined, createdByUser: true }],
  ]) {
    p.tasks = [{ ...current, ...fields }]
    if (scenario === 'duplicate task') p.tasks.push({ ...current })
    p.messages = [question({ ...linked, ...override, text: 'private message' })]
    assert.deepEqual(
      teamSignals(p).questions,
      [
        {
          ...received,
          ...(scenario === 'valid' && { task: current.id }),
          ...(override.createdByUser && { createdByUser: true }),
        },
      ],
      scenario,
    )
  }
})

function escalation() {
  const p = fixture()
  const attempt = { id: 'private-run', worker: 'QA-id', turn: 'private-turn', startedAt: 2 }
  p.tasks.push({
    id: 'build',
    title: 'Private assignment',
    worker: attempt.worker,
    status: 'waiting',
    at: 1,
    attempts: [attempt],
  })
  const m = question({
    id: 'private-question',
    task: 'build',
    text: 'Private question',
    at: 3,
    receivedAt: 4,
    senderAttempt: attempt.id,
    attempt: 'private-delivery',
  })
  const i = {
    id: 'private-issue',
    kind: 'question',
    peerQuestion: true,
    task: m.task,
    worker: m.from,
    message: m.id,
    title: 'Private title',
    reason: 'Private details',
    at: 5,
  }
  p.messages.push(m)
  p.issues.push(i)
  return { p, m, i }
}

test('only the escalated peer question adds a boolean to its original received row', () => {
  const { p, m, i } = escalation()
  p.workers[2].run = { key: 'unrelated', turn: 'another-turn' }
  p.messages.push({ ...m, id: 'another-question', attempt: 'unrelated' })
  const row = { from: 'QA', to: 'API', state: 'received', task: 'build' }
  const before = structuredClone(p)
  const summary = teamSignals(p)
  assert.deepEqual(summary.questions, [{ ...row, awaitingUser: true }, row])
  assert.doesNotMatch(JSON.stringify(summary), /private/i)
  assert.deepEqual(p, before)
  i.closed = 'Answered'
  assert.deepEqual(teamSignals(p).questions, [row, row])
})

test('a standalone peer escalation needs no inferred task or sender attempt', () => {
  const { p, i, m } = escalation()
  delete m.task
  delete m.senderAttempt
  delete i.task
  assert.deepEqual(teamSignals(p).questions, [
    { from: 'QA', to: 'API', state: 'received', awaitingUser: true },
  ])
})

test('a question sent on behalf of an agent keeps its author flag without attributing work', () => {
  const { p, m } = escalation()
  m.createdByUser = true
  assert.deepEqual(teamSignals(p).questions, [
    { from: 'QA', to: 'API', createdByUser: true, state: 'received', awaitingUser: true },
  ])
})

test('unverified escalations never invite an answer, including retries with an earlier receipt', () => {
  for (const change of [
    ({ p }) => p.issues.pop(),
    ({ i }) => (i.kind = 'permission'),
    ({ i }) => (i.peerQuestion = false),
    ({ i }) => (i.message = 'another'),
    ({ i }) => (i.worker = 'Lead-id'),
    ({ i }) => (i.task = 'other'),
    ({ i }) => (i.request = 0),
    ({ i }) => (i.op = 'live'),
    ({ i }) => (i.at = 3),
    ({ i }) => (i.id = ''),
    ({ p, i }) => p.issues.push({ ...i, closed: 'past' }),
    ({ p, i }) => p.issues.push({ ...i, id: 'second' }),
    ({ p, m }) => p.messages.push({ ...m, kind: 'message' }),
    ({ p, m }) => p.messages.push({ id: 'reply', kind: 'message', replyTo: m.id }),
    ({ p }) => p.workers.push({ ...p.workers[1], archived: true }),
    ({ p }) => p.tasks.push({ ...p.tasks[0] }),
    ({ p }) => (p.tasks[0].worker = 'Lead-id'),
    ({ p }) => (p.tasks[0].status = 'completed'),
    ({ p }) => p.tasks[0].attempts.push({ id: 'newer', worker: 'QA-id' }),
    ({ p }) => p.messages.push({ id: 'another', kind: 'message', attempts: [...p.tasks[0].attempts] }),
    ({ p }) => (p.tasks[0].attempts[0].startedAt = 9),
    ({ p, m }) => (p.workers[2].run = { key: m.attempt }),
    ({ p, m }) => (p.workers[2].run = { deliveries: [m.id] }),
    ({ p, m }) => (p.workers[2].run = { delivery: m.id }),
    ({ p }) => (p.activityStale = true),
    ({ p }) => (p.workers[2].run = { deliveries: {} }),
    ({ p }) => (p.storageHold = { id: 'hold' }),
    ({ m, i }) => (i.message = m.id = 'bad id'),
    ({ p }) => (p.tasks[0].attempts[0].accountId = 'other'),
    ({ p }) => (p.tasks[0].title = ''),
    ({ p }) => (p.activityStale = true),
    ({ m }) => delete m.attempt,
    ({ m }) => (m.failed = true),
    ({ m }) => (m.state = 'sent'),
    ({ m }) => (m.result = 'existing answer'),
    ({ m }) => (m.deliveryHold = 'ambiguous'),
    ({ m }) => (m.replyTo = 'elsewhere'),
    ({ m }) => (m.resume = 'other'),
    ({ m }) => (m.withdrawnAt = 4),
  ]) {
    const records = escalation()
    change(records)
    assert.ok(
      teamSignals(records.p).questions.every((row) => !Object.hasOwn(row, 'awaitingUser')),
      String(change),
    )
  }
})

test('an exchange hold and prior receipt remain a retry, even with a stale escalation', () => {
  const { p, m } = escalation()
  m.state = 'sent'
  delete m.attempt
  p.peerGuards = [{ from: m.from, to: m.to, hold: { id: 'review' } }]
  assert.deepEqual(teamSignals(p).questions, [
    { from: 'QA', to: 'API', state: 'received', task: 'build', retryPending: true, onHold: true },
  ])
})
