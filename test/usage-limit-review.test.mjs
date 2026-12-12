import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { usageGate } from '../server/usage/index.mjs'

const root = 'task:build'
const limits = { concurrent: 2, turns: 3, peer: 1 }

// Prior usage may predate the revision field. Keep work paused so a queue
// release cannot obscure changes to the reviewed counters.
function fixture(t, mission = false) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Review', '/fixture', 'main')
  p.paused = true
  p.workers = [{ id: 'Ada', name: 'Ada', chat: [] }]
  p.tasks = [{ id: 'build', worker: 'Ada', title: 'Build', deps: [], status: 'queued' }]
  p.usage = { limits, roots: { [root]: { turns: 3, peer: 1, total: 8 } }, workers: {}, waits: {} }
  if (mission) p.missions = [{ id: 'ship', goal: 'Ship', steps: [{ task: 'build' }], turnLimit: 8 }]
  usageGate(p, p.workers[0], p.tasks[0])
  db.save(p)
  const connect = () => new Coordinator(db, new EventEmitter())
  const change = (expectedRevision, turns) => ({
    type: 'usageLimits',
    project: p.id,
    key: id(),
    ...limits,
    expectedRevision,
    turns,
  })
  return { db, connect, change, c: connect() }
}

const usage = (c) => c.snapshot().projects[0].usage

test('reviewed saves bind only explicit fields and never replay against a newer baseline', async (t) => {
  const { c, connect } = fixture(t)
  const request = { type: 'usageLimits', project: c.projects[0].id, key: id(), expectedRevision: 0 }
  await assert.rejects(c.action(request), /Choose a limit/)
  await assert.rejects(c.action({ ...request, peer: null }), /whole number/)
  const edit = { ...request, turns: 4 }
  assert.equal(await c.action(edit), 1)
  assert.deepEqual(usage(c).limits, { ...limits, turns: 4 })
  await c.action({ ...request, key: id(), expectedRevision: 1, concurrent: 0 })
  const restored = connect()
  assert.equal(await restored.action(edit), 1)
  await assert.rejects(restored.action({ ...edit, peer: 1 }), /request key/)
  await assert.rejects(restored.action({ ...edit, turns: undefined }), /request key/)
  assert.deepEqual(usage(restored).limits, { turns: 4, concurrent: 0, peer: 1 })
})

test('limit reviews survive SQLite rollback, concurrent edits, ABA and receipt replay after restart', async (t) => {
  const { db, c, connect, change } = fixture(t)
  const before = db.load()
  assert.equal(usage(c).limitRevision, 0)
  // An existing legacy allowance is never an unguarded first-time setup.
  await assert.rejects(c.action(change(undefined, 7)), /changed/)
  const edit = change(0, 5)
  const pump = t.mock.method(c, 'pump')
  db.db.exec(`CREATE TEMP TRIGGER fail BEFORE INSERT ON history
    BEGIN SELECT RAISE(ABORT, 'history unavailable'); END`)
  await assert.rejects(c.action(edit), /history unavailable/)
  db.db.exec('DROP TRIGGER fail')
  assert.deepEqual(db.load(), before)
  assert.deepEqual(c.projects, before)
  assert.equal(pump.mock.callCount(), 0)
  const [winner, stale] = await Promise.allSettled([c.action(edit), c.action(change(0, 9))])
  assert.equal(winner.value, 1)
  assert.equal(stale.status, 'rejected')
  assert.equal(usage(c).limits.turns, 5)
  assert.equal(await c.action(change(1, 3)), 2)
  const after = db.load()
  const restored = connect()
  assert.equal(usage(restored).limitRevision, 2)
  assert.deepEqual(usage(restored).limits, limits)
  assert.deepEqual(after[0].usage.roots, before[0].usage.roots)
  assert.equal(await restored.action(edit), 1)
  await assert.rejects(restored.action({ ...edit, expectedRevision: undefined }), /request key/)
  await assert.rejects(restored.action({ ...edit, expectedRevision: 2 }), /request key/)
  await assert.rejects(restored.action({ ...edit, peer: 0 }), /request key/)
  for (const version of [0, undefined, null, '2', 2.1, -1])
    await assert.rejects(restored.action(change(version, 6)))
  assert.deepEqual(db.load(), after)
  assert.equal(db.history(after[0]).length, 2)
})

for (const type of ['usageRenew', 'usageMissionIncrease']) {
  test(type + ' invalidates a project limit review exactly once without changing caps', async (t) => {
    const { db, c, connect, change } = fixture(t, type === 'usageMissionIncrease')
    const edit = change(usage(c).limitRevision, 4)
    const decision = {
      type,
      project: edit.project,
      key: id(),
      total: 8,
      ...(type === 'usageRenew' ? { root } : { missionId: 'ship', turnLimit: 8, additional: 1 }),
    }
    await c.action(decision)
    assert.equal(usage(c).limitRevision, 1)
    const restored = connect()
    await restored.action(decision)
    await assert.rejects(restored.action(edit))
    assert.equal(usage(restored).limitRevision, 1)
    assert.deepEqual(usage(restored).limits, limits)
    assert.equal(db.history(restored.projects[0]).length, 1)
    assert.equal(await restored.action(change(1, 4)), 2)
  })
}

