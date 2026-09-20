import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { moveEvidenceOptions } from '../server/move-evidence.mjs'
import { checkMoveBrief } from '../server/stop.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const changed = {
  message: 'Shared context changed. Review the latest brief and decisions before moving this assignment.',
}
const first = { id: 'private-decision-a', revision: 2 }
const second = { id: 'private-decision-b', revision: 1 }
const receipt = { revision: 1, decisions: [first, second] }
const note = { attempt: 'source', remaining: 'Check links' }

function fixture(t, recovery = false) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const cwd = temporaryRepository(t)
  const seed = makeProject('Guide', cwd, 'main')
  const checkout = { branch: 'main', dirty: false, revision: 'a'.repeat(40) }
  seed.paused = true
  seed.workers = ['A', 'B'].map((name) => ({ id: name, name, codex: name, chat: [] }))
  const prior = {
    id: 'source',
    worker: 'A',
    turn: 'turn',
    cwd,
    status: 'interrupted',
    startedAt: 1,
    endedAt: 2,
    before: checkout,
  }
  seed.tasks = [
    { id: 'guide', worker: 'A', title: 'Check guide', status: 'interrupted', deps: [], attempts: [prior] },
  ]
  seed.notes = [
    { ...first, decision: true, text: 'Initial rule', at: 2 },
    { id: 'finding', text: 'Private note', at: 1 },
    { id: second.id, decision: true, text: 'Second rule', at: 1 },
  ]
  if (recovery)
    seed.issues = [
      {
        id: 'hold',
        worker: 'A',
        kind: 'interrupted',
        task: 'guide',
        at: 3,
        stop: { kind: 'interrupt', active: true, attempt: 'source', thread: 'A', turn: 'turn' },
      },
    ]
  db.save(seed)
  const starts = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    async rpc(method, params) {
      if (method === 'thread/resume') return { thread: { id: params.threadId, status: { type: 'idle' } } }
      if (method === 'thread/name/set') return {}
      assert.equal(method, 'turn/start')
      starts.push(params)
      return { turn: { id: id() } }
    },
  })
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => checkout })
  client.emit('ready')
  const [p] = c.projects
  const act = async (type, data) => {
    const result = await c.action({ project: p.id, type, key: id(), ...data })
    await flush()
    return result
  }
  const {
    tasks: [task],
    workers,
  } = c.snapshot().projects[0]
  const move = {
    id: task.id,
    worker: 'B',
    expectedOwner: workers[1].missionVersion,
    expectedWorker: task.worker,
    expectedAssignmentVersion: task.assignmentVersion,
    expectedTurnId: null,
    expectedStatus: task.status,
    expectedMoveBrief: structuredClone(receipt),
  }
  const brief = () =>
    act('brief', { expectedRevision: 1, goals: 'Dispatch rule', constraints: '', conventions: '' })
  return { db, p, client, act, move, starts, brief }
}

test('a preview is an exact ordered receipt, bound to a new destination and the reviewed assignment', async (t) => {
  const { db, p, act, move, starts } = fixture(t)
  const before = db.load()
  for (const expectedMoveBrief of [
    undefined,
    null,
    true,
    [],
    {},
    1,
    { ...receipt, revision: '1' },
    { ...receipt, text: 'client text' },
    { revision: 1, decisions: {} },
    { revision: 1, decisions: [second, first] },
    { revision: 1, decisions: [first, first] },
    { revision: 1, decisions: [first] },
    { revision: 1, decisions: [first, second, first] },
    { revision: 1, decisions: [first, null] },
    { revision: 1, decisions: [first, { ...second, text: 'unreviewed' }] },
    { revision: 1, decisions: [first, { ...second, revision: 0 }] },
  ])
    await assert.rejects(act('reassign', { ...move, expectedMoveBrief }), changed)
  assert.throws(() => checkMoveBrief({ ...p, briefRevision: 0 }, { ...receipt, revision: 0 }), changed)
  for (const type of ['editTask', 'reassign']) {
    const request = { ...move, ...(type === 'editTask' && { title: 'New title' }) }
    for (const patch of [{ expectedOwner: undefined }, { worker: 'A' }, { expectedOwner: 'stale' }])
      await assert.rejects(act(type, { ...request, ...patch }), /destination/i)
    for (const expectedAssignmentVersion of [undefined, 'stale'])
      await assert.rejects(act(type, { ...request, expectedAssignmentVersion }), /assignment changed/)
  }
  await assert.rejects(
    act('reassign', { ...move, moveNote: { ...note, previewMatched: true } }),
    /Unexpected continuation note/,
  )
  assert.deepEqual(db.load(), before)
  assert.equal(starts.length, 0)
})

