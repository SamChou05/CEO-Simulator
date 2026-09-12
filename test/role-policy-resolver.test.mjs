import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { projectDefaults } from '../server/project-defaults.mjs'
import { makeProject, Store } from '../server/store.mjs'
import { addWorker } from '../server/thread-lifecycle.mjs'
import { resolveTurnPlan, resolveTurnSettings } from '../server/turn-settings.mjs'
import { newWorker } from '../server/worker-profiles.mjs'
import { workerPayload } from '../src/teams/create.mjs'
import { exportPreset, importPreset } from '../src/teams/transfer.mjs'

const model = (efforts, defaultEffort = 'xhigh', id = 'Alpha') => ({ id, efforts, defaultEffort })
const catalog = (...models) => ({ models, defaultModel: models[0]?.id })
const alpha = model(['xhigh', 'high', 'low', 'medium'])
const primary = catalog(alpha)
const policy = { effortPolicy: 'medium', effort: 'high' }

function expectSettings(project, worker, snapshot, expected) {
  const plan = resolveTurnPlan(project, worker, snapshot)
  assert.equal(plan.hold, undefined, plan.hold)
  assert.deepEqual(plan.settings, expected)
  assert.deepEqual(resolveTurnSettings(project, worker, snapshot), expected)
}

function expectHold(worker, snapshot, reason) {
  const plan = resolveTurnPlan(policy, worker, snapshot)
  assert.ok(typeof plan.hold === 'string' && plan.hold.trim(), reason)
  assert.equal(plan.settings.effort, undefined, reason)
  assert.deepEqual(resolveTurnSettings(policy, worker, snapshot), plan.settings, reason)
}

test('absent and off preserve model defaults, project and explicit overrides, and unknown catalogs', () => {
  for (const p of [{}, { effortPolicy: 'off' }]) {
    expectSettings(p, {}, undefined, {})
    expectSettings(p, {}, primary, { model: 'Alpha', effort: 'xhigh' })
    expectSettings({ ...p, effort: 'low' }, { lead: true }, primary, { model: 'Alpha', effort: 'low' })
    expectSettings({ ...p, effort: 'high' }, { effort: 'xhigh' }, primary, {
      model: 'Alpha',
      effort: 'xhigh',
    })
    expectSettings(p, { model: 'legacy', effort: 'low' }, undefined, { model: 'legacy', effort: 'low' })
    expectSettings(p, { effort: 'high' }, catalog(model(['low'], 'low')), { model: 'Alpha', effort: 'low' })
    expectSettings({ ...p, model: 'Alpha' }, { accountId: 'removed' }, primary, {})
  }
})

test('only an actual lead receives the highest known level regardless of catalog order', () => {
  for (const [highest, ...lower] of [['xhigh'], ['max', 'xhigh'], ['ultra', 'xhigh', 'max']]) {
    const efforts = Object.freeze(['low', highest, 'medium', ...lower, 'future-level', 'high'])
    const snapshot = catalog(model(efforts, 'low'))
    expectSettings(policy, { lead: true, effort: 'medium' }, snapshot, { model: 'Alpha', effort: highest })
    expectSettings(policy, { role: 'Captain', effort: highest }, snapshot, {
      model: 'Alpha',
      effort: 'medium',
    })
  }
  expectSettings(policy, { lead: true }, catalog(model(['low'], 'low')), { model: 'Alpha', effort: 'low' })
  expectHold({ lead: true }, catalog(model(['future-level'], 'future-level')), 'unknown lead levels')
})

