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
