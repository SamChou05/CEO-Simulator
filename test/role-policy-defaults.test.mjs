import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { matchesDefaults, projectDefaults } from '../server/project-defaults.mjs'
import { requestDigest } from '../server/request-digest.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Policy', '/fixture', 'main')
  p.model = 'Base'
  p.effort = 'low'
  db.save(p)
  const boot = () =>
    new Coordinator(
      db,
      Object.assign(new EventEmitter(), {
        online: false,
        signedIn: false,
        models: [],
      }),
    )
  const limits = (fields = {}) => ({ type: 'limits', project: p.id, key: id(), workerLimit: 3, ...fields })
  return { db, boot, limits }
}

test('legacy defaults keep their exact shape and stale reviews fail in both directions', async (t) => {
  const { db, boot, limits } = fixture(t)
  const c = boot()
  const [p] = c.projects
  const off = projectDefaults(p)
  assert.deepEqual(off, {
    workerLimit: 0,
    model: 'Base',
    effort: 'low',
    isolated: false,
    defaultReview: false,
  })
  assert.deepEqual(projectDefaults({ ...p, effortPolicy: 'off' }), off)
  await c.action(limits({ workerLimit: 0, effortPolicy: 'medium', expectedDefaults: off }))
  const active = projectDefaults(p)
  assert.deepEqual(active, { ...off, effortPolicy: 'medium' })
  assert.equal(matchesDefaults(p, off), false)
  await assert.rejects(c.action(limits({ expectedDefaults: off })), /defaults changed/)
  await c.action(limits({ workerLimit: 0, effortPolicy: 'off', expectedDefaults: active }))
  assert.deepEqual(projectDefaults(p), off)
  assert.equal(matchesDefaults(p, active), false)
  await assert.rejects(c.action(limits({ expectedDefaults: active })), /defaults changed/)
  await c.action(limits())
  assert.deepEqual(projectDefaults(db.load()[0]), { ...off, workerLimit: 3 })
  assert.equal(db.history(p).length, 3)
})

test('policy writes require reviewed defaults and a supported value, even with no current catalog', async (t) => {
  const { db, boot, limits } = fixture(t)
  const c = boot()
  const [p] = c.projects
  const expectedDefaults = projectDefaults(p)
  const before = structuredClone(p)
  for (const effortPolicy of [null, false, [], {}, '', 'low', 'Medium', 'high ', 'fast', 'xhigh']) {
    await assert.rejects(c.action(limits({ effortPolicy, expectedDefaults })), /effort policy/)
  }
  await assert.rejects(c.action(limits({ effortPolicy: 'medium' })), /defaults changed/)
  await assert.rejects(
    c.action({ type: 'worker', project: p.id, key: id(), name: 'Sam', role: 'QA', effortPolicy: 'high' }),
    /project settings/,
  )
  assert.deepEqual(p, before)
  assert.deepEqual(db.load(), [before])
  assert.deepEqual(db.history(p), [])
  await c.action(limits({ effortPolicy: 'high', expectedDefaults }))
  await assert.rejects(c.action(limits({ effortPolicy: 'off' })), /defaults changed/)
  await c.action(limits({ workerLimit: 6, expectedDefaults: projectDefaults(p) }))
  await c.action(limits({ workerLimit: 7 }))
  assert.deepEqual(projectDefaults(boot().projects[0]), {
    ...expectedDefaults,
    workerLimit: 7,
    effortPolicy: 'high',
  })
  assert.equal(db.history(p).length, 3)
})

test('an atomic policy save replays across restart without reverting newer settings', async (t) => {
  const { db, boot, limits } = fixture(t)
  const c = boot()
  const [p] = c.projects
  const before = structuredClone(p)
  const request = limits({ effortPolicy: 'medium', expectedDefaults: projectDefaults(p) })
  db.db.exec("CREATE TEMP TRIGGER fail BEFORE INSERT ON history BEGIN SELECT RAISE(ABORT,'write fault'); END")
  await assert.rejects(c.action(request), /write fault/)
  assert.deepEqual(p, before)
  assert.deepEqual(db.load(), [before])
  db.db.exec('DROP TRIGGER fail')
  await c.action(request)
  await c.action(limits({ effortPolicy: 'high', expectedDefaults: projectDefaults(p) }))
  const restarted = boot()
  await restarted.action(request)
  await assert.rejects(restarted.action({ ...request, effortPolicy: 'high' }), /different action/)
  assert.equal(restarted.projects[0].effortPolicy, 'high')
  assert.equal(db.history(p).length, 2)
})