test('workers use an allowed selection, then the policy, then the only supported alternative', () => {
  for (const effortPolicy of ['medium', 'high']) {
    const other = effortPolicy === 'medium' ? 'high' : 'medium'
    const p = { effortPolicy, effort: other }
    for (const effort of [undefined, '', 'low', 'xhigh', 'max', 'ultra', 'future-level']) {
      expectSettings(p, { effort }, primary, { model: 'Alpha', effort: effortPolicy })
    }
    expectSettings(p, { effort: other }, primary, { model: 'Alpha', effort: other })
    const limited = catalog(model(['xhigh', other]))
    expectSettings(p, { effort: effortPolicy }, limited, { model: 'Alpha', effort: other })
    expectSettings(p, {}, limited, { model: 'Alpha', effort: other })
  }
  for (const efforts of [['low'], ['xhigh', 'ultra'], ['future-level', 'low']]) {
    expectHold({}, catalog(model(efforts, efforts[0])), 'provider default outside the ceiling')
    expectHold(
      { effort: 'high' },
      catalog(model(efforts, 'high')),
      'unsupported default must not authorize high',
    )
  }
})

test('resolution stays on the selected account and model, including shared model IDs', () => {
  const beta = model(['high', 'ultra'], 'ultra', 'Beta')
  const studio = { id: 'studio', ...catalog(beta, model(['high', 'max'], 'max')) }
  const snapshot = { ...primary, accounts: [{ id: 'default', ...primary }, studio] }
  const worker = { accountId: studio.id }
  expectSettings(policy, worker, snapshot, { model: 'Beta', effort: 'high' })
  expectSettings({ ...policy, model: 'Alpha' }, worker, snapshot, { model: 'Alpha', effort: 'high' })
  expectSettings({ ...policy, model: 'Alpha' }, { ...worker, model: 'Beta', lead: true }, snapshot, {
    model: 'Beta',
    effort: 'ultra',
  })
  expectSettings(policy, { ...worker, model: 'Alpha', lead: true }, snapshot, {
    model: 'Alpha',
    effort: 'max',
  })
  expectSettings(policy, { accountId: 'default', lead: true }, snapshot, { model: 'Alpha', effort: 'xhigh' })
  const delegate = newWorker(
    { ...policy, workers: [] },
    { name: 'Kai', role: 'Docs' },
    { ...studio, accountId: studio.id },
    { accountId: studio.id },
  )
  expectSettings(policy, delegate, snapshot, { model: 'Beta', effort: 'high' })
  const managed = { ...policy, leadModel: 'Beta', workerModel: 'Alpha' }
  expectSettings(managed, delegate, snapshot, { model: 'Alpha', effort: 'high' })
  expectSettings(managed, { ...delegate, lead: true }, snapshot, { model: 'Beta', effort: 'ultra' })
  expectSettings({ ...managed, effortPolicy: 'off' }, delegate, snapshot, { model: 'Beta', effort: 'high' })
  assert.equal(delegate.accountId, studio.id)
  for (const lead of [false, true]) {
    const selected = { ...worker, lead }
    expectHold(selected, primary, 'no secondary catalogs')
    expectHold(selected, { ...primary, accounts: [{ id: 'other', ...primary }] }, 'missing account')
    expectHold(selected, { ...primary, accounts: [studio, studio] }, 'ambiguous account')
    expectHold(selected, { ...primary, accounts: [{ id: 'studio' }] }, 'account without models')
    expectHold({ ...selected, model: 'removed' }, snapshot, 'removed explicit model')
    expectHold(
      selected,
      { ...primary, accounts: [{ ...studio, models: [beta, beta] }] },
      'ambiguous account model',
    )
  }
})

test('a stale or ambiguous account cannot supply effort from cached levels', () => {
  for (const accountId of [null, '', '  ']) expectHold({ accountId }, primary, 'Invalid account')
  const main = { id: 'default', ...primary }
  const studio = { id: 'studio', ...primary }
  for (const status of [{ online: false }, { signedIn: false }]) {
    expectHold({}, { ...primary, ...status }, 'disconnected single account')
    expectHold(
      { accountId: 'studio', lead: true },
      { ...primary, accounts: [main, { ...studio, ...status }] },
      'disconnected lead account',
    )
  }
  expectHold({}, { ...primary, accounts: [studio] }, 'default account missing from pool')
  expectHold({ accountId: 'default' }, { ...primary, accounts: [main, main] }, 'duplicate default account')
})

