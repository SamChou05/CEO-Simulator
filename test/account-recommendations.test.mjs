import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { projectDefaults } from '../server/project-defaults.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { requestDigest } from '../server/request-digest.mjs'
import { Store, makeProject, id } from '../server/store.mjs'
import { captureTeam } from '../src/teams/presets.mjs'
import { exportPreset } from '../src/teams/transfer.mjs'

const studio = { id: 'studio', name: 'Studio' }
const primary = { id: 'default', name: 'Default' }
function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Fixture', '/fixture', 'main')
  p.effortPolicy = 'medium'
  p.workers.push({ id: 'owner', name: 'Sam', accountId: 'studio', role: 'Dev', chat: [], skin: 0 })
  db.save(p)
  const boot = () => {
    const client = Object.assign(new EventEmitter(), {
      online: false,
      signedIn: false,
      models: [],
      accounts: () =>
        [primary, studio].map((a) => ({
          ...a,
          provider: 'codex',
          online: false,
          signedIn: false,
          models: [],
        })),
      rpc: () => assert.fail('No provider calls'),
    })
    const c = new Coordinator(db, client)
    c.pump = () => assert.fail('No dispatch')
    return c
  }
  const action = (order, expectedRevision = 0) => ({
    type: 'accountRecommendations',
    project: p.id,
    key: id(),
    expectedRevision,
    order,
  })
  return { db, boot, action }
}

test('ordered project approval is advisory, survives reload, and binds exact replays across disable and re-enable', async (t) => {
  const { db, boot, action } = fixture(t)
  const c = boot()
  const before = structuredClone(c.projects[0].workers)
  const save = action([studio, primary])
  await c.action(save)
  assert.deepEqual(c.snapshot().projects[0].accountRecommendations, { revision: 1, order: [studio, primary] })
  const next = boot()
  await next.action(action([], 1))
  await next.action(action([studio, primary], 2))
  await next.action(save)
  await assert.rejects(next.action({ ...save, order: [primary, studio] }), /different action/)
  await assert.rejects(next.action(action([], 1)), /changed/)
  const [p] = db.load()
  assert.deepEqual(p.workers, before)
  assert.deepEqual(p.accountRecommendations, { revision: 3, order: [studio, primary] })
  assert.equal(db.history(p).length, 3)
})

test('unreviewed, duplicate, unknown or renamed approvals and failed writes never change the order or create receipts', async (t) => {
  const { db, boot, action } = fixture(t)
  const c = boot()
  const [p] = c.projects
  const before = structuredClone(p)
  for (const order of [
    null,
    {},
    [null],
    [studio, studio],
    [{ ...studio, name: 'old' }],
    [{ ...studio, id: 'absent' }],
    [{ ...studio, home: 'private' }],
  ]) {
    await assert.rejects(c.action(action(order)), /account/)
  }
  await assert.rejects(c.action({ ...action([]), expectedRevision: undefined }), /changed/)
  const save = action([studio])
  const write = t.mock.method(db, 'save', () => {
    throw new Error('disk full')
  })
  await assert.rejects(c.action(save), /disk full/)
  write.mock.restore()
  assert.deepEqual(p, before)
  assert.deepEqual(db.load(), [before])
  await c.action(save)
  const legacy = action([], 1)
  p.calls['action:' + legacy.key] = {}
  await assert.rejects(c.action(legacy), /different action/)
  c.client.accounts = () => [primary]
  await assert.rejects(c.action(action([studio], 1)), /configured/)
  await c.action(action([], 1))
  assert.deepEqual(db.load()[0].accountRecommendations, { revision: 2, order: [] })
})