test('legacy receipts cannot attest to ignored policy fields, even with an exact action hash', async (t) => {
  const { db, boot, limits } = fixture(t)
  const [p] = db.load()
  const request = limits({ effortPolicy: 'medium', expectedDefaults: projectDefaults(p) })
  const legacy = limits({ workerLimit: 1 })
  p.calls['action:' + legacy.key] = { profileRequest: requestDigest(legacy) }
  for (const receipt of [{}, { profileRequest: requestDigest(request) }]) {
    p.calls['action:' + request.key] = receipt
    db.save(p)
    const c = boot()
    await assert.rejects(c.action(request), /cannot confirm the effort policy/)
    await c.action(legacy)
    assert.equal(c.projects[0].workerLimit, undefined)
  }
  assert.deepEqual(db.history(p), [])
  assert.equal(db.load()[0].effortPolicy, undefined)
})

test('a policy-only change invalidates a reviewed first assignment', async (t) => {
  const { boot, limits } = fixture(t)
  const c = boot()
  const [p] = c.projects
  const expectedDefaults = projectDefaults(p)
  const first = {
    type: 'startFirstTask',
    project: p.id,
    key: id(),
    text: 'Review the plan',
    expectedDefaults,
  }
  await c.action(limits({ workerLimit: 0, expectedDefaults, effortPolicy: 'medium' }))
  await assert.rejects(c.action(first), /defaults changed/)
  assert.equal(p.workers.length, 0)
  assert.equal(p.tasks.length, 0)
  await c.action({ ...first, expectedDefaults: projectDefaults(p) })
  assert.equal(p.tasks.length, 1)
  assert.equal(p.workers.length, 1)
})

test('role model reviews reject stale catalogs and edits, support offline clearing and preserve old defaults', async (t) => {
  const { boot, limits, db } = fixture(t)
  const c = boot()
  const [p] = c.projects
  const before = projectDefaults(p)
  const update = (fields) => limits({ expectedDefaults: projectDefaults(p), ...fields })
  const request = update({ effortPolicy: 'high', workerModel: 'Scout', leadModel: 'Base' })
  Object.assign(c.client, { models: [{ id: 'Base' }, { id: 'Scout' }] })
  await assert.rejects(c.action(request), /connected account/)
  Object.assign(c.client, { online: true, signedIn: true })
  await assert.rejects(c.action(update({ workerModel: 'Scout' })), /Enable/)
  for (const leadModel of [false, null, {}, 1, 'missing', ' Scout']) {
    await assert.rejects(c.action({ ...request, key: id(), leadModel }), /role model/)
  }
  assert.deepEqual(projectDefaults(p), before)
  await c.action(request)
  const active = projectDefaults(p)
  assert.equal(active.workerModel, 'Scout')
  assert.equal(active.leadModel, 'Base')
  assert.deepEqual(projectDefaults(boot().projects[0]), active)
  await assert.rejects(c.action(limits({ workerModel: '' })), /defaults changed/)
  await assert.rejects(
    c.action(limits({ expectedDefaults: { ...before, workerLimit: 3, effortPolicy: 'high' } })),
    /defaults changed/,
  )
  Object.assign(c.client, { online: false, models: [] })
  await c.action(update({ workerModel: '' }))
  assert.equal(projectDefaults(p).workerModel, undefined)
  await assert.rejects(c.action(limits({ expectedDefaults: active })), /defaults changed/)
  await c.action(update({ effortPolicy: 'off' }))
  await c.action(update({ effortPolicy: 'medium' }))
  const [saved] = db.load()
  assert.deepEqual(projectDefaults(saved), { ...before, workerLimit: 3, effortPolicy: 'medium' })
  delete saved.calls['action:' + request.key].profileRoleModels
  db.save(saved)
  await assert.rejects(boot().action(request), /cannot confirm the role models/)
})