test('unknown models and missing effort lists hold both roles instead of inheriting a default', () => {
  for (const lead of [false, true]) {
    const worker = { lead, effort: 'high' }
    expectHold(worker, undefined, 'no catalog')
    expectHold(worker, { models: [alpha] }, 'no selected model')
    expectHold(worker, { defaultModel: 'Alpha', models: [] }, 'empty catalog')
    expectHold(worker, catalog(alpha, alpha), 'ambiguous model')
    expectHold({ ...worker, model: 'unknown' }, primary, 'unknown worker model')
    for (const efforts of [undefined, [], 'medium,high'])
      expectHold(worker, catalog(model(efforts, 'high')), 'no supported efforts')
  }
})

test('recomputing next settings after a leadership change leaves a running turn and another project untouched', () => {
  const settings = Object.freeze({ model: 'Alpha', effort: 'xhigh' })
  const current = Object.freeze({ turn: 'active', settings })
  const worker = Object.freeze({ lead: false, run: current, effort: 'xhigh' })
  expectSettings(policy, worker, primary, { model: 'Alpha', effort: 'medium' })
  expectSettings({ effortPolicy: 'high' }, worker, primary, { model: 'Alpha', effort: 'high' })
  expectSettings(policy, { ...worker, lead: true }, primary, settings)
  expectSettings({}, worker, primary, settings)
  assert.deepEqual(worker.run.settings, { model: 'Alpha', effort: 'xhigh' })
})

test('thread imports and portable presets keep their saved override without exceeding the policy', async (t) => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'relay-role-policy-')))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const store = new Store(':memory:')
  t.after(() => store.close())
  store.save({ ...makeProject('Fixture', cwd, 'main'), ...policy })
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    models: primary.models,
    accountDefault: primary.defaultModel,
    async rpc(method, { threadId }) {
      assert.equal(method, 'thread/read')
      return { thread: { id: threadId, cwd, status: { type: 'idle' } } }
    },
    async history() {
      return []
    },
  })
  const coordinator = new Coordinator(store, client)
  const [p] = coordinator.projects
  const member = {
    name: 'Rae',
    role: 'Review',
    skin: 1,
    lead: false,
    instructions: '',
    isolated: false,
    model: 'Alpha',
    effort: 'xhigh',
  }
  const raw = exportPreset({ id: 'source', kind: 'role', name: 'Review', members: [member] })
  const { preset } = importPreset(raw, [], 'role')
  await addWorker(coordinator, p, {
    type: 'worker',
    key: 'templated',
    ...workerPayload(preset.members[0], p),
  })
  await addWorker(coordinator, p, {
    type: 'worker',
    key: 'imported',
    name: 'Lee',
    role: 'Testing',
    importId: 'fixture-thread',
    effort: 'xhigh',
  })
  assert.ok(p.workers[1].imported)
  for (const worker of p.workers) {
    expectSettings(p, worker, coordinator.modelCatalog(), { model: 'Alpha', effort: 'medium' })
    assert.equal(worker.effort, 'xhigh')
  }
  client.models = [...client.models, model(['low', 'high'], 'low', 'Beta')]
  await coordinator.action({
    type: 'limits',
    project: p.id,
    key: 'models',
    expectedDefaults: projectDefaults(p),
    workerLimit: 0,
    workerModel: 'Beta',
  })
  expectSettings(p, p.workers[0], coordinator.modelCatalog(), { model: 'Alpha', effort: 'medium' })
  expectSettings(p, p.workers[1], coordinator.modelCatalog(), { model: 'Beta', effort: 'high' })
  const inherited = { ...member, name: 'Mo', model: '', effort: 'high' }
  await addWorker(coordinator, p, { type: 'worker', key: 'inherited', ...workerPayload(inherited, p) })
  assert.equal(p.workers[2].model, '')
  expectSettings(p, p.workers[2], coordinator.modelCatalog(), { model: 'Beta', effort: 'high' })
  assert.throws(
    () => newWorker(p, { name: 'Lee 2', role: 'Docs', effort: 'medium' }, coordinator.modelCatalog()),
    /supported reasoning effort/,
  )
})
