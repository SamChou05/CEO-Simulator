import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'resume-task-'))
  const file = join(dir, 'trial.sqlite')
  let db = new Store(file),
    c
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const p = makeProject('Docs', dir, 'main')
  p.workers = ['A', 'B'].map((name) => ({ id: name, name, codex: name, chat: [], queuePaused: true }))
  db.save(p)
  const starts = []
  function restart() {
    db.close()
    db = new Store(file)
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method, params) {
        if (method === 'thread/name/set') return {}
        assert.equal(method, 'turn/start')
        starts.push([params.threadId, params.input[0].text])
        return { turn: { id: id() } }
      },
    })
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async () => {}
    client.emit('ready')
  }
  restart()
  const view = () => c.snapshot().projects[0]
  const task = (key) => view().tasks.find((row) => row.id === key)
  const agent = (key = 'A') => view().workers.find((w) => w.id === key)
  async function act(type, fields) {
    const result = await c.action({ type, key: id(), project: p.id, ...fields })
    await flush()
    return result
  }
  const add = (title, deps = []) => act('task', { title, worker: 'A', deps })
  const review = (key) => {
    const { worker, resumeQueueVersion: expectedVersion } = task(key)
    assert.match(expectedVersion, /^[a-f0-9]{64}$/)
    return { key: id(), worker, id: key, expectedVersion }
  }
  const resume = (request) => act('resumeTaskQueue', request)
  return {
    view,
    task,
    agent,
    starts,
    act,
    add,
    review,
    resume,
    restart,
    get db() {
      return db
    },
    get project() {
      return c.projects[0]
    },
  }
}

test('reviewing a waiting assignment releases only its owner queue in existing order', async (t) => {
  const f = fixture(t)
  await f.act('pause', { paused: true })
  const first = await f.add('Draft')
  const last = await f.add('Publish', [first])
  assert.equal(f.task(last).status, 'waiting')
  assert.deepEqual(f.agent().resumeQueue.tasks, [first, last])
  const request = f.review(last)
  assert.notEqual(f.review(first).expectedVersion, request.expectedVersion)
  assert.ok(f.db.load()[0].tasks.every((row) => row.resumeQueueVersion === undefined))
  for (const change of [
    { id: first },
    { worker: 'B' },
    { expectedVersion: undefined },
    { expectedVersion: 'bad' },
    { paused: false },
    { expectedRevision: 0 },
  ])
    await assert.rejects(f.resume({ ...request, ...change }))
  await f.resume(request)
  assert.equal(f.agent().queuePaused, false)
  assert.equal(f.agent('B').queuePaused, true)
  assert.equal(f.view().paused, true)
  assert.equal(f.task(last).resumeQueueVersion, undefined)
  assert.deepEqual(f.starts, [])
  await f.act('pause', { paused: false })
  assert.deepEqual(f.starts, [['A', 'Draft']])
  assert.equal(f.agent().run.task, first)
  assert.equal(f.task(last).status, 'waiting')
  await f.act('pauseWorker', { worker: 'A', paused: true, expectedRevision: f.agent().queueRevision })
  assert.equal(f.task(last).resumeQueueVersion, undefined)
  await assert.rejects(f.resume({ ...request, key: id() }))
  assert.equal(f.agent().queuePaused, true)
  assert.deepEqual(f.starts, [['A', 'Draft']])
})

test('an edited, moved or cancelled assignment cannot release the previously reviewed queue', async (t) => {
  const f = fixture(t)
  const key = await f.add('Prepare')
  const initial = f.review(key)
  await f.act('editTask', { id: key, worker: 'A', title: 'Prepare', context: 'Changed' })
  await assert.rejects(f.resume(initial))
  const edited = f.review(key)
  assert.notEqual(edited.expectedVersion, initial.expectedVersion)
  await f.act('reassign', {
    id: key,
    worker: 'B',
    expectedWorker: 'A',
    expectedOwner: f.agent('B').missionVersion,
    expectedAssignmentVersion: f.task(key).assignmentVersion,
    expectedStatus: 'queued',
    expectedTurnId: null,
  })
  await assert.rejects(f.resume(edited))
  await assert.rejects(f.resume({ ...edited, worker: 'B' }))
  const moved = f.review(key)
  assert.equal(moved.worker, 'B')
  await f.act('cancel', { id: key })
  assert.equal(f.task(key).resumeQueueVersion, undefined)
  await assert.rejects(f.resume(moved))
  assert.ok(f.view().workers.every((w) => w.queuePaused))
  assert.deepEqual(f.starts, [])
})

