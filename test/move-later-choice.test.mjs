import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { reviewHandoff } from '../server/handoff-evidence.mjs'
import { formatMoveNote, pendingMoveNote, reviewedMoveNote, withMoveNote } from '../server/move-note.mjs'
import { actionDigest, checkActionReplay, requestDigest } from '../server/request-digest.mjs'
import { assignmentInput } from '../server/revision-input.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const choice = { attempt: 'latest', skipDeferred: true }
const subset = { attempt: 'latest', onlyDeferred: ['first', 'third'] }
const brief = { revision: 1, decisions: [] }

function fixture(t, status = 'failed') {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Review', '/fixture', 'main')
  seed.paused = true
  seed.workers = ['A', 'B', 'C'].map((name) => ({ id: name, name, chat: [] }))
  seed.tasks = [
    {
      id: 'docs',
      worker: 'A',
      title: 'Update examples',
      status,
      deps: ['api'],
      attempts: ['previous', 'latest'].map((id) => ({ id, worker: 'A', status, turn: 'native' })),
    },
    { id: 'api', worker: 'C', title: 'Update schema', status: 'completed', deps: [], result: 'API v2' },
  ]
  db.save(seed)
  function restart() {
    const c = new Coordinator(db, Object.assign(new EventEmitter(), { online: false, signedIn: false }))
    const [p] = c.projects
    const [task] = p.tasks
    const [snapshot] = c.snapshot().projects
    const request = {
      type: 'reassign',
      project: p.id,
      key: id(),
      id: task.id,
      worker: 'B',
      expectedWorker: task.worker,
      expectedStatus: task.status,
      expectedTurnId: null,
      expectedAssignmentVersion: snapshot.tasks[0].assignmentVersion,
      expectedOwner: snapshot.workers[1].missionVersion,
      expectedMoveBrief: brief,
      moveNote: choice,
    }
    const act = (fields) => c.action({ project: p.id, key: id(), id: task.id, ...fields })
    return { p, task, request, act, restart }
  }
  return restart()
}

test('the delivery choice never changes the prompt, chat or any other note format', () => {
  const text = 'Continue\n  '
  const task = { worker: 'B', title: text, continuation: 'Check examples' }
  for (const delivery of [choice, subset]) {
    assert.equal(formatMoveNote(delivery), '')
    assert.equal(withMoveNote(text, delivery), text)
    assert.deepEqual(
      assignmentInput({ ...task, moveNote: { ...delivery, worker: 'B' } }),
      assignmentInput(task),
    )
    for (const note of [
      { remaining: 'Check the examples' },
      { omitResults: ['api'] },
      { caution: 'Check assumptions', evidence: [{ summary: 'Observed' }], omitResults: ['api'] },
    ]) {
      assert.equal(withMoveNote(text, { ...delivery, ...note }), text + '\n\n' + formatMoveNote(note))
    }
  }
})

const queued = (id, fields) => ({
  id,
  from: 'C',
  to: 'B',
  at: 1,
  state: 'sent',
  defer: true,
  kind: 'message',
  text: 'Private queue body',
  ...fields,
})

test('an exact ordered subset is required at save, never a best-effort or empty selection', async (t) => {
  const { p, task, act, request } = fixture(t)
  const ids = Array.from({ length: 8 }, (_, i) => 'row' + i)
  p.messages = ids.map((key) => queued(key)).reverse()
  const moveNote = { attempt: 'latest', onlyDeferred: ids }
  const move = { ...request, moveNote }
  const before = structuredClone(task)
  for (const onlyDeferred of [
    undefined,
    null,
    false,
    'row0',
    [],
    {},
    [7],
    [''],
    [null],
    [{ id: 'row0', text: 'forged' }],
    ['row0', 'row0'],
    ['row0', 'missing'],
    ['row2', 'row1'],
    [...ids, 'extra'],
  ])
    await assert.rejects(
      act({ ...move, moveNote: { ...moveNote, remaining: 'Keep', onlyDeferred } }),
      /queued messages/,
    )
  for (const patch of [
    { type: 'editTask', title: task.title },
    { type: 'resume' },
    { onlyDeferred: ids },
    { moveNote: { ...moveNote, skipDeferred: true } },
    { moveNote: { ...moveNote, skipDeferred: false } },
    { moveNote: { ...moveNote, attempt: 'native' } },
    { expectedOwner: 'stale' },
    { expectedAssignmentVersion: 'stale' },
  ])
    await assert.rejects(act({ ...move, ...patch }))
  assert.deepEqual(task, before)
  assert.equal(await act(move), task.id)
  assert.deepEqual(task.moveNote.onlyDeferred, ids)
  assert.notEqual(task.moveNote.onlyDeferred, ids)
  assert.deepEqual(assignmentInput(task), { text: task.title, chat: task.title })
})

