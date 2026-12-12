import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { launchMission } from '../server/missions/index.mjs'
import { Store, makeProject } from '../server/store.mjs'

const plan = {
  missionId: 'run',
  goal: 'Ship',
  steps: [
    { id: 'build', worker: 'w', title: 'Build', deps: [] },
    { id: 'verify', worker: 'w', title: 'Verify', deps: ['build'] },
  ],
}

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Limits', null, 'main')
  project.demo = true
  project.paused = true
  project.workers = [{ id: 'w', name: 'Ari', chat: [] }]
  db.save(project)
  const c = new Coordinator(db, new EventEmitter())
  return { db, c, p: c.projects[0] }
}

test('omitted and zero limits preserve the original launch digest and unlimited mission shape', (t) => {
  const { c, p } = fixture(t)
  // Captured from the same normalized plan before mission limits existed.
  const legacy = 'e1907d3c6cb2c34c6988ab6cae260870d6e78278ad766e8afa19496b3e820496'
  launchMission(p, plan, c)
  assert.equal(launchMission(p, { ...plan, turnLimit: 0 }, c), plan.missionId)
  launchMission(p, { ...plan, missionId: 'zero', turnLimit: 0 }, c)
  assert.equal(p.missions.length, 2)
  for (const mission of p.missions) {
    assert.equal(mission.digest, legacy)
    assert.equal(Object.hasOwn(mission, 'turnLimit'), false)
  }
  assert.throws(() => launchMission(p, { ...plan, turnLimit: 1 }, c), /different plan/)
})

test('bad limits are rejected before any scheduler, persistence or project change', (t) => {
  const { db, c, p } = fixture(t)
  const before = structuredClone(p)
  const pump = t.mock.method(c, 'pump')
  const writes = t.mock.method(db, 'save')
  for (const turnLimit of [null, false, true, '', '2', {}, [], -1, 0.5, NaN, Infinity, 1_000_001, 2 ** 53]) {
    assert.throws(() => launchMission(p, { ...plan, turnLimit }, c), /turn limit/i)
    assert.deepEqual(p, before)
  }
  assert.equal(pump.mock.callCount(), 0)
  assert.equal(writes.mock.callCount(), 0)
})

test('one limit covers all stages and retries preserve later increases after a restart', async (t) => {
  const { db, c, p } = fixture(t)
  const request = { ...plan, type: 'launchMission', project: p.id, key: 'first', turnLimit: 1 }
  await c.action(request)
  const [stored] = db.load()
  assert.equal(stored.missions[0].turnLimit, 1)
  assert.equal(stored.tasks.length, 2)
  for (const task of stored.tasks) {
    assert.equal(task.mission, plan.missionId)
    assert.equal(Object.hasOwn(task, 'turnLimit'), false)
  }

  // Simulate Usage increasing this run's limit without changing the original request.
  p.missions[0].turnLimit = 5
  c.save(p)
  const restart = new Coordinator(db, new EventEmitter())
  const [restored] = restart.projects
  const before = structuredClone(restored)
  const pump = t.mock.method(restart, 'pump')
  assert.equal(launchMission(restored, { ...request, key: 'retry' }, restart), plan.missionId)
  for (const turnLimit of [undefined, 0, 5]) {
    assert.throws(() => launchMission(restored, { ...plan, turnLimit }, restart), /different plan/)
  }
  assert.deepEqual(restored, before)
  assert.equal(pump.mock.callCount(), 0)
  launchMission(restored, { ...plan, missionId: 'fresh', turnLimit: 1_000_000 }, restart)
  assert.deepEqual(
    restart.snapshot().projects[0].missions.map((m) => m.turnLimit),
    [1_000_000, 5],
  )
})
