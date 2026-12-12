import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

function fixture(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = makeProject('Accounts', temporaryRepository(t), 'main')
  project.model = 'Alpha'
  project.effort = 'high'
  store.save(project)
  function client(model, effort, quota) {
    return Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      accountDefault: model,
      models: [{ id: model, name: model, efforts: [effort], defaultEffort: effort }],
      calls: [],
      async rpc(method, params) {
        this.calls.push([method, params])
        if (method === 'account/rateLimits/read') return { rateLimits: { primary: { usedPercent: quota } } }
        if (method === 'thread/start') return { thread: { id: 'same' } }
        if (method === 'turn/start') return { turn: { id: 'same' } }
        return {}
      },
    })
  }
  const a = client('Alpha', 'high', 12)
  const b = client('Beta', 'medium', 73)
  const pool = new CodexPool([
    { id: 'default', name: 'Default', client: a },
    { id: 'work', name: 'Work', client: b },
  ])
  function open(connection, changed) {
    const c = new Coordinator(store, connection, changed, {
      observeCheckout: () => ({ dirty: false, branch: 'main' }),
    })
    return {
      c,
      p: c.projects[0],
      act: (type, fields) => c.action({ project: project.id, key: id(), type, ...fields }),
    }
  }
  return { a, b, pool, open, ...open(pool) }
}

test('a failed refresh publishes the withdrawn catalogs to every workspace view', async (t) => {
  const { a, b, pool, open } = fixture(t)
  const seen = []
  const { c, act } = open(pool, () => seen.push(c.snapshot().accounts))
  const pending = Promise.withResolvers()
  a.refreshAccount = b.refreshAccount = () => pending.promise
  const reconnect = act('reconnect')
  const unavailable = (accounts) =>
    accounts.every((item) => item.online && !item.signedIn && !item.models.length)
  assert.ok(unavailable(c.snapshot().accounts))
  pending.reject(new Error('Identity check failed'))
  await assert.rejects(reconnect, /Identity check failed/)
  assert.equal(seen.length, 1)
  assert.ok(unavailable(seen[0]))
  a.refreshAccount = b.refreshAccount = async () => {}
  await act('reconnect')
  assert.ok(seen.at(-1).every((item) => item.signedIn && item.models.length === 1))
})

test('quota actions target only the requested account, even when no pool is configured', async (t) => {
  const { a, b, act, open, p } = fixture(t)
  const before = structuredClone(p)
  const usage = async (fields) => (await act('readQuota', fields)).buckets[0].windows[0].usedPercent
  assert.equal(await usage({ accountId: 'work' }), 73)
  assert.equal(await usage({}), 12)
  b.signedIn = false
  assert.deepEqual(await act('readQuota', { accountId: 'work' }), { status: 'signedOut' })
  b.emit('offline', 'Work offline')
  assert.deepEqual(await act('readQuota', { accountId: 'work' }), { status: 'offline' })
  for (const accountId of ['missing', '', false, null, {}, ['work']])
    assert.deepEqual(await act('readQuota', { accountId }), { status: 'unavailable' })
  assert.deepEqual(await open(a).act('readQuota', { accountId: 'work' }), { status: 'unavailable' })
  assert.deepEqual(a.calls, [['account/rateLimits/read', undefined]])
  assert.deepEqual(b.calls, a.calls)
  assert.deepEqual(p, before)
})

test('a removed account queues its work and reconnect uses its own model and effort exactly once', async (t) => {
  const { a, b, pool, act, open } = fixture(t)
  const worker = await act('worker', { name: 'Mira', role: 'Engineer', accountId: 'work' })
  const offline = open(a)
  await assert.rejects(
    offline.act('task', { worker, title: 'Wrong selection', accountId: 'default' }),
    /account/,
  )
  await offline.act('task', { worker, title: 'Review' })
  await flush()
  assert.equal(offline.p.tasks[0].status, 'queued')
  assert.equal(offline.p.workers[0].run, undefined)
  assert.equal(a.calls.length, 0)
  const { c, p } = open(pool)
  b.emit('ready')
  b.emit('ready')
  await flush()
  const settings = { model: 'Beta', effort: 'medium' }
  const starts = b.calls.filter(([method]) => method === 'turn/start')
  assert.equal(starts.length, 1)
  const [, params] = starts[0]
  assert.equal(params.model, settings.model)
  assert.equal(params.effort, settings.effort)
  assert.equal(params.accountId, undefined)
  assert.deepEqual(p.workers[0].run.settings, settings)
  assert.equal(p.tasks[0].attempts[0].accountId, 'work')
  assert.equal(a.calls.length, 0)
  b.models.push(...a.models)
  const snapshot = c.snapshot().projects[0]
  assert.deepEqual(snapshot.workers[0].nextSettings, { model: 'Alpha', effort: 'high' })
  assert.deepEqual(snapshot.tasks[0].attempts[0].settings, settings)
})
