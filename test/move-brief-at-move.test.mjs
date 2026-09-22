import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { moveEvidenceOptions } from '../server/move-evidence.mjs'
import { formatMoveNote } from '../server/move-note.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const rule = 'private-decision-id'
const version = (revision, decision = 1) => ({ revision, decisions: [{ id: rule, revision: decision }] })
const checkout = { branch: 'main', dirty: false, revision: 'a'.repeat(40) }
const note = { remaining: 'Check links' }

function fixture(t, status = 'interrupted') {
  const cwd = temporaryRepository(t)
  const seed = makeProject('Guide', cwd, 'main')
  seed.paused = true
  seed.workers = ['A', 'B', 'C'].map((id) => ({ id, name: id, chat: [] }))
  seed.tasks = [
    {
      id: 'guide',
      worker: 'A',
      title: 'Publish guide',
      status,
      deps: ['dep'],
      attempts: [{ id: 'source', worker: 'A', cwd, status, startedAt: 1, endedAt: 2, before: checkout }],
    },
    { id: 'dep', worker: 'C', title: 'Prepare links', status: 'completed', result: 'Ready', deps: [] },
  ]
  seed.notes = [
    { id: rule, text: 'Original rule', decision: true, at: 1 },
    { id: 'withdrawn', text: 'Retired rule', decision: true, withdrawn: true, at: 1 },
    { id: 'finding', text: 'Private finding', at: 1 },
  ]
  const starts = []
  let db
  t.after(() => db?.close())
  function restart() {
    const initial = !db
    db?.close()
    db = new Store(join(cwd, '.git', 'test.sqlite'))
    if (initial) db.save(seed)
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method, params) {
        if (method === 'thread/start' || method === 'thread/resume')
          return { thread: { id: params.threadId ?? id(), status: { type: 'idle' } } }
        if (method === 'thread/name/set') return {}
        assert.equal(method, 'turn/start')
        starts.push(params)
        return { turn: { id: id() } }
      },
    })
    const c = new Coordinator(db, client, undefined, { observeCheckout: () => checkout })
    client.emit('ready')
    const view = () => c.snapshot().projects[0]
    const move = (fields, worker = 'B') => {
      const {
        tasks: [task],
        workers,
      } = view()
      return {
        key: id(),
        id: task.id,
        worker,
        expectedWorker: task.worker,
        expectedTurnId: null,
        expectedAssignmentVersion: task.assignmentVersion,
        expectedStatus: task.status,
        expectedOwner: workers.find((w) => w.id === worker).missionVersion,
        ...(fields && { moveNote: { attempt: task.attempts.at(-1).id, ...fields } }),
      }
    }
    const act = async (type, data) => {
      const result = await c.action({ type, project: seed.id, key: id(), ...data })
      await flush()
      return result
    }
    const brief = (goals, expectedRevision = 1) =>
      act('brief', { goals, expectedRevision, constraints: '', conventions: '' })
    return {
      db,
      starts,
      restart,
      act,
      move,
      brief,
      task: () => view().tasks[0],
      run: () => act('pause', { paused: false }),
    }
  }
  return restart()
}

test('move records server versions at save, separate from dispatch and never in the prompt', async (t) => {
  let f = fixture(t)
  const request = f.move(note)
  await f.brief('Move guidance')
  await f.act('reassign', request)
  const pending = f.task()
  const recorded = { ...request.moveNote, worker: 'B', atMove: version(2) }
  assert.deepEqual(pending.moveNote, recorded)
  assert.equal(pending.assignmentVersion, assignmentVersion(pending))
  assert.notEqual(
    pending.assignmentVersion,
    assignmentVersion({ ...pending, moveNote: { ...pending.moveNote, atMove: version(1) } }),
  )
  await f.brief('Dispatch guidance', 2)
  await f.act('note', { id: rule, text: 'Current rule', expectedRevision: 1 })
  f = f.restart()
  await f.act('reassign', request)
  assert.equal(f.task().assignmentVersion, pending.assignmentVersion)
  assert.deepEqual(f.task().moveNote, recorded)
  assert.equal(f.starts.length, 0)
  await f.run()
  assert.equal(f.starts.length, 1)
  assert.equal(f.starts[0].input[0].text, pending.title + '\n\n' + formatMoveNote(request.moveNote))
  const wire = JSON.stringify(f.starts[0])
  assert.match(wire, /Dispatch guidance/)
  assert.match(wire, /Current rule/)
  assert.doesNotMatch(
    wire,
    /Move guidance|Original rule|Retired rule|Private finding|private-decision-id|atMove|briefHistory/,
  )
  await f.brief('Later guidance', 3)
  f = f.restart()
  const task = f.task()
  assert.equal(task.moveNote, undefined)
  const attempt = task.attempts.at(-1)
  assert.deepEqual(attempt.moveNote, recorded)
  assert.deepEqual(attempt.brief, version(3, 2))
  await f.act('resume', { id: task.id })
  assert.equal(f.starts.length, 2)
  assert.equal(f.task().attempts.at(-1).moveNote, undefined)
  assert.doesNotMatch(JSON.stringify(f.starts[1]), /Check links|private-decision-id/)
})