for (const type of ['editTask', 'reassign']) {
  test(
    type + ' rejects stale brief, decision revision, withdrawal and new decision even without a note',
    async (t) => {
      const { db, act, move, starts, brief } = fixture(t)
      const request = { ...move, ...(type === 'editTask' && { title: 'New title' }) }
      const stale = async (expectedMoveBrief) => {
        const before = db.load()
        await assert.rejects(act(type, { ...request, expectedMoveBrief }), changed)
        assert.deepEqual(db.load(), before)
        assert.equal(starts.length, 0)
      }
      await brief()
      await stale(receipt)
      await act('note', { id: first.id, expectedRevision: 2, text: 'New rule' })
      await stale({ revision: 2, decisions: [first, second] })
      await act('deleteNote', { id: first.id, expectedRevision: 3 })
      await stale({ revision: 2, decisions: [{ ...first, revision: 3 }, second] })
      const key = await act('note', { decision: true, text: 'New decision' })
      await stale({ revision: 2, decisions: [second] })
      await act(type, {
        ...request,
        expectedMoveBrief: { decisions: [{ revision: 1, id: key }, second], revision: 2 },
      })
      const [saved] = db.load()
      assert.equal(saved.tasks[0].worker, 'B')
      assert.equal(saved.tasks[0].moveNote, undefined)
    },
  )
}

test('a guarded continuation records the match once and dispatches with later guidance', async (t) => {
  const { db, act, move, starts, brief } = fixture(t)
  await act('reassign', { ...move, moveNote: note })
  const recorded = { ...note, worker: 'B', atMove: receipt, previewMatched: true }
  assert.deepEqual(db.load()[0].tasks[0].moveNote, recorded)
  await brief()
  await act('note', { id: first.id, expectedRevision: 2, text: 'Current rule' })
  await act('pause', { paused: false })
  assert.equal(starts.length, 1)
  const wire = JSON.stringify(starts[0])
  assert.match(wire, /Check links/)
  assert.match(wire, /Current rule/)
  assert.match(wire, /Dispatch rule/)
  assert.doesNotMatch(
    wire,
    /previewMatched|expectedMoveBrief|private-decision|atMove|Initial rule|Private note/,
  )
  const saved = db.load()[0].tasks[0]
  assert.equal(saved.moveNote, undefined)
  assert.deepEqual(saved.attempts.at(-1).moveNote, recorded)
  assert.deepEqual(saved.attempts.at(-1).brief, {
    revision: 2,
    decisions: [{ ...first, revision: 3 }, second],
  })
})

test('a guarded evidence-only edit stamps the note, a legacy move does not', async (t) => {
  const { p, act, move } = fixture(t)
  const evidence = moveEvidenceOptions(p.tasks[0])
  assert.equal(evidence.length, 1)
  await act('editTask', { ...move, title: 'Updated', moveNote: { attempt: 'source', evidence } })
  const { review, ...summary } = evidence[0]
  assert.deepEqual(p.tasks[0].moveNote, {
    worker: 'B',
    attempt: 'source',
    evidence: [summary],
    atMove: receipt,
    previewMatched: true,
  })
  const legacy = fixture(t)
  delete legacy.move.expectedMoveBrief
  await legacy.act('reassign', { ...legacy.move, moveNote: note })
  assert.deepEqual(legacy.p.tasks[0].moveNote, { worker: 'B', ...note, atMove: receipt })
})

test('a change during stop recovery refuses the move before clearing the original hold', async (t) => {
  const { p, client, act, move, starts, brief } = fixture(t, true)
  const lookup = Promise.withResolvers()
  client.rpc = async (method) => {
    if (method === 'thread/read') return { thread: { id: 'A', cwd: p.cwd, status: { type: 'idle' } } }
    assert.equal(method, 'thread/turns/list')
    return lookup.promise
  }
  const rpc = t.mock.method(client, 'rpc')
  const pending = assert.rejects(act('reassign', { ...move, moveNote: note }), changed)
  await flush()
  assert.equal(rpc.mock.calls.at(-1)?.arguments[0], 'thread/turns/list')
  await brief()
  lookup.resolve({ data: [{ id: 'turn', status: 'interrupted' }] })
  await pending
  assert.equal(p.issues[0].stop.active, true)
  assert.ok(!p.issues[0].closed)
  assert.equal(p.tasks[0].worker, 'A')
  assert.equal(p.tasks[0].moveNote, undefined)
  assert.equal(starts.length, 0)
})