test('a new or reconciled attempt on any queued task invalidates a previous review', async (t) => {
  const f = fixture(t)
  await f.add('Earlier task')
  const other = await f.add('Next task')
  const first = f.review(other)
  const attempt = { id: 'retry', worker: 'A', status: 'interrupted', startedAt: 1, endedAt: 2 }
  f.project.tasks[0].attempts = [attempt]
  await assert.rejects(f.resume(first), /queue changed/)
  const second = f.review(other)
  attempt.turn = 'recovered'
  await assert.rejects(f.resume(second), /queue changed/)
  assert.equal(f.agent().queuePaused, true)
  assert.deepEqual(f.starts, [])
})

test('matching task and message IDs never exchange resume versions or action receipts', async (t) => {
  const f = fixture(t)
  const key = await f.add('Review')
  await f.act('message', { to: 'A', kind: 'message', text: 'Update' })
  // A legacy message can share an ID with an assignment.
  f.project.messages[0].id = key
  const request = f.review(key)
  const message = { ...request, expectedVersion: f.view().messages[0].resumeVersion }
  assert.match(message.expectedVersion, /^[a-f0-9]{64}$/)
  assert.notEqual(message.expectedVersion, request.expectedVersion)
  await assert.rejects(f.resume(message))
  await assert.rejects(f.act('resumeRecipient', request))
  assert.deepEqual(f.starts, [])
  await f.resume(request)
  await assert.rejects(f.act('resumeRecipient', message))
  assert.equal(f.agent().run.delivery, key)
  assert.equal(f.task(key).status, 'queued')
  assert.equal(f.starts.length, 1)
})

test('failed writes remain paused, concurrent reviews dispatch once and replay respects a later pause after restart', async (t) => {
  const f = fixture(t)
  const key = await f.add('Review')
  const request = f.review(key)
  const before = f.db.load()
  f.db.db.exec(
    "CREATE TEMP TRIGGER reject_resume BEFORE INSERT ON history BEGIN SELECT RAISE(ABORT,'resume unavailable'); END;",
  )
  await assert.rejects(f.resume(request), /resume unavailable/)
  assert.deepEqual(f.db.load(), before)
  assert.equal(f.agent().queuePaused, true)
  assert.equal(f.project.calls['action:' + request.key], undefined)
  assert.deepEqual(f.starts, [])
  f.restart()
  assert.equal(f.review(key).expectedVersion, request.expectedVersion)
  const rival = f.review(key)
  const results = await Promise.allSettled([f.resume(request), f.resume(rival), f.resume(request)])
  assert.deepEqual(
    results.map((r) => r.status),
    ['fulfilled', 'rejected', 'fulfilled'],
  )
  assert.equal(results[0].value, results[2].value)
  assert.deepEqual(f.starts, [['A', 'Review']])
  await f.act('pauseWorker', { worker: 'A', paused: true, expectedRevision: f.agent().queueRevision })
  f.restart()
  assert.equal(await f.resume(request), results[0].value)
  assert.equal(f.agent().queuePaused, true)
  assert.equal(f.task(key).attempts.length, 1)
  assert.deepEqual(f.starts, [['A', 'Review']])
})

test('a changed queue or an ambiguous, archived or demo target cannot authorize resume', async (t) => {
  const f = fixture(t)
  const key = await f.add('Review')
  const stale = f.review(key)
  await f.add('New work')
  await assert.rejects(f.resume(stale))
  const request = f.review(key)
  assert.notEqual(request.expectedVersion, stale.expectedVersion)
  const p = f.project
  const denied = async () => {
    assert.equal(f.task(key).resumeQueueVersion, undefined)
    await assert.rejects(f.resume(request))
    assert.equal(f.agent().queuePaused, true)
    assert.deepEqual(f.starts, [])
  }
  p.tasks.push({ ...p.tasks[0], worker: 'B', status: 'completed' })
  await denied()
  p.tasks.pop()
  p.workers[0].archived = true
  await denied()
  p.workers[0].archived = false
  p.effortPolicy = 'high' // No model catalog to verify this policy.
  await denied()
  delete p.effortPolicy
  p.demo = true
  await denied()
})
