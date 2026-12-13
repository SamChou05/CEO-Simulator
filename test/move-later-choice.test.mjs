import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { formatMoveNote, pendingMoveNote, reviewedMoveNote, withMoveNote } from '../server/move-note.mjs'
import { actionDigest, checkActionReplay, requestDigest } from '../server/request-digest.mjs'
import { assignmentInput } from '../server/revision-input.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const choice = { attempt: 'latest', skipDeferred: true }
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
  assert.equal(formatMoveNote(choice), '')
  assert.equal(withMoveNote(text, choice), text)
  const task = { worker: 'B', title: text, continuation: 'Check examples' }
  assert.deepEqual(assignmentInput({ ...task, moveNote: { ...choice, worker: 'B' } }), assignmentInput(task))
  for (const note of [
    { remaining: 'Check the examples' },
    { omitResults: ['api'] },
    { caution: 'Check assumptions', evidence: [{ summary: 'Observed' }], omitResults: ['api'] },
  ]) {
    assert.equal(withMoveNote(text, { ...choice, ...note }), text + '\n\n' + formatMoveNote(note))
  }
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
