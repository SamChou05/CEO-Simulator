import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { briefReceipt, updateBrief } from '../server/project-brief.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const brief = (expectedRevision) => ({
  expectedRevision,
  goals: 'Guide ' + expectedRevision,
  constraints: '',
  conventions: '',
})
const guard = (task) => task.resultBrief ?? task.moveNote
const confirmed = (p) => p.tasks.filter((task) => guard(task)?.confirmedBrief).map((task) => task.id)

// Start at the durable queue boundary, including an incoming result whose source project is closed.
function fixture(t, count = 3, prepare = () => {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'group-guidance-'))
  const file = join(cwd, 'queue.sqlite')
  const p = makeProject('Destination', cwd, 'main')
  p.paused = true
  p.workers = ['A', 'B', 'C'].map((id) => ({ id, name: id, codex: id, chat: [] }))
  p.notes = ['style', 'scope'].map((id) => ({ id, text: 'Use ' + id, decision: true, at: 1 }))
  p.tasks = Array.from({ length: count }, (_, i) => {
    const task = { id: 't' + i, title: 'Review ' + i, at: 3 + i, status: 'waiting', deps: [] }
    if (i === 1) {
      const source = {
        project: 'upstream',
        task: 'original',
        worker: 'source',
        attempt: 'original-attempt',
        version: 'a'.repeat(32),
        digest: 'b'.repeat(64),
        start: 0,
        end: 6,
      }
      return {
        ...task,
        worker: 'C',
        evidence: { kind: 'result', text: 'Report', edited: false },
        handoff: { source, to: 'C', at: task.at, intent: 'share', hash: 'c'.repeat(64) },
        resultBrief: { worker: 'C', intent: 'share', atReview: briefReceipt(p) },
      }
    }
    const attempt = 'source' + i
    return {
      ...task,
      worker: 'B',
      attempts: [{ id: attempt, worker: 'A', status: 'interrupted', cwd, startedAt: 1, endedAt: 2 }],
      moveNote: { worker: 'B', attempt, holdForBrief: true, previewMatched: true, atMove: briefReceipt(p) },
    }
  })
  updateBrief(p, brief(1))
  prepare(p)
  let db = new Store(file)
  db.save(p)
  t.after(() => {
    db.close()
    rmSync(cwd, { recursive: true, force: true })
  })
  let c
  const starts = []
  function restart() {
    if (c) {
      db.close()
      db = new Store(file)
    }
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method, params) {
        if (method === 'thread/name/set') return {}
        assert.equal(method, 'turn/start')
        starts.push(params.threadId)
        return { turn: { id: id() } }
      },
    })
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {}
    client.emit('ready')
  }
  restart()
  const view = () => c.snapshot().projects[0]
  const act = async (type, fields) => {
    const result = await c.action({ type, key: id(), project: p.id, ...fields })
    await flush()
    return result
  }
  function group(...indices) {
    const s = view()
    return {
      key: id(),
      brief: briefReceipt(s),
      items: indices.map((index) => {
        const { id: task, worker, assignmentVersion: expectedAssignmentVersion } = s.tasks[index]
        return {
          task,
          worker,
          expectedAssignmentVersion,
          expectedOwner: s.workers.find((w) => w.id === worker).missionVersion,
        }
      }),
    }
  }
  const holds = () =>
    view()
      .issues.filter((i) => i.id.startsWith('move-brief:'))
      .map((i) => i.task)
      .sort()
  return {
    act,
    group,
    holds,
    restart,
    starts,
    view,
    get db() {
      return db
    },
    submit: (request) => act('confirmMoveBriefs', request),
  }
}

