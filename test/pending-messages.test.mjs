import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { deferredFor } from '../server/deferred-messages.mjs'
import { reviewHandoff } from '../server/handoff-evidence.mjs'
import { reviewedMoveNote } from '../server/move-note.mjs'

const {
  outputFiles: [bundle],
} = await build({
  entryPoints: [fileURLToPath(new URL('../src/pendingMessages.ts', import.meta.url))],
  write: false,
  format: 'esm',
  bundle: true,
  minify: true,
})
const { reviewedMessages, pendingFilters } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.contents).toString('base64')
)

function fixture() {
  const source = { id: 'relay', worker: 'a', turn: 'native', status: 'failed', startedAt: 1, endedAt: 2 }
  const task = { id: 'move', worker: 'a', status: 'failed', attempts: [source] }
  const [first, second] = ['one', 'two'].map((id, i) => ({
    id,
    at: 3 + i,
    from: 'a',
    to: 'b',
    text: id,
    kind: i ? 'message' : 'handoff',
    defer: true,
    state: 'sent',
  }))
  const p = {
    id: 'project',
    cwd: '/fixture',
    workers: [
      { id: 'a', name: 'Owner' },
      { id: 'b', name: 'Owner', accountId: 'studio' },
    ],
    tasks: [task],
    messages: [second, first],
    notes: [],
  }
  task.moveNote = reviewedMoveNote(p, task, {
    type: 'reassign',
    worker: 'b',
    expectedOwner: 'profile',
    expectedAssignmentVersion: 'assignment',
    expectedWorker: 'a',
    expectedStatus: 'failed',
    expectedTurnId: null,
    moveNote: { attempt: source.id, onlyDeferred: [first.id, second.id] },
  })
  Object.assign(task, { worker: 'b', status: 'waiting' })
  return { p, task, source, first, second }
}

test('selection order and reverse links reflect filters, never reserve or include later arrivals', () => {
  const { p, task, first, second, source } = fixture()
  const later = { ...second, id: 'later', at: 5 }
  p.messages.unshift(later)
  const skip = {
    ...task,
    id: 'skip',
    attempts: [{ ...source, id: 'other' }],
    moveNote: { worker: 'b', attempt: 'other', skipDeferred: true },
  }
  p.tasks.push(skip)
  const before = structuredClone(p)
  assert.deepEqual(
    reviewedMessages(p, task),
    [first, second].map((message) => ({ id: message.id, status: 'eligible', message })),
  )
  assert.equal(reviewedMessages(p, skip), undefined)
  for (const m of p.messages)
    assert.deepEqual(pendingFilters(p, m), [
      { task, included: m !== later },
      { task: skip, included: false },
    ])
  assert.deepEqual(deferredFor(p, 'b', skip), [first, second, later])
  assert.deepEqual(p, before)
  delete task.moveNote
  delete skip.moveNote
  assert.deepEqual(pendingFilters(p, first), [])
})

test('a failed pre-send bind retains the pending choice, a consumed attempt never does', () => {
  const { p, task, first } = fixture()
  task.status = 'interrupted'
  // Bind failure can precede account stamping and does not consume the move.
  const bind = { id: 'bind', worker: 'b', startedAt: 7, status: 'interrupted' }
  task.attempts.push(bind)
  assert.deepEqual(pendingFilters(p, first), [{ task, included: true }])
  assert.equal(reviewedMessages(p, task)[0].status, 'eligible')
  bind.moveNote = task.moveNote
  assert.equal(reviewedMessages(p, task), undefined)
  delete task.moveNote
  assert.deepEqual(pendingFilters(p, first), [])
})

