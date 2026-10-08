import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { resolveTurnPlan, roleModelChoices } from '../server/turn-settings.mjs'
import { workerAccount } from '../server/worker-profiles.mjs'

const settings = { model: 'claude-sonnet-4-6', effort: 'medium' }
const fields = {
  name: 'Writer',
  role: 'Editor',
  accountId: 'text',
  lead: false,
  receiveDelegation: false,
  ...settings,
}
const profile = {
  id: 'text',
  provider: 'claude',
  online: true,
  signedIn: true,
  models: [{ id: settings.model, efforts: [settings.effort], defaultEffort: settings.effort }],
}

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const first = makeProject('First', '/fixture', 'main')
  const second = makeProject('Second', '/second', 'main')
  db.save(first)
  db.save(second)
  const binding = {
    ...settings,
    accountId: 'text',
    cwd: '/private/empty',
    threadId: null,
    status: 'signed-in',
    version: '2.1.169',
    busy: false,
    retired: false,
  }
  const unexpected = []
  const text = { ...structuredClone(profile), claudeBinding: () => binding }
  const primary = {
    id: 'default',
    provider: 'codex',
    online: true,
    signedIn: true,
    models: [{ id: 'codex-main', efforts: ['high'] }],
  }
  const client = Object.assign(new EventEmitter(), {
    forAccount: (account) => (account === 'text' ? text : primary),
    accountOf: () => 'text',
    accounts: () => [primary, text],
    rpc: async (method) => unexpected.push(method),
  })
  const c = new Coordinator(db, client, undefined, {
    prepareWorktree: async () => unexpected.push('worktree'),
  })
  // Emulate the pool's provider-tagged scoped catalog without creating a real client.
  c.modelCatalog = (worker) =>
    worker ? { ...c.transport(worker), accountId: worker.accountId } : { accounts: client.accounts() }
  const act = (type, args, project = first.id) => c.action({ type, key: id(), project, ...args })
  const create = (patch = {}, project) => act('worker', { ...fields, ...patch }, project)
  t.after(() => assert.deepEqual(unexpected, []))
  return { db, c, act, create, text, binding, second }
}

test('an unused Claude account creates one durable fixed worker across projects without thread RPCs', async (t) => {
  const { db, c, act, create, text, second } = fixture(t)
  const key = id()
  assert.equal(await create({ key }), key)
  assert.equal(await create({ key }), key)
  const [w] = db.load().flatMap((p) => p.workers)
  assert.equal(w.provider, 'claude')
  assert.equal(w.accountId, fields.accountId)
  assert.deepEqual([w.lead, w.receiveDelegation], [false, false])
  assert.doesNotMatch(JSON.stringify(db.load()), /private\/empty|signed-in/)
  assert.equal(workerAccount(c, w), 'text')
  await assert.rejects(create({ name: 'Another' }))
  await assert.rejects(create({}, second.id))
  await assert.rejects(act('editWorker', { id: key, name: 'Rename', role: 'Editor' }))
  await assert.rejects(act('worker', { fork: key, name: 'Fork', role: 'Editor' }))
  await assert.rejects(act('archive', { id: key }))
  assert.deepEqual(
    db.load().flatMap((p) => p.workers),
    [w],
  )
  // The same configured account ID cannot transform an old Codex profile into Claude or vice versa.
  assert.throws(() => workerAccount(c, { accountId: 'text' }))
  text.provider = 'codex'
  assert.throws(() => workerAccount(c, w))
  assert.equal(workerAccount(c, { accountId: 'text' }), 'text')
})

test('Claude creation rejects implicit settings, expanded authority, unavailable or claimed bindings before setup', async (t) => {
  const { create, binding, text, db, c } = fixture(t)
  for (const patch of [
    { model: '' },
    { model: 'codex-main' },
    { effort: undefined },
    { effort: 'high' },
    { lead: true },
    { receiveDelegation: undefined },
    { receiveDelegation: true },
    { provider: 'codex' },
    { isolated: true },
    { importId: 'thread' },
    { fork: 'worker' },
  ])
    await assert.rejects(create(patch), undefined, JSON.stringify(patch))
  for (const patch of [
    { accountId: 'other' },
    { threadId: 'occupied' },
    { threadId: undefined },
    { busy: true },
    { retired: true },
    { status: 'signed-out' },
    { version: '2.1.168' },
    { cwd: '' },
    { model: 'other' },
    { effort: 'high' },
  ]) {
    text.claudeBinding = () => ({ ...binding, ...patch })
    await assert.rejects(create(), undefined, JSON.stringify(patch))
  }
  for (const effort of ['low', 'xhigh', 'max']) {
    const prior = text.models
    text.models = [{ id: settings.model, efforts: [effort] }]
    text.claudeBinding = () => ({ ...binding, effort })
    await assert.rejects(create({ effort }))
    text.models = prior
  }
  text.claudeBinding = () => binding
  for (const p of c.projects) p.effortPolicy = 'medium'
  await assert.rejects(create())
  for (const p of c.projects) delete p.effortPolicy
  text.claudeBinding = () => undefined
  await assert.rejects(create())
  assert.ok(db.load().every((p) => !p.workers.length && !Object.keys(p.calls).length))
})

test('Claude selection never falls back to Codex settings or another profile', () => {
  const worker = { ...fields, provider: 'claude' }
  const project = { model: 'codex-main', effort: 'high', effortPolicy: 'off', workerModel: 'codex-worker' }
  const snapshot = {
    accounts: [{ id: 'default', provider: 'codex', models: [{ id: 'codex-main' }] }, profile],
  }
  assert.deepEqual(roleModelChoices(snapshot), ['codex-main'])
  assert.deepEqual(resolveTurnPlan(project, worker, snapshot), { settings })
  for (const effortPolicy of ['medium', 'high']) {
    const plan = resolveTurnPlan({ ...project, effortPolicy }, worker, snapshot)
    assert.ok(plan.hold)
    assert.deepEqual(plan.settings, {})
  }
  for (const effort of ['low', 'high', 'xhigh', 'max']) {
    const plan = resolveTurnPlan(
      project,
      { ...worker, effort },
      { accounts: [{ ...profile, models: [{ id: settings.model, efforts: [effort] }] }] },
    )
    if (effort === 'high') assert.deepEqual(plan, { settings: { ...settings, effort } })
    else assert.ok(plan.hold)
  }
  assert.deepEqual(resolveTurnPlan({}, worker, { ...profile, accountId: 'text' }), { settings })
  for (const [patch, accounts] of [
    [{ provider: undefined }],
    [{ effort: '' }],
    [{ model: '' }],
    [{ effort: 'high' }],
    [{ lead: true }],
    [{ receiveDelegation: true }],
    [{}, []],
    [{}, [profile, profile]],
    [{}, [{ ...profile, provider: 'codex' }]],
    [{}, [{ ...profile, models: [] }]],
    [{}, [{ ...profile, online: false }]],
    [{}, [{ ...profile, signedIn: false }]],
  ]) {
    const plan = resolveTurnPlan(
      project,
      { ...worker, ...patch },
      { accounts: accounts ?? snapshot.accounts },
    )
    assert.ok(plan.hold)
    assert.deepEqual(plan.settings, {})
  }
})