test('concurrent approvals and role model writes preserve each other, with independent guards and receipts', async (t) => {
  const { db, boot, action } = fixture(t)
  const c = boot()
  const [p] = c.projects
  let pumps = 0
  c.pump = () => pumps++
  c.client.accounts = () =>
    [primary, studio].map((a, i) => ({
      ...a,
      provider: 'codex',
      online: true,
      signedIn: true,
      models: [{ id: i ? 'B' : 'A', efforts: ['medium', 'high'] }],
    }))
  const defaults = () => ({
    type: 'limits',
    project: p.id,
    key: id(),
    workerLimit: 0,
    expectedDefaults: projectDefaults(p),
  })
  const approved = action([studio, primary])
  const policy = { ...defaults(), leadModel: 'A', workerModel: 'B' }
  await Promise.all([c.action(approved), c.action(policy)])
  assert.equal(pumps, 1)
  assert.equal(c.snapshot().projects[0].workers[0].nextSettings.model, 'B')
  const reorder = action([primary, studio], 1)
  const change = { ...defaults(), workerModel: 'A' }
  await Promise.all([c.action(change), c.action(reorder)])
  assert.equal(pumps, 2)
  const [saved] = db.load()
  assert.equal(saved.leadModel, 'A')
  assert.equal(saved.workerModel, 'A')
  assert.deepEqual(saved.accountRecommendations, { revision: 2, order: reorder.order })
  assert.match(c.snapshot().projects[0].workers[0].effortHold, /role model/)
  await assert.rejects(c.action({ ...change, key: id(), workerModel: 'B' }), /defaults changed/)
  await assert.rejects(c.action(action([], 1)), /order changed/)
  await assert.rejects(c.action({ ...action([], 2), workerModel: 'B' }), /project settings/)
  await assert.rejects(c.action({ ...action([], 2), key: change.key }), /different action/)
  const restored = boot()
  await restored.action(approved)
  await restored.action(policy)
  assert.deepEqual(db.load(), [saved])
  assert.equal(db.history(p).length, 4)
})

test('role preferences only affect advice, survive restart and require the current approval revision', async (t) => {
  const { db, boot, action } = fixture(t)
  const c = boot()
  const before = c.snapshot().projects[0]
  const order = [primary, studio]
  await c.action(action(order))
  const rolePreferences = { lead: 'studio', worker: 'default' }
  const save = { ...action(order, 1), rolePreferences }
  await c.action(save)
  const restarted = boot()
  const p = restarted.snapshot().projects[0]
  assert.deepEqual(p.accountRecommendations, { revision: 2, order, rolePreferences })
  assert.deepEqual(p.workers, before.workers)
  assert.deepEqual(projectDefaults(p), projectDefaults(before))
  const portable = exportPreset({ id: 'local', kind: 'team', name: 'Test', members: captureTeam(p) })
  assert.doesNotMatch(portable, /studio|default|accountId|rolePreferences/i)
  await assert.rejects(restarted.action({ ...action(order, 1), rolePreferences: {} }), /order changed/)
  await assert.rejects(
    restarted.action({ ...save, rolePreferences: { worker: 'studio' } }),
    /different action/,
  )
  await restarted.action({ ...action(order, 2), rolePreferences: {} })
  await restarted.action(save)
  assert.deepEqual(db.load()[0].accountRecommendations, { revision: 3, order })
  assert.equal(db.history(p).length, 3)
})

test('only approved IDs can be preferred and old clients cannot revive removed or renamed preferences', async (t) => {
  const { db, boot, action } = fixture(t)
  const c = boot()
  for (const rolePreferences of [
    null,
    [],
    1,
    'studio',
    { other: 'studio' },
    { lead: {} },
    { worker: 'default' },
    { worker: 'Studio' },
    { lead: '' },
  ]) {
    await assert.rejects(c.action({ ...action([studio]), rolePreferences }), /role preference/)
  }
  const [p] = c.projects
  assert.equal(p.accountRecommendations, undefined)
  assert.equal(db.history(p).length, 0)
  const order = [studio, primary]
  const rolePreferences = { lead: 'studio', worker: 'default' }
  const save = { ...action(order), rolePreferences }
  p.calls['action:' + save.key] = { profileRequest: requestDigest(save) }
  await assert.rejects(c.action(save), /different action/)
  await c.action({ ...save, key: id() })
  await c.action(action([primary, studio], 1))
  assert.deepEqual(p.accountRecommendations.rolePreferences, rolePreferences)
  const renamed = { ...studio, name: 'Other' }
  c.client.accounts = () => [primary, renamed]
  await assert.rejects(c.action({ ...action(order, 2), rolePreferences }), /renamed/)
  await c.action(action([primary, renamed], 2))
  assert.deepEqual(p.accountRecommendations.rolePreferences, { worker: 'default' })
  await c.action(action([renamed], 3))
  assert.deepEqual(p.accountRecommendations, { revision: 4, order: [renamed] })
})