test('evidence-only owner edit on a failed task retains matching versions when nothing changes', async (t) => {
  let f = fixture(t, 'failed')
  const evidence = moveEvidenceOptions(f.task())
  assert.equal(evidence.length, 1)
  const edit = { ...f.move({ evidence }), title: f.task().title }
  await f.act('editTask', edit)
  f = f.restart()
  assert.equal(f.task().status, 'failed')
  assert.deepEqual(f.task().moveNote.atMove, version(1))
  await f.act('resume', { id: edit.id })
  await f.run()
  assert.equal(f.starts.length, 1)
  const attempt = f.task().attempts.at(-1)
  assert.deepEqual(attempt.brief, version(1))
  assert.deepEqual(attempt.moveNote.atMove, attempt.brief)
  assert.equal(attempt.moveNote.evidence[0].summary, evidence[0].summary)
})

test('an exclusion survives a same-owner edit but leaves no receipt if the prerequisite stays removed', async (t) => {
  const f = fixture(t)
  const request = f.move({ omitResults: ['dep'] })
  await f.act('reassign', request)
  assert.deepEqual(f.task().moveNote.atMove, version(1))
  const edit = { id: request.id, title: 'Updated goal', worker: 'B' }
  await f.brief('Changed since move')
  await f.act('editTask', edit)
  assert.deepEqual(f.task().moveNote.atMove, version(1))
  await f.act('editTask', { ...edit, deps: [] })
  assert.deepEqual(f.task().moveNote.atMove, version(1))
  assert.deepEqual(f.task().moveNote.omitResults, ['dep'])
  await f.run()
  assert.equal(f.task().moveNote, undefined)
  assert.equal(f.task().attempts.at(-1).moveNote, undefined)
  assert.doesNotMatch(JSON.stringify(f.starts[0]), /prerequisite result omitted|Move guidance/)
})

test('a second move drops the queued note, including its versions, even after replay', async (t) => {
  let f = fixture(t)
  const first = f.move(note)
  await f.act('reassign', first)
  await f.act('reassign', f.move(undefined, 'C'))
  f = f.restart()
  await f.act('reassign', first)
  assert.equal(f.task().worker, 'C')
  assert.equal(f.task().moveNote, undefined)
  await f.run()
  assert.equal(f.starts.length, 1)
  assert.doesNotMatch(JSON.stringify(f.starts[0]), /Check links|atMove/)
})

test('a forged or empty note cannot create a receipt, and a failed move save is retried against current versions', async (t) => {
  let f = fixture(t)
  const request = f.move(note)
  const before = f.task()
  for (const fields of [{ ...note, atMove: version(100) }, { atMove: null }, { remaining: '  ' }]) {
    await assert.rejects(f.act('reassign', f.move(fields)), /continuation note/)
  }
  const save = t.mock.method(f.db, 'save', () => {
    throw new Error('write failed')
  })
  await assert.rejects(f.act('reassign', request), /write failed/)
  save.mock.restore()
  assert.deepEqual(f.task(), before)
  f = f.restart()
  assert.deepEqual(f.task(), before)
  await f.brief('Updated before retry')
  await f.act('reassign', request)
  assert.deepEqual(f.task().moveNote.atMove, version(2))
})

test('a failed dispatch write restores the pending move receipt for explicit resume', async (t) => {
  let f = fixture(t)
  await f.act('reassign', f.move(note))
  await f.brief('Changed before dispatch')
  const persist = f.db.save.bind(f.db)
  t.mock.method(f.db, 'save', (draft, events) => {
    if (draft.tasks[0].attempts.at(-1).moveNote) throw new Error('dispatch failed')
    return persist(draft, events)
  })
  await f.run()
  assert.equal(f.starts.length, 0)
  f = f.restart()
  assert.equal(f.task().status, 'failed')
  assert.equal(f.task().attempts.at(-1).moveNote, undefined)
  assert.deepEqual(f.task().moveNote.atMove, version(1))
  await f.act('resume', { id: f.task().id })
  assert.equal(f.starts.length, 1)
  const attempt = f.task().attempts.at(-1)
  assert.deepEqual(attempt.moveNote.atMove, version(1))
  assert.deepEqual(attempt.brief, version(2))
})

test('a legacy queued note remains usable without inventing a move version', async (t) => {
  let f = fixture(t)
  const request = f.move(note)
  await f.act('reassign', request)
  const [legacy] = f.db.load()
  delete legacy.tasks[0].moveNote.atMove
  f.db.save(legacy)
  f = f.restart()
  await f.brief('Guidance after the legacy move')
  await f.act('reassign', request)
  await f.run()
  assert.equal(f.starts.length, 1)
  const attempt = f.task().attempts.at(-1)
  assert.deepEqual(attempt.moveNote, { ...request.moveNote, worker: 'B' })
  assert.deepEqual(attempt.brief, version(2))
  assert.match(f.starts[0].input[0].text, /Check links/)
})
