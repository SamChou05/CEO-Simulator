import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { projectDefaults } from '../server/project-defaults.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function fixture(t, prepareWorktree) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Profiles', '/fixture', 'main')
  db.save(p)
  const client = Object.assign(new EventEmitter(), {
    accountDefault: 'First',
    models: [
      { id: 'First', efforts: ['low'] },
      { id: 'Project', efforts: ['high'] },
    ],
  })
  const c = new Coordinator(db, client, undefined, { prepareWorktree })
  const act = (type, data) => c.action({ type, key: id(), project: p.id, ...data })
  const limits = (data) => act('limits', { workerLimit: 3, ...data })
  const worker = (data) => act('worker', { role: 'Review', ...data })
  return { c, client, act, limits, worker, saved: () => db.load()[0] }
}

test('worker effort inherits the project but clearing the project model uses the current account', async (t) => {
  const { client, limits, worker, saved } = fixture(t)
  await limits({ model: 'Project', effort: 'high' })
  client.models = [client.models[1], { id: 'Second', efforts: ['medium'] }]
  client.accountDefault = 'Second'
  await assert.rejects(worker({ name: 'Reviewer', effort: 'medium' }), /supported reasoning effort/)
  await worker({ name: 'Reviewer', effort: 'high' })
  await assert.rejects(limits({ model: '', effort: 'high' }), /supported reasoning effort/)
  assert.equal(saved().model, 'Project')
  await limits({ model: '', effort: 'medium' })
  await worker({ name: 'Next', effort: 'medium' })
  assert.deepEqual(
    saved().workers.map((w) => [w.model, w.effort]),
    [
      ['', 'high'],
      ['', 'medium'],
    ],
  )
})

test('unlisted settings survive unchanged edits but cannot register a newly prepared worker', async (t) => {
  const prepared = Promise.withResolvers()
  const started = Promise.withResolvers()
  const { client, act, limits, worker, saved } = fixture(t, () => {
    started.resolve()
    return prepared.promise
  })
  const profile = { model: 'First', effort: 'low' }
  await limits(profile)
  const key = await worker({ name: 'Original', ...profile })
  const pending = worker({ name: 'Pending', isolated: true, ...profile })
  await started.promise
  client.models = [client.models[1]]
  client.accountDefault = 'Project'
  prepared.resolve({ cwd: '/fixture/pending', branch: 'codex/pending' })
  await assert.rejects(pending, /current Codex account/)
  await limits({ workerLimit: 4 })
  const edit = { id: key, name: 'Original', role: 'Design' }
  await act('editWorker', edit)
  await assert.rejects(act('editWorker', { ...edit, effort: 'high' }), /supported reasoning effort/)
  const project = saved()
  assert.equal(project.model, 'First')
  assert.equal(project.effort, 'low')
  assert.deepEqual(
    project.workers.map((w) => [w.role, w.model, w.effort]),
    [['Design', 'First', 'low']],
  )
})

test('the recipient choice is explicit, validated and preserved on unrelated profile updates', async (t) => {
  const { act, worker, saved } = fixture(t)
  const first = await worker({ name: 'First' })
  const id = await worker({ name: 'Rin', receiveDelegation: false })
  assert.deepEqual(
    saved().workers.map((w) => w.receiveDelegation),
    [true, false],
  )
  for (const receiveDelegation of ['false', 0, null]) {
    await assert.rejects(worker({ name: 'Invalid', receiveDelegation }), /assignments from the lead/)
  }
  const edit = { id, name: 'Rin', role: 'Engineer' }
  await act('editWorker', { ...edit, lead: true })
  await act('editWorker', { id: first, name: 'First', role: 'Owner', lead: true })
  await assert.rejects(
    act('editWorker', { ...edit, receiveDelegation: true, expectedReceiveDelegation: true }),
    /delegation setting changed/,
  )
  assert.equal(saved().workers[1].receiveDelegation, false)
  assert.equal(saved().workers[1].lead, false)
  await act('editWorker', { ...edit, receiveDelegation: true, expectedReceiveDelegation: false })
  assert.equal(saved().workers[1].receiveDelegation, true)
})

test('a delayed rename cannot undo an opt-out, including when an older editor omits the setting', async (t) => {
  for (const explicit of [true, false]) {
    const { c, client, act, worker, saved } = fixture(t)
    const id = await worker({ name: 'Rin' })
    c.projects[0].workers[0].codex = 'thread'
    const renamed = Promise.withResolvers()
    const started = Promise.withResolvers()
    client.rpc = async (method) => {
      assert.equal(method, 'thread/name/set')
      started.resolve()
      return renamed.promise
    }
    const pending = act('editWorker', {
      id,
      name: 'Rin 2',
      role: 'Engineer',
      ...(explicit && { receiveDelegation: true, expectedReceiveDelegation: true }),
    })
    await started.promise
    await act('editWorker', {
      id,
      name: 'Rin',
      role: 'Review',
      receiveDelegation: false,
      expectedReceiveDelegation: true,
    })
    renamed.resolve({})
    if (explicit) await assert.rejects(pending, /delegation setting changed/)
    else await pending
    assert.equal(saved().workers[0].receiveDelegation, false)
  }
})

test('saving defaults requires the reviewed project settings even when another tab changes only one field', async (t) => {
  const { saved, limits, worker } = fixture(t)
  await limits({ model: 'First', effort: 'low', defaultReview: true, isolated: true })
  const reviewed = projectDefaults(saved())
  await worker({ name: 'Other progress', isolated: false })
  const key = id()
  const save = { key, expectedDefaults: reviewed, workerLimit: 8, model: 'Project', effort: 'high' }
  await limits(save)
  const updated = projectDefaults(saved())
  assert.deepEqual(updated, { ...reviewed, workerLimit: 8, model: 'Project', effort: 'high' })
  await limits({ workerLimit: 1, expectedDefaults: updated })
  await limits(save)
  assert.equal(saved().workerLimit, 1)
  const current = projectDefaults(saved())
  for (const stale of [
    null,
    {},
    updated,
    { ...current, model: 'First' },
    { ...current, effort: '' },
    { ...current, isolated: false },
    { ...current, defaultReview: false },
  ]) {
    await assert.rejects(limits({ expectedDefaults: stale, workerLimit: 4 }), /defaults changed/)
    assert.deepEqual(projectDefaults(saved()), current)
  }
  await limits({ expectedDefaults: current, workerLimit: 0 })
  assert.equal(saved().workerLimit, 0)
})