test('mixed selection survives a lost response and restart, then starts exactly the reviewed tasks once', async (t) => {
  const f = fixture(t)
  assert.deepEqual(f.holds(), ['t0', 't1', 't2'])
  const request = f.group(1, 0)
  const ids = ['t1', 't0']
  assert.deepEqual(await f.submit(request), ids)
  f.restart()
  assert.deepEqual(await f.submit(request), ids)
  await assert.rejects(f.submit({ ...request, items: f.group(1, 2).items }))
  assert.deepEqual(f.holds(), ['t2'])
  assert.equal(f.starts.length, 0)
  await f.act('pause', { paused: false })
  assert.deepEqual(await f.submit(request), ids)
  assert.deepEqual(f.starts.sort(), ['B', 'C'])
  for (const task of f.view().tasks.slice(0, 2)) {
    const attempt = task.attempts.at(-1)
    assert.equal(attempt.worker, task.worker)
    assert.deepEqual(guard(attempt).confirmedBrief, request.brief)
    assert.equal((guard(attempt).atMove ?? guard(attempt).atReview).revision, 1)
    assert.equal(guard(task), undefined)
  }
  assert.deepEqual(f.holds(), ['t2'])
})

test('a failed queue write publishes neither confirmation nor replay receipt', async (t) => {
  const f = fixture(t)
  const request = f.group(0, 1)
  // Fail after SQLite has written the project and the first confirmation event.
  f.db.db.exec(`CREATE TEMP TRIGGER fail_second BEFORE INSERT ON history
    WHEN (SELECT count(*) FROM history) = 1
    BEGIN SELECT RAISE(ABORT, 'Disk full'); END;`)
  await assert.rejects(f.submit(request), /Disk full/)
  assert.deepEqual(confirmed(f.view()), [])
  const [saved] = f.db.load()
  assert.deepEqual(confirmed(saved), [])
  assert.deepEqual(f.db.history(saved), [])
  assert.equal(saved.calls['action:' + request.key], undefined)
  f.restart()
  assert.deepEqual(await f.submit(request), ['t0', 't1'])
  assert.deepEqual(confirmed(f.view()), ['t0', 't1'])
  await f.act('brief', brief(2))
  assert.deepEqual(await f.submit(request), ['t0', 't1'])
  assert.deepEqual(f.holds(), ['t0', 't1', 't2'])
  // Same original review, but t2 has never confirmed the intervening update.
  await assert.rejects(f.submit(f.group(0, 2)))
})

test('each concurrent edit invalidates the entire review, and overlapping groups have one winner', async (t) => {
  const f = fixture(t)
  for (const [type, change] of [
    ['brief', brief(2)],
    ['note', { id: 'style', text: 'Revised style', expectedRevision: 1 }],
    ['workerGoal', { worker: 'C', text: 'Check style', expectedRevision: 0 }],
    ['editTask', { id: 't1', worker: 'C', title: 'Updated review' }],
  ]) {
    const stale = f.group(0, 1)
    await f.act(type, change)
    await assert.rejects(f.submit(stale), type)
    assert.deepEqual(confirmed(f.view()), [])
  }
  const results = await Promise.allSettled([f.group(0, 1), f.group(2, 1)].map(f.submit))
  const winners = results.filter((r) => r.status === 'fulfilled')
  assert.equal(winners.length, 1)
  assert.deepEqual(confirmed(f.view()), winners[0].value.slice().sort())
  assert.equal(f.holds().length, 1)
})

test('the latest reviewed guidance must match, including ordered recent decisions', async (t) => {
  const f = fixture(t, 4, (p) => {
    p.tasks[1].resultBrief.atReview.decisions.reverse()
    p.notes[0].revision = 2
    p.tasks[2].moveNote.atMove.decisions[0].revision++
    p.tasks[3].moveNote.atMove.revision = 2
    updateBrief(p, brief(2))
  })
  for (const i of [1, 2, 3]) await assert.rejects(f.submit(f.group(0, i)))
  assert.deepEqual(confirmed(f.view()), [])
  for (const i of [0, 1]) {
    const { items, brief } = f.group(i)
    await f.act('confirmMoveBrief', { ...items[0], brief })
  }
  await f.act('brief', brief(3))
  await assert.rejects(f.submit(f.group(0, 3)))
  assert.deepEqual(await f.submit(f.group(0, 1)), ['t0', 't1'])
  assert.deepEqual(f.holds(), ['t2', 't3'])
})