test('only current preview rows qualify, excluding stale, ambiguous or reserved messages', (t) => {
  const { p, task, request } = fixture(t)
  const move = { ...request, moveNote: subset }
  const review = () => reviewedMoveNote(p, task, move)
  const first = queued('first')
  const third = queued('third', { kind: 'handoff' })
  for (const change of [
    { dismissed: true },
    { withdrawnAt: 2 },
    { state: 'received' },
    { attempt: 'bound' },
    { failed: true },
    { to: 'A' },
    { defer: false },
    { from: 'missing' },
  ]) {
    p.messages = [{ ...third, ...change }, first]
    assert.throws(review, /queued messages/)
  }
  p.messages = [third, first, queued('first', { to: 'A', state: 'acted' })]
  assert.throws(review, /queued messages/)
  p.messages = [third, first]
  assert.deepEqual(review().onlyDeferred, subset.onlyDeferred)
  for (const changes of [
    { handoff: {} },
    { evidence: { kind: 'handoff' } },
    { attempts: [{ ...task.attempts[1], planning: true }] },
  ]) {
    const changed = { ...task, ...changes }
    assert.throws(() => reviewedMoveNote({ ...p, tasks: [changed] }, changed, move), /ordinary/)
  }
  const { evidence } = reviewHandoff(p, third)
  p.tasks.push({ id: 'other', worker: 'B', status: 'queued', evidence })
  assert.throws(review, /queued messages/)
})

test('a paused selection stays local across restart and retries even if the queue changes', async (t) => {
  let f = fixture(t, 'interrupted')
  const send = (key) =>
    f.act({ type: 'message', key, to: 'B', kind: 'message', defer: true, text: 'Private queue body' })
  for (const key of ['first', 'second', 'third']) await send(key)
  const move = { ...f.request, moveNote: { ...subset, omitResults: ['api'] } }
  await send('late')
  await f.act(move)
  assert.ok(f.p.messages.every((m) => !m.attempt && m.state === 'sent'))
  await f.act({ type: 'dismissDeferred', id: 'first' })
  await f.act({ type: 'editTask', title: f.task.title, worker: 'B', deps: [] })
  f = f.restart()
  assert.equal(await f.act(move), 'docs')
  const effective = { ...subset, worker: 'B', atMove: brief, previewMatched: true }
  assert.deepEqual(f.task.moveNote, { ...effective, omitResults: ['api'] })
  assert.deepEqual(pendingMoveNote(f.task), effective)
  assert.deepEqual(assignmentInput(f.task), { text: f.task.title, chat: f.task.title })
  for (const moveNote of [
    choice,
    { ...subset, onlyDeferred: ['third'] },
    { ...move.moveNote, onlyDeferred: ['second', 'third'] },
  ]) {
    await assert.rejects(f.act({ ...move, moveNote }), /different action/)
  }
})

test('a subset has its own replay domain even when combined with guidance, code or omission choices', async (t) => {
  const { request, act, p, task } = fixture(t)
  const plain = { ...request, moveNote: subset }
  delete plain.expectedMoveBrief
  const paired = {
    ...request,
    moveNote: { attempt: 'latest', onlyDeferred: ['first'], holdForBrief: true, omitResults: ['api'] },
  }
  p.messages = [queued('second'), queued('first')]
  await act(paired)
  assert.deepEqual(task.moveNote, { ...paired.moveNote, worker: 'B', atMove: brief, previewMatched: true })
  assert.equal(await act(structuredClone(paired)), task.id)
  for (const [tag, action] of [
    ['reassign-with-note', plain],
    ['reviewed-move-commit', { ...plain, moveCommit: { attempt: 'latest' } }],
    ['reviewed-move-brief', { ...request, moveNote: subset }],
    ['move-brief-guard-v1', paired],
  ]) {
    assert.throws(() => checkActionReplay(action, { result: 'docs' }), /cannot confirm/)
    assert.throws(
      () => checkActionReplay(action, { actionRequest: requestDigest([tag, action]) }),
      /different action/,
    )
  }
  const guard = { ...request, moveNote: { attempt: 'latest', holdForBrief: true } }
  assert.equal(actionDigest(guard), requestDigest(['move-brief-guard-v1', guard]))
})