test('a different assignment can receive the selection on the exact recipient account', () => {
  const { p, task, first } = fixture()
  const attempt = {
    id: 'other',
    worker: 'b',
    accountId: 'studio',
    startedAt: 5,
    status: 'working',
    deferred: [first.id],
  }
  p.tasks.push({ id: 'other-task', attempts: [attempt], worker: 'b' })
  first.attempt = attempt.id
  const status = () => reviewedMessages(p, task)[0]
  assert.equal(status().status, 'held')
  assert.equal(pendingFilters(p, first), undefined)
  attempt.turn = 'native' // same native ID, distinct profile
  Object.assign(first, { state: 'received', receivedAt: 6 })
  assert.deepEqual(status(), { id: first.id, status: 'received', message: first })
  Object.assign(first, { state: 'acted', actedAt: 7 })
  assert.equal(status().status, 'acted')
  assert.equal(pendingFilters(p, first), undefined)
  attempt.accountId = 'default'
  assert.deepEqual(status(), { id: first.id, status: 'unknown' })
  attempt.accountId = 'studio'
  attempt.deferred = []
  assert.deepEqual(status(), { id: first.id, status: 'unknown' })
})

test('a verified handoff claim is held, competing reservations suppress the link', () => {
  const { p, task, first } = fixture()
  const { evidence } = reviewHandoff(p, first)
  const claim = { id: 'bound', worker: 'b', status: 'queued', evidence }
  p.tasks.push(claim)
  first.reservedFor = claim.id
  assert.equal(reviewedMessages(p, task)[0].status, 'held')
  assert.equal(pendingFilters(p, first), undefined)
  p.tasks.push({ ...claim, id: 'conflict' })
  assert.deepEqual(reviewedMessages(p, task)[0], { id: first.id, status: 'unknown' })
  assert.equal(pendingFilters(p, first), undefined)
})

test('closed messages remain inspectable but have no active filters', () => {
  const { p, task, first, second } = fixture()
  first.dismissed = true
  second.withdrawnAt = 7
  assert.deepEqual(
    reviewedMessages(p, task).map((r) => r.status),
    ['dismissed', 'withdrawn'],
  )
  for (const m of p.messages) assert.equal(pendingFilters(p, m), undefined)
})

test('never open an unverifiable selection or replace it with the next message', () => {
  for (const change of [
    ({ p }) => p.messages.pop(),
    ({ p, first }) => p.messages.push({ ...first, to: 'a', state: 'received' }),
    ({ first }) => Object.assign(first, { to: 'a' }),
    ({ first }) => Object.assign(first, { defer: false }),
    ({ first }) => Object.assign(first, { attempt: 'missing' }),
    ({ first }) => Object.assign(first, { deliveryHold: 'ambiguous' }),
    ({ first }) => Object.assign(first, { reservedFor: 'missing' }),
    ({ first }) => Object.assign(first, { kind: 'question' }),
    ({ first }) => Object.assign(first, { from: 'missing' }),
  ]) {
    const f = fixture()
    change(f)
    const { p, task, first } = f
    assert.deepEqual(reviewedMessages(p, task)[0], { id: first.id, status: 'unknown' })
    assert.equal(pendingFilters(p, first), undefined)
  }
})

test('stale rows, mismatched ownership, reused Relay IDs and consumed moves fail closed', () => {
  const { p, task, first } = fixture()
  assert.equal(reviewedMessages(p, structuredClone(task)), undefined)
  assert.equal(pendingFilters(p, structuredClone(first)), undefined)
  for (const change of [
    ({ p }) => Object.assign(p, { activityStale: true }),
    ({ p }) => Object.assign(p, { storageHold: {} }),
    ({ p }) => {
      p.workers[1].threadAccountMismatch = true
    },
    ({ p }) => p.workers.push({ ...p.workers[1] }),
    ({ p, task }) => p.tasks.push({ ...task, attempts: [] }),
    ({ first, source }) => {
      first.attempts = [{ ...source }]
    },
    ({ source }) => Object.assign(source, { accountId: 'studio' }),
    ({ task }) => Object.assign(task.moveNote, { worker: 'a' }),
    ({ task }) => Object.assign(task.moveNote, { onlyDeferred: ['one', 'one'] }),
    ({ task }) => Object.assign(task.moveNote, { skipDeferred: true }),
    ({ task }) => task.attempts.push({ id: 'next', worker: 'b', status: 'failed', turn: 'dispatched' }),
  ]) {
    const f = fixture()
    change(f)
    assert.equal(reviewedMessages(f.p, f.task), undefined)
    assert.equal(pendingFilters(f.p, f.first), undefined)
  }
})
