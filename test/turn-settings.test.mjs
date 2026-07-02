import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, Store } from '../server/store.mjs'
import { resolveTurnSettings } from '../server/turn-settings.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const models = [
  { id: 'Alpha', efforts: ['low', 'high'], defaultEffort: 'low' },
  { id: 'Beta', efforts: ['low', 'medium'], defaultEffort: 'medium' },
]

async function workspace(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const client = new EventEmitter()
  client.online = client.signedIn = true
  client.accountDefault = 'Alpha'
  client.models = models
  const turns = []
  client.rpc = async (method, params) => {
    if (method === 'thread/start' || method === 'thread/resume')
      return { thread: { id: params.threadId || id() } }
    if (method === 'turn/start') {
      turns.push(params)
      return { turn: { id: id() } }
    }
    return {}
  }
  const c = new Coordinator(store, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  const project = await c.action({ type: 'open', key: id(), cwd: temporaryRepository(t) })
  const p = c.projects.find((x) => x.id === project)
  const saved = () => store.load().find((x) => x.id === project)
  const act = (type, args) => c.action({ project, key: id(), type, ...args })
  const defaults = (model, effort = '') => act('limits', { model, effort, workerLimit: 0 })
  const add = (effort = '') => act('worker', { name: 'Reader', role: 'Review', effort })
  const finish = () => c.finish(p, p.workers[0], { id: p.workers[0].run.turn, status: 'completed' })
  return { client, turns, c, p, saved, act, defaults, add, finish }
}

test('the same resolver handles worker, project, account and unknown Codex settings', () => {
  const snapshot = { models, defaultModel: 'Alpha' }
  const project = Object.freeze({ model: 'Beta', effort: 'low' })
  const worker = Object.freeze({ model: '', effort: 'high' })
  assert.deepEqual(resolveTurnSettings(project, worker, snapshot), { model: 'Beta', effort: 'medium' })
  assert.deepEqual(resolveTurnSettings(project, {}, snapshot), { model: 'Beta', effort: 'low' })
  assert.deepEqual(resolveTurnSettings(project, { model: 'Alpha', effort: 'high' }, snapshot), {
    model: 'Alpha',
    effort: 'high',
  })
  assert.deepEqual(resolveTurnSettings({}, {}, snapshot), { model: 'Alpha', effort: 'low' })
  assert.deepEqual(resolveTurnSettings({}, {}, undefined), {})
})

test('dispatch snapshots the supported effort before Codex confirms and later defaults affect only new turns', async (t) => {
  const { client, c, p, saved, turns, act, defaults, add, finish } = await workspace(t)
  await defaults('Alpha')
  const worker = await add('high')
  const w = p.workers[0]
  await defaults('Beta')
  assert.equal(w.effort, 'high')
  const expected = { model: 'Beta', effort: 'medium' }
  assert.deepEqual(resolveTurnSettings(p, w, c.snapshot()), expected)
  const gate = Promise.withResolvers()
  const rpc = client.rpc
  client.rpc = async (method, params) => {
    const response = await rpc(method, params)
    if (method === 'turn/start') await gate.promise
    return response
  }
  await act('task', { worker, title: 'First' })
  await flush()
  assert.equal(w.run.turn, undefined)
  assert.equal(turns[0].model, expected.model)
  assert.equal(turns[0].effort, expected.effort)
  assert.equal(turns[0].cwd, p.cwd)
  assert.deepEqual(saved().workers[0].run.settings, expected)
  assert.deepEqual(saved().tasks[0].attempts[0].settings, expected)
  await defaults('Alpha')
  gate.resolve()
  await flush()
  assert.ok(w.run.turn)
  assert.deepEqual(w.run.settings, expected)
  assert.deepEqual(resolveTurnSettings(p, w, c.snapshot()), { model: 'Alpha', effort: 'high' })
  await finish()
  await act('task', { worker, title: 'Second' })
  await flush()
  assert.deepEqual(w.run.settings, { model: 'Alpha', effort: 'high' })
  await finish()
  assert.deepEqual(
    saved().tasks.map((t) => t.attempts[0].settings),
    [expected, { model: 'Alpha', effort: 'high' }],
  )
})

test('a lost confirmation and its retry retain separate settings after the worker is edited', async (t) => {
  const { client, turns, act, add, saved, finish } = await workspace(t)
  const worker = await add('high')
  const rpc = client.rpc
  client.rpc = async (method, params) => {
    const response = await rpc(method, params)
    if (method === 'turn/start') throw new Error('Lost confirmation')
    return response
  }
  const key = await act('task', { worker, title: 'Inspect' })
  await flush()
  assert.equal(saved().tasks[0].status, 'failed')
  client.rpc = rpc
  await act('editWorker', { id: worker, name: 'Reader', role: 'Review', model: 'Beta', effort: 'low' })
  await act('resume', { id: key })
  await flush()
  await finish()
  const attempts = saved().tasks[0].attempts
  assert.deepEqual(
    attempts.map((a) => a.status),
    ['failed', 'completed'],
  )
  assert.deepEqual(
    attempts.map((a) => a.settings),
    turns.map(({ model, effort }) => ({ model, effort })),
  )
  assert.deepEqual(
    attempts.map((a) => a.settings),
    [
      { model: 'Alpha', effort: 'high' },
      { model: 'Beta', effort: 'low' },
    ],
  )
})

test('dedicated delivery records an empty override set when Codex manages both values', async (t) => {
  const { client, turns, act, add, saved, finish } = await workspace(t)
  client.accountDefault = undefined
  client.models = []
  const to = await add()
  await act('message', { to, kind: 'message', text: 'Inspect the report.' })
  await flush()
  assert.equal(turns[0].model, undefined)
  assert.equal(turns[0].effort, undefined)
  assert.deepEqual(saved().workers[0].run.settings, {})
  await finish()
  assert.deepEqual(saved().messages[0].attempts[0].settings, {})
})

test('binding takes no snapshot until dispatch and a failed bind has no fabricated settings', async (t) => {
  const { client, turns, p, saved, act, defaults, add, finish } = await workspace(t)
  await defaults('Alpha')
  const worker = await add('high')
  const rpc = client.rpc
  client.rpc = async (method, params) => {
    if (method === 'thread/start') throw new Error('Cannot bind')
    return rpc(method, params)
  }
  const key = await act('task', { worker, title: 'Check' })
  await flush()
  assert.equal(saved().tasks[0].attempts[0].settings, undefined)
  assert.equal(turns.length, 0)
  const gate = Promise.withResolvers()
  client.rpc = async (method, params) => {
    if (method === 'thread/start') await gate.promise
    return rpc(method, params)
  }
  await act('resume', { id: key })
  assert.equal(p.workers[0].run.settings, undefined)
  await defaults('Beta')
  gate.resolve()
  await flush()
  await finish()
  assert.equal(turns[0].model, 'Beta')
  assert.equal(turns[0].effort, 'medium')
  assert.deepEqual(saved().tasks[0].attempts[1].settings, { model: 'Beta', effort: 'medium' })
})