test('only a literal true on a reviewed Reassign of the exact Relay attempt can defer delivery', async (t) => {
  const { p, task, request, act } = fixture(t)
  const before = structuredClone(task)
  const reject = (fields) => assert.rejects(act({ ...request, ...fields }))
  for (const skipDeferred of [false, null, undefined, 1, 'true', [], {}])
    await reject({ moveNote: { ...choice, remaining: 'Valid text', skipDeferred } })
  for (const fields of [
    { attempt: 'previous' },
    { attempt: 'native' },
    { worker: 'B' },
    { skippedDeferred: 7 },
    { deferred: [] },
  ])
    await reject({ moveNote: { ...choice, ...fields } })
  for (const fields of [
    { type: 'editTask', title: task.title },
    { type: 'resume' },
    { skipDeferred: true },
    { skippedDeferred: 0 },
    { expectedWorker: 'C' },
    { expectedStatus: 'interrupted' },
    { expectedTurnId: 'native' },
    { expectedOwner: 'stale' },
    { expectedAssignmentVersion: 'stale' },
    { expectedMoveBrief: { ...brief, revision: 2 } },
  ])
    await reject(fields)
  for (const key of [
    'expectedOwner',
    'expectedWorker',
    'expectedTurnId',
    'expectedStatus',
    'expectedAssignmentVersion',
  ])
    await reject({ [key]: undefined })
  for (const changes of [
    { planOnly: true },
    { handoff: { to: 'A' } },
    { evidence: { kind: 'handoff' } },
    { attempts: [{ ...task.attempts[1], planning: true }] },
    { attempts: [task.attempts[1], task.attempts[1]] },
  ])
    assert.throws(() => reviewedMoveNote(p, { ...task, ...changes }, request))
  assert.deepEqual(task, before)
  assert.equal(await act(request), task.id)
  assert.deepEqual(task.moveNote, { ...choice, worker: 'B', atMove: brief, previewMatched: true })
})

test('legacy receipts cannot attest to the choice, including combined brief or commit requests', (t) => {
  const { request } = fixture(t)
  const plain = { ...request }
  delete plain.expectedMoveBrief
  for (const [tag, action] of [
    ['reassign-with-note', plain],
    ['reviewed-move-commit', { ...plain, moveCommit: { attempt: 'latest' } }],
    ['reviewed-move-brief', request],
  ]) {
    const legacy = requestDigest([tag, action])
    assert.throws(() => checkActionReplay(action, { actionRequest: legacy }), /different action/)
    assert.throws(() => checkActionReplay(action, { result: 'docs' }), /cannot confirm/)
    const unchanged = { ...action, moveNote: { attempt: 'latest', remaining: 'Review later' } }
    assert.equal(actionDigest(unchanged), requestDigest([tag, unchanged]))
  }
})

for (const type of ['cancel', 'reassign', 'editTask']) {
  test('a queued choice survives removing the last omission and retires on ' + type, async (t) => {
    let f = fixture(t, 'interrupted')
    const request = { ...f.request, moveNote: { ...choice, omitResults: ['api'] } }
    await f.act(request)
    f = f.restart()
    assert.deepEqual(f.task.moveNote.omitResults, ['api'])
    await f.act({ type: 'editTask', title: f.task.title, worker: 'B', deps: [] })
    f = f.restart()
    assert.equal(await f.act(request), 'docs')
    const effective = { ...choice, worker: 'B', atMove: brief, previewMatched: true }
    assert.deepEqual(f.task.moveNote, { ...effective, omitResults: ['api'] })
    assert.deepEqual(pendingMoveNote(f.task), effective)
    await assert.rejects(
      f.act({ ...request, moveNote: { attempt: 'latest', omitResults: ['api'] } }),
      /different action/,
    )
    await f.act(type === 'cancel' ? { type } : { type, worker: 'C', title: f.task.title })
    f = f.restart()
    assert.equal(await f.act(request), 'docs')
    assert.equal(f.task.moveNote, undefined)
    assert.equal(f.task.attempts.length, 2)
    assert.equal(f.p.paused, true)
  })
}

test('a replay must confirm both future exclusions and the exact message selection', async (t) => {
  const { p, request, act, restart } = fixture(t, 'interrupted')
  const source = p.tasks[1]
  delete source.result
  source.status = 'queued'
  p.messages = [queued('third'), queued('second'), queued('first')]
  const omitPendingResults = ['api']
  const moveNote = { ...subset, holdForBrief: true, omitPendingResults }
  const move = { ...request, moveNote }
  await assert.rejects(act({ ...request, omitPendingResults }), /prerequisite results/)
  assert.throws(() => checkActionReplay(move, { result: 'docs' }), /cannot confirm/)
  for (const tag of ['move-only-deferred-v1', 'move-brief-guard-v1', 'reassign-with-note']) {
    assert.throws(
      () => checkActionReplay(move, { actionRequest: requestDigest([tag, move]) }),
      /different action/,
    )
  }
  await act(move)
  const next = restart()
  assert.equal(await next.act(structuredClone(move)), 'docs')
  assert.deepEqual(next.task.moveNote, {
    ...subset,
    holdForBrief: true,
    omitResults: ['api'],
    worker: 'B',
    atMove: brief,
    previewMatched: true,
  })
  for (const edited of [
    subset,
    { ...moveNote, onlyDeferred: ['third'] },
    { ...moveNote, omitPendingResults: ['other'] },
  ])
    await assert.rejects(next.act({ ...move, moveNote: edited }), /different action/)
})
