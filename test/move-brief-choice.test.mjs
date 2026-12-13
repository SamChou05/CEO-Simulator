import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { formatMoveNote, pendingMoveNote, reviewedMoveNote } from '../server/move-note.mjs'
import { actionDigest, actionReceipt, checkActionReplay, requestDigest } from '../server/request-digest.mjs'
import { assignmentInput } from '../server/revision-input.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const choice = { attempt: 'source', holdForBrief: true }
const receipt = { revision: 2, decisions: [{ id: 'rule', revision: 3 }] }

function fixture(t, status = 'interrupted') {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Guide', '/fixture', 'main')
  seed.paused = true
  seed.briefRevision = 2
  seed.notes = [{ id: 'rule', revision: 3, decision: true, text: 'Current rule', at: 1 }]
  seed.workers = ['A', 'B'].map((id) => ({ id, name: id, chat: [] }))
  seed.tasks = [
    {
      id: 'docs',
      title: 'Update docs',
      worker: 'A',
      status,
      deps: [],
      attempts: [{ id: 'source', worker: 'A', status, turn: 'native' }],
    },
  ]
  db.save(seed)
  const c = new Coordinator(db, Object.assign(new EventEmitter(), { online: false, signedIn: false }))
  const [p] = c.projects
  const {
    workers,
    tasks: [task],
  } = c.snapshot().projects[0]
  const request = {
    type: 'reassign',
    project: p.id,
    key: id(),
    id: task.id,
    worker: 'B',
    expectedWorker: task.worker,
    expectedStatus: status,
    expectedTurnId: null,
    expectedAssignmentVersion: task.assignmentVersion,
    expectedOwner: workers[1].missionVersion,
    expectedMoveBrief: structuredClone(receipt),
    moveNote: choice,
  }
  return { db, c, p, task: p.tasks[0], request }
}

test('only a reviewed failed or interrupted Reassign can opt in, with no client confirmation', async (t) => {
  const { db, c, p, task, request } = fixture(t)
  const before = db.load()
  const reject = (patch) => assert.rejects(c.action({ ...request, ...patch }))
  for (const holdForBrief of [false, null, undefined, 1, 'true', {}, []])
    await reject({ moveNote: { ...choice, remaining: 'Valid text', holdForBrief } })
  for (const fields of [
    { confirmedBrief: receipt },
    { atMove: receipt },
    { previewMatched: true },
    { attempt: 'native' },
  ])
    await reject({ moveNote: { ...choice, ...fields } })
  await reject({ type: 'editTask', title: task.title })
  const missing = { ...request }
  delete missing.expectedMoveBrief
  await assert.rejects(c.action(missing), /Review the shared brief/)
  for (const expectedMoveBrief of [
    null,
    { ...receipt, revision: 1 },
    { ...receipt, decisions: [] },
    { ...receipt, text: 'forged' },
  ])
    await reject({ expectedMoveBrief })
  for (const status of ['queued', 'working', 'waiting', 'completed', 'cancelled'])
    assert.throws(() => reviewedMoveNote(p, { ...task, status }, { ...request, expectedStatus: status }))
  assert.deepEqual(db.load(), before)
  assert.equal(await c.action(request), task.id)
  request.expectedMoveBrief.decisions[0].revision++
  const stored = { ...choice, worker: 'B', atMove: receipt, previewMatched: true }
  assert.deepEqual(task.moveNote, stored)
  assert.deepEqual(db.load()[0].tasks[0].moveNote, stored)
  assert.deepEqual(assignmentInput(task), { text: task.title, chat: task.title })
})

test('guard survives the last omission becoming inactive and adds no prompt or chat content', () => {
  const confirmedBrief = { revision: 4, decisions: [] }
  const guard = { ...choice, worker: 'B', atMove: receipt, previewMatched: true, confirmedBrief }
  const task = { worker: 'B', title: 'Check docs', continuation: 'Resume', deps: [] }
  const pending = { ...task, moveNote: { ...guard, omitResults: ['removed'] } }
  assert.deepEqual(pendingMoveNote(pending), guard)
  assert.deepEqual(pending.moveNote.omitResults, ['removed'])
  assert.equal(formatMoveNote(guard), '')
  assert.deepEqual(assignmentInput(pending), assignmentInput(task))
  for (const other of [{ skipDeferred: true }, { remaining: 'Read docs' }, { omitResults: ['source'] }])
    assert.equal(formatMoveNote({ ...guard, ...other }), formatMoveNote(other))
})

test('paired choices bind both options without changing older replay keys', async (t) => {
  const { c, request, task } = fixture(t, 'failed')
  const paired = { ...request, moveNote: { ...choice, skipDeferred: true } }
  assert.equal(await c.action(paired), task.id)
  assert.equal(await c.action(structuredClone(paired)), task.id)
  assert.equal(task.moveNote.holdForBrief, true)
  assert.equal(task.moveNote.skipDeferred, true)
  const skip = { ...request, moveNote: { attempt: 'source', skipDeferred: true } }
  for (const changed of [request, skip]) await assert.rejects(c.action(changed), /different action/)
  assert.equal(actionDigest(skip), requestDigest(['reviewed-move-skip-deferred', skip]))
  const confirm = {
    type: 'confirmMoveBrief',
    project: request.project,
    key: id(),
    task: task.id,
    worker: 'B',
    expectedAssignmentVersion: 'version',
    expectedOwner: request.expectedOwner,
    brief: receipt,
  }
  for (const [action, legacy] of [
    [request, ['reviewed-move-brief', request]],
    [paired, ['reviewed-move-skip-deferred', paired]],
    [confirm, confirm],
  ]) {
    assert.throws(() => checkActionReplay(action, { result: task.id }), /cannot confirm/)
    assert.throws(
      () => checkActionReplay(action, { actionRequest: requestDigest(legacy) }),
      /different action/,
    )
    checkActionReplay(action, actionReceipt(action, task.id))
  }
  const saved = actionReceipt(confirm, task.id)
  for (const patch of [
    { worker: 'A' },
    { expectedAssignmentVersion: 'new' },
    { brief: { ...receipt, revision: 3 } },
  ])
    assert.throws(() => checkActionReplay({ ...confirm, ...patch }, saved), /different action/)
})
