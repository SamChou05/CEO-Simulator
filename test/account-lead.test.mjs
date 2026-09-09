import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

function provider(model, effort) {
  const calls = []
  const answers = new Map()
  return Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    accountDefault: model,
    models: [{ id: model, efforts: [effort], defaultEffort: effort }],
    answers,
    sent: (method) => calls.filter((x) => x.method === method).map((x) => x.params),
    answer: (key, result) => answers.set(key, result),
    async rpc(method, params) {
      calls.push({ method, params })
      if (method === 'thread/start' || method === 'thread/resume')
        return { thread: { id: params.threadId ?? id(), status: { type: 'idle' } } }
      if (method === 'turn/start') return { turn: { id: id() } }
      if (method === 'thread/name/set') return {}
      throw new Error('Unexpected method ' + method)
    },
  })
}

function connect(db) {
  const primary = provider('Primary', 'low')
  const studio = provider('Studio', 'high')
  const spare = provider('Spare', 'medium')
  const pool = new CodexPool([
    { id: 'default', client: primary },
    { id: 'studio', client: studio },
    { id: 'spare', client: spare },
  ])
  const c = new Coordinator(db, pool, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  const [p] = c.projects
  async function act(type, data) {
    const result = await c.action({ type, key: id(), project: p.id, ...data })
    await flush()
    return result
  }
  return { p, act, primary, studio, spare, pool }
}

async function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Delegation', temporaryRepository(t), 'main')
  Object.assign(seed, { model: 'Primary', effort: 'low', workerLimit: 4 })
  db.save(seed)
  const f = connect(db)
  const lead = await f.act('worker', { name: 'Lead', role: 'Plan', lead: true, accountId: 'studio' })
  const reviewer = await f.act('worker', { name: 'Reviewer', role: 'Test' })
  const parent = await f.act('task', { worker: lead, title: 'Coordinate the API release' })
  const [{ threadId }] = f.studio.sent('turn/start')
  const turnId = f.p.workers[0].run.turn
  async function delegate(args, callId = id()) {
    const key = id()
    f.studio.emit('request', {
      id: key,
      method: 'item/tool/call',
      params: { threadId, turnId, tool: 'relay_delegate', arguments: args, callId },
    })
    await flush()
    return f.studio.answers.get(key)
  }
  return { ...f, db, delegate, parent, reviewer }
}

const build = { to: 'Builder', goal: 'Implement the API', role: 'Engineer' }
const review = { to: 'Reviewer', goal: 'Review the schema' }

test('a lead shares its account with a new worker while existing recipients keep their own', async (t) => {
  const { p, pool, primary, studio, spare, db, delegate, parent, reviewer } = await fixture(t)
  const callId = id()
  const result = await delegate(build, callId)
  assert.equal(result.success, true)
  assert.deepEqual(await delegate(build, callId), result)
  assert.equal((await delegate({ ...build, accountId: 'spare' }, callId)).success, false)
  assert.equal((await delegate(review)).success, true)
  assert.equal(p.workers.length, 3)
  const [, existing, child] = p.workers
  assert.equal(existing.id, reviewer)
  assert.equal(existing.accountId ?? 'default', 'default')
  assert.equal(pool.accountOf(existing.codex), 'default')
  assert.equal(child.accountId, 'studio')
  assert.equal(pool.accountOf(child.codex), 'studio')
  const delegated = p.tasks.filter((task) => task.parent === parent)
  assert.deepEqual(
    delegated.map((task) => task.worker),
    [child.id, reviewer],
  )
  assert.equal(delegated[0].attempts[0].accountId, 'studio')
  assert.equal(delegated[1].attempts[0].accountId ?? 'default', 'default')
  const settings = ({ input, model, effort }) => [input[0].text, model, effort]
  assert.deepEqual(primary.sent('turn/start').map(settings), [[review.goal, 'Primary', 'low']])
  const turns = studio.sent('turn/start')
  assert.equal(turns.length, 2)
  assert.deepEqual(settings(turns[1]), [build.goal, 'Studio', 'high'])
  assert.equal(studio.sent('thread/start')[1].model, 'Studio')
  assert.deepEqual(spare.sent('thread/start'), [])

  studio.emit('event', {
    method: 'turn/completed',
    params: { threadId: turns[1].threadId, turn: { id: child.run.turn, status: 'completed' } },
  })
  await flush()
  const cold = connect(db)
  assert.equal(cold.p.workers[2].accountId, 'studio')
  await cold.act('task', { worker: child.id, title: 'Check compatibility' })
  assert.deepEqual(
    cold.studio.sent('thread/resume').map((r) => r.threadId),
    [turns[1].threadId],
  )
  assert.deepEqual(cold.studio.sent('turn/start').map(settings), [['Check compatibility', 'Studio', 'high']])
  assert.deepEqual(cold.primary.sent('turn/start'), [])
  assert.deepEqual(cold.spare.sent('turn/start'), [])
})

test('delegation tools cannot select a third account or replace an existing binding', async (t) => {
  const { p, db, primary, studio, spare, delegate } = await fixture(t)
  for (const request of [build, review]) {
    const result = await delegate({ ...request, accountId: 'spare' })
    assert.equal(result.success, false)
    assert.match(result.contentItems[0].text, /Unknown relay_delegate field/)
  }
  assert.equal(p.tasks.length, 1)
  assert.deepEqual(
    db.load()[0].workers.map((w) => w.accountId ?? 'default'),
    ['studio', 'default'],
  )
  assert.equal(studio.sent('thread/start').length, 1)
  assert.deepEqual(primary.sent('thread/start'), [])
  assert.deepEqual(spare.sent('thread/start'), [])
})