test('invalid rows and extra authority reject atomically, with a 2–25 distinct task limit', async (t) => {
  const f = fixture(t, 26, (p) => {
    p.calls['action:legacy'] = { result: ['t0', 't1'] }
  })
  const request = f.group(...Array.from({ length: 26 }, (_, i) => i))
  const [a, b] = request.items
  await assert.rejects(f.submit({ ...request, key: 'legacy', items: [a, b] }))
  await assert.rejects(f.submit({ ...request, items: [a, b], text: 'unreviewed' }))
  for (const items of [
    [],
    [a],
    [a, a],
    request.items,
    [a, null],
    [a, { ...b, task: 'foreign' }],
    [a, { ...b, worker: a.worker }],
    [a, { ...b, expectedAssignmentVersion: undefined }],
    [a, { ...b, expectedOwner: undefined }],
    [a, { ...b, decisionRefs: [] }],
  ])
    await assert.rejects(f.submit({ ...request, items }))
  assert.deepEqual(confirmed(f.view()), [])
  const items = request.items.slice(0, 25)
  assert.deepEqual(
    await f.submit({ ...request, items }),
    items.map((i) => i.task),
  )
  assert.deepEqual(f.holds(), ['t25'])
})

test('a non-reviewable handoff cannot ride along with an eligible one', async (t) => {
  const f = fixture(t, 10, (p) => {
    p.tasks[1].resultBrief.intent = 'other'
    p.tasks[2].moveNote.previewMatched = false
    p.tasks[3].planOnly = true
    p.tasks[4].status = 'cancelled'
    p.tasks[5].moveNote.confirmedBrief = briefReceipt(p)
    p.tasks[6].moveNote.worker = 'C'
    p.tasks[7].moveNote.attempt = 'missing'
    p.tasks[8].attempts.push({ id: 'sent', worker: 'B', status: 'failed', turn: 'already-started' })
    p.tasks.push(structuredClone(p.tasks[9]))
  })
  for (let i = 1; i <= 9; i++) await assert.rejects(f.submit(f.group(0, i)), 't' + i)
  assert.deepEqual(confirmed(f.view()), ['t5'])
})

test('demo, archived and ambiguous recipients cannot accept a grouped review', async (t) => {
  for (const prepare of [
    (p) => {
      p.demo = true
    },
    (p) => {
      p.workers[2].archived = true
    },
    (p) => p.workers.push(structuredClone(p.workers[2])),
  ]) {
    const f = fixture(t, 2, prepare)
    await assert.rejects(f.submit(f.group(0, 1)))
    assert.deepEqual(confirmed(f.view()), [])
  }
})

test('required decisions need individual review and required checks still hold after a group review', async (t) => {
  const f = fixture(t, 3, (p) => {
    p.tasks[2].decisionRefs = briefReceipt(p).decisions
    Object.assign(p.tasks[0], { requireCheck: true, checkGeneration: id() })
  })
  await assert.rejects(f.submit(f.group(1, 2)))
  assert.deepEqual(confirmed(f.view()), [])
  await f.submit(f.group(0, 1))
  await f.act('pause', { paused: false })
  assert.deepEqual(f.starts, ['C'])
  assert.equal(f.view().tasks[0].status, 'waiting')
  assert.deepEqual(f.holds(), ['t2'])
})

test('a prior reservation without a turn ID cannot be released as a fresh result', async (t) => {
  for (const prior of [
    { status: 'completed' },
    { status: 'interrupted', recovery: { thread: 'C', task: 't1' } },
  ]) {
    const f = fixture(t, 2, (p) => {
      p.tasks[1].attempts = [{ id: 'prior', worker: 'C', ...prior }]
    })
    f.restart()
    const request = f.group(0, 1)
    await assert.rejects(f.submit(request))
    await assert.rejects(f.act('confirmMoveBrief', { brief: request.brief, ...request.items[1] }))
    assert.deepEqual(confirmed(f.view()), [])
    assert.deepEqual(f.starts, [])
  }
})

test('a failed bind before submission still permits a grouped review', async (t) => {
  const f = fixture(t, 2, (p) => {
    for (const row of p.tasks) {
      row.attempts ??= []
      row.attempts.push({ id: id(), worker: row.worker, status: 'failed' })
    }
  })
  assert.deepEqual(await f.submit(f.group(1, 0)), ['t1', 't0'])
})