function ceiling(c, nextLimit) {
  const p = c.snapshot().projects[0]
  const task = p.tasks[0]
  return {
    project: p.id,
    key: id(),
    type: 'usageCeiling',
    root,
    expectedAssignmentVersion: task.assignmentVersion,
    expectedWorker: task.worker,
    expectedRevision: p.usage.limitRevision,
    turnLimit: p.usage.ceilings?.[root] ?? 0,
    total: p.usage.roots.find((r) => r.root === root)?.total ?? 0,
    nextLimit,
  }
}

test('a ceiling requires one exact, reviewed assignment and lifetime count', async (t) => {
  const { c, db } = fixture(t)
  const edit = ceiling(c, 12)
  const p = c.projects[0]
  const task = p.tasks[0]
  const before = db.load()
  for (const change of [
    { root: 'task:missing' },
    { root: 'message:build' },
    { expectedRevision: undefined },
    { expectedAssignmentVersion: undefined },
    { expectedWorker: 'Bob' },
    { total: 3 },
    { total: undefined },
    { turnLimit: 10 },
    ...[undefined, null, -1, 0, 1.5, '12', 1_000_001].map((nextLimit) => ({ nextLimit })),
  ])
    await assert.rejects(c.action({ ...edit, ...change }))
  task.title = 'Another build'
  await assert.rejects(c.action(edit), /assignment changed/)
  task.parent = 'other'
  await assert.rejects(c.action(ceiling(c, 12)), /root assignment/)
  delete task.parent
  p.tasks.push({ ...task })
  await assert.rejects(c.action(ceiling(c, 12)), /root assignment/)
  assert.deepEqual(db.load(), before)
  assert.equal(usage(c).limitRevision, 0)
})

test('a reviewed assignment ceiling survives SQLite failure, restoration and ABA without renewing any allowance', async (t) => {
  const { c, db, connect, change } = fixture(t)
  const p = c.projects[0]
  const before = db.load()
  const edit = ceiling(c, 8)
  const pump = t.mock.method(c, 'pump')
  db.db.exec(`CREATE TEMP TRIGGER fail BEFORE INSERT ON history
    BEGIN SELECT RAISE(ABORT, 'history unavailable'); END`)
  await assert.rejects(c.action(edit), /history unavailable/)
  db.db.exec('DROP TRIGGER fail')
  assert.deepEqual(c.projects, before)
  assert.deepEqual(db.load(), before)
  assert.equal(pump.mock.callCount(), 0)
  assert.equal(await c.action(edit), 1)
  const snapshot = usage(c)
  assert.equal(snapshot.waits[0].kind, 'ceiling')
  snapshot.ceilings[root] = 777
  assert.equal(p.usage.ceilings[root], 8)
  await assert.rejects(c.action(change(0, 20)), /changed/)
  await assert.rejects(c.action({ project: p.id, key: id(), type: 'usageRenew', root, total: 8 }))
  const old = ceiling(c, 16)
  assert.equal(await c.action(ceiling(c, 0)), 2)
  assert.equal(usage(c).ceilings, undefined)
  assert.equal(usage(c).waits[0].kind, 'turns')
  assert.equal(await c.action(ceiling(c, 8)), 3)
  const after = db.load()
  const restored = connect()
  assert.deepEqual(usage(restored).limits, limits)
  assert.deepEqual(after[0].usage.roots, before[0].usage.roots)
  assert.equal(usage(restored).limitRevision, 3)
  await assert.rejects(restored.action(old), /changed/)
  assert.equal(await restored.action(edit), 1)
  for (const changed of [
    { root: 'task:other' },
    { total: 9 },
    { expectedRevision: 3 },
    { nextLimit: 0 },
    { expectedWorker: 'Bob' },
  ])
    await assert.rejects(restored.action({ ...edit, ...changed }), /request key/)
  assert.deepEqual(db.load(), after)
  assert.deepEqual(
    db.history(after[0]).map((e) => e.usage.root),
    [root, root, root],
  )
})

test('a separate renewal invalidates review, and an unstarted root can be capped without inventing usage', async (t) => {
  const { c, db } = fixture(t)
  const before = ceiling(c, 12)
  await c.action({ type: 'usageRenew', project: before.project, key: id(), root, total: 8 })
  await assert.rejects(c.action(before), /changed/)
  assert.equal(await c.action(ceiling(c, 12)), 2)
  const p = c.projects[0]
  p.tasks.unshift({ ...p.tasks[0], id: 'other' })
  const request = { ...ceiling(c, 1), root: 'task:other', total: 0, turnLimit: 0 }
  assert.equal(await c.action(request), 3)
  assert.deepEqual(db.load()[0].usage.ceilings, { [root]: 12, 'task:other': 1 })
  assert.deepEqual(
    usage(c).roots.map((r) => r.root),
    [root],
  )
  assert.equal(await c.action({ ...request, key: id(), nextLimit: 0, turnLimit: 1, expectedRevision: 3 }), 4)
  assert.deepEqual(usage(c).ceilings, { [root]: 12 })
})
