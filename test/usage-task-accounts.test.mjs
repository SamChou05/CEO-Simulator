import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

const {
  outputFiles: [bundle],
} = await build({
  entryPoints: [fileURLToPath(new URL('../src/usage/taskAccounts.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { crossAccountTasks, taskReadings, attemptLabels } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.contents).toString('base64')
)

function connection(model, effort) {
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    accountDefault: model,
    models: [{ id: model, efforts: [effort], defaultEffort: effort }],
    async rpc(method) {
      if (method === 'thread/start') return { thread: { id: 'same', status: { type: 'idle' } } }
      if (method === 'thread/name/set') return {}
      if (method === 'turn/start') return { turn: { id: 'same-turn' } }
      throw Error('Unexpected RPC ' + method)
    },
    tokens(totalTokens) {
      client.emit('event', {
        method: 'thread/tokenUsage/updated',
        params: {
          threadId: 'same',
          turnId: 'same-turn',
          tokenUsage: { total: { totalTokens }, last: { totalTokens } },
        },
      })
    },
  })
  return client
}

test('Coordinator keeps the original Default and Studio attempts together across a dropped connection and reassignment', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const seed = makeProject('Usage', '/fixture', 'main')
  store.save(seed)
  const a = connection('Alpha', 'medium'),
    b = connection('Beta', 'high')
  const pool = new CodexPool([
    { id: 'default', name: 'Default', client: a },
    { id: 'studio', name: 'Studio', client: b },
  ])
  const c = new Coordinator(store, pool, undefined, { observeCheckout: () => ({ dirty: false }) })
  // Skip the filesystem checkout check. Still use the pool's real thread IDs.
  c.bind = async (_p, w) => {
    w.codex = (await c.transport(w).rpc('thread/start', {})).thread.id
  }
  const act = async (type, fields) => {
    const result = await c.action({ type, project: seed.id, key: id(), ...fields })
    await flush()
    return result
  }
  const old = await act('worker', { name: 'Ada', role: 'Builder' })
  const next = await act('worker', { name: 'Ben', role: 'QA', accountId: 'studio' })
  const task = await act('task', { worker: old, title: 'Review' })
  a.tokens(24)
  a.emit('offline', 'Lost connection')
  await act('reassign', { id: task, worker: next })
  b.tokens(27)
  const [project] = c.projects
  const target = project.workers.find((w) => w.id === next)
  await c.finish(project, target, { id: target.run.turn, status: 'completed' })
  const {
    accounts,
    projects: [p],
  } = c.snapshot()
  const before = structuredClone(p)
  const groups = crossAccountTasks(p)
  assert.equal(groups.length, 1)
  const [group] = groups
  assert.equal(group.task.id, task)
  assert.equal(group.task.worker, next)
  assert.deepEqual(
    group.rows.map((r) => [
      r.accountId,
      r.attempt.worker,
      r.attempt.status,
      r.attempt.settings.model,
      r.attempt.meter.tokens,
    ]),
    [
      ['default', old, 'interrupted', 'Alpha', 24],
      ['studio', next, 'completed', 'Beta', 27],
    ],
  )
  const label = attemptLabels(p.workers, accounts)
  assert.deepEqual(
    group.rows.map((r) => label(r).account),
    ['Default (implicit)', 'Studio'],
  )
  assert.deepEqual(taskReadings(group), { confirmed: 2, tokens: 51, partial: true })
  assert.equal(
    p.usage.workers.reduce((n, w) => n + w.turns, 0),
    2,
  )
  assert.deepEqual(p, before)

  // Reload the same ledger under a different provider at the old Studio ID.
  const replacement = Object.assign(connection('Replacement', 'medium'), {
    provider: 'claude',
    rpc: assert.fail,
  })
  const restarted = new Coordinator(
    store,
    new CodexPool([
      { id: 'default', name: 'Default', client: connection('Alpha', 'medium') },
      { id: 'studio', name: 'Replacement Claude', client: replacement },
    ]),
  ).snapshot()
  const [saved] = restarted.projects
  const [past] = crossAccountTasks(saved)
  const history = attemptLabels(saved.workers, restarted.accounts)
  assert.deepEqual(
    past.rows.map((row) => history(row).account),
    ['Default (implicit)', 'Codex · studio (historical)'],
  )
  assert.deepEqual(taskReadings(past), taskReadings(group))
})

const attempt = (id, accountId, tokens) => ({
  id,
  accountId,
  worker: 'a',
  turn: 'shared',
  status: 'completed',
  meter: { tokens },
  startedAt: 1,
  settings: { model: 'Old' },
})
test('unknown identity, delivery references, unrelated message usage and ambiguous records cannot manufacture account crossings or inflate totals', () => {
  const p = {
    workers: [{ id: 'a', name: 'Current', accountId: 'now' }],
    tasks: [
      { id: 'one', title: 'Same', attempts: [attempt('1', 'A', 5), attempt('2', undefined, 0)] },
      {
        id: 'two',
        title: 'Same',
        attempts: [
          attempt('3', 'A', 7),
          { ...attempt('4', 'B', 8), deferred: ['deferred'] },
          { ...attempt('5', undefined, 9), worker: 'missing' },
          { ...attempt('6', 'A', 77), turn: undefined, status: 'interrupted' },
          attempt('duplicate', 'C', 250),
          attempt('', 'D', 90),
        ],
      },
      { id: 'ambiguous', attempts: [attempt('7', 'A', 11), attempt('8', 'B', 21)] },
      { id: 'ambiguous', attempts: [] },
    ],
    messages: [
      { id: 'one', task: 'one', attempts: [attempt('9', 'B', 1000), attempt('duplicate', 'C', 1000)] },
      { id: 'deferred', attempt: '4' },
    ],
  }
  const groups = crossAccountTasks(p)
  assert.deepEqual(
    groups.map((g) => g.task.id),
    ['two'],
  )
  const [group] = groups
  assert.equal(group.accounts, 2)
  assert.equal(group.skipped, 2)
  assert.deepEqual(
    group.rows.map((r) => r.number),
    [1, 2, 3, 4],
  )
  assert.deepEqual(
    group.rows.map((r) => r.accountId),
    ['A', 'B', undefined, 'A'],
  )
  assert.deepEqual(taskReadings(group), { confirmed: 3, tokens: 24, partial: true })
  const labels = attemptLabels(p.workers, [])
  assert.equal(labels(group.rows[2]).account, 'Account unknown')
  assert.equal(labels(group.rows[0]).account, 'Unavailable · A')
  assert.deepEqual(crossAccountTasks({ ...p, demo: true }), [])
})
test('zero readings are measured, gaps stay partial and unsafe totals stay unknown', () => {
  const meter = (a, b, status = 'completed') =>
    taskReadings(
      crossAccountTasks({
        tasks: [{ id: 't', attempts: [attempt('a', 'A', a), { ...attempt('b', 'B', b), status }] }],
        messages: [],
        workers: [],
      })[0],
    )
  assert.deepEqual(meter(0, 0), { tokens: 0, confirmed: 2, partial: false })
  assert.deepEqual(meter(0, undefined), { tokens: 0, confirmed: 2, partial: true })
  assert.deepEqual(meter(-1, null), { tokens: undefined, confirmed: 2, partial: true })
  assert.equal(meter(Number.MAX_SAFE_INTEGER, 1).tokens, undefined)
  assert.equal(meter(2, 4, 'working').partial, true)
  assert.equal(meter(2, 4, 'interrupted').partial, true)
})
