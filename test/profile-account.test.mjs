import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { CodexPool } from '../server/accounts/pool.mjs'
import { conversation } from '../server/conversation.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { requestDigest } from '../server/request-digest.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const text = 'Source reply'
const forkPoint = { item: 'reply', digest: createHash('sha256').update(JSON.stringify(text)).digest('hex') }
const history = [
  {
    id: 'turn',
    itemsView: 'full',
    status: 'completed',
    completedAt: 123,
    items: [{ type: 'agentMessage', phase: 'final_answer', id: forkPoint.item, text }],
  },
]

// Both accounts deliberately use the same native thread ID. Only a scoped
// start and properly qualified subsequent requests can keep them separate.
function fixture(t, prepareWorktree) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const cwd = temporaryRepository(t)
  const project = makeProject('Accounts', cwd, 'main')
  project.model = 'Primary'
  db.save(project)
  const meta = { cwd, historyMode: 'paginated', status: { type: 'idle' } }
  const source = { ...meta, id: 'same' }
  const child = { ...meta, id: 'child', forkedFromId: 'same' }
  function provider(model, effort) {
    const calls = []
    return Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      calls,
      turns: structuredClone(history),
      accountDefault: model,
      models: [{ id: model, efforts: [effort], defaultEffort: effort }],
      async rpc(method, params) {
        calls.push({ method, params })
        if (method === 'thread/start' || method === 'thread/resume') return { thread: source }
        if (method === 'thread/list') return { data: [source] }
        if (method === 'thread/turns/list') return { data: this.turns }
        if (method === 'thread/read') return { thread: params.threadId === 'same' ? source : child }
        if (method === 'thread/fork') return { thread: { ...child, turns: history }, cwd }
        if (['thread/name/set', 'thread/archive', 'thread/unarchive'].includes(method)) return {}
        throw new Error('Unexpected method ' + method)
      },
      async history(threadId) {
        calls.push({ method: 'history', params: { threadId } })
        return structuredClone(this.turns)
      },
    })
  }
  const primary = provider('Primary', 'low')
  const other = provider('Other', 'high')
  const client = new CodexPool([
    { id: 'default', client: primary },
    { id: 'second', client: other },
  ])
  const c = new Coordinator(db, client, undefined, { prepareWorktree })
  const [p] = c.projects
  const act = (type, fields) => c.action({ type, project: p.id, key: id(), ...fields })
  const create = (fields = {}) => act('worker', { name: 'Reviewer', role: 'Review', ...fields })
  const secondary = async () => {
    await create({ accountId: 'second' })
    const w = p.workers.at(-1)
    await c.bind(p, w)
    return w
  }
  return { c, db, p, client, primary, other, act, create, secondary }
}

test('selected account supplies the catalog, initial thread and resumed thread across restart', async (t) => {
  const { c, db, p, client, primary, other, create, act } = fixture(t)
  await assert.rejects(create({ accountId: 'second', model: 'Primary' }), /model/)
  await assert.rejects(create({ accountId: 'second', effort: 'low' }), /effort/)
  await create({ accountId: 'second', effort: 'high' })
  await create({ name: 'Builder' })
  const [w, defaultWorker] = p.workers
  await c.bind(p, w)
  await c.bind(p, defaultWorker)
  assert.equal(w.accountId, 'second')
  assert.equal(client.accountOf(w.codex), 'second')
  assert.equal(defaultWorker.codex, 'same')
  assert.equal(other.calls[0].params.model, 'Other')
  assert.equal(primary.calls[0].params.model, 'Primary')
  const edit = { id: w.id, role: 'Test', name: 'QA', expectedProfileRevision: 0 }
  await assert.rejects(act('editWorker', { ...edit, model: 'Primary' }), /model/)
  await act('editWorker', { ...edit, model: 'Other' })
  const cold = new Coordinator(db, client)
  const [saved] = cold.projects
  assert.equal(saved.workers[0].accountId, 'second')
  await cold.bind(saved, saved.workers[0])
  await cold.sync(saved, saved.workers[0])
  assert.deepEqual(
    other.calls.map(({ method, params }) => [method, params.threadId]),
    [
      ['thread/start', undefined],
      ['thread/name/set', 'same'],
      ['thread/resume', 'same'],
      ['history', 'same'],
    ],
  )
  assert.equal(primary.calls.length, 1)
})

test('selecting an account cannot rebind edits, forks or default imports', async (t) => {
  const { create, p, other, primary, act, secondary } = fixture(t)
  for (const accountId of [null, false, 4, [], {}, '', ' ', 'other', 'second ', 'default '])
    await assert.rejects(create({ accountId }), /account/)
  other.signedIn = false
  await assert.rejects(create({ accountId: 'second' }), /account/)
  other.signedIn = true
  const w = await secondary()
  other.calls.length = 0
  for (const accountId of ['second', 'default']) {
    await assert.rejects(act('editWorker', { id: w.id, name: 'QA', role: 'QA', accountId }), /account/)
    await assert.rejects(create({ name: 'Fork', fork: w.id, accountId }), /account/)
    await assert.rejects(create({ name: 'Import', importId: 'same', accountId }), /account/)
  }
  const foreign = w.codex
  delete w.codex
  await assert.rejects(create({ name: 'Import', importId: foreign }), /account/)
  w.codex = foreign
  assert.deepEqual(other.calls, [])
  assert.deepEqual(primary.calls, [])
  await create({ name: 'Import', importId: 'same' })
  assert.equal(p.workers[1].codex, 'same')
  assert.deepEqual(
    primary.calls.map((r) => r.method),
    ['thread/read', 'history'],
  )
})

test('worker identity survives pending retries, cold replay and temporary account loss', async (t) => {
  const ready = Promise.withResolvers()
  const { create, db, p, other, client } = fixture(t, () => ready.promise)
  const request = { key: id(), accountId: 'second', isolated: true }
  const pending = Promise.all([create(request), create(request)])
  await assert.rejects(create({ ...request, accountId: 'default' }), /different action/)
  ready.resolve({ cwd: '/isolated', branch: 'review' })
  assert.deepEqual(await pending, [request.key, request.key])
  assert.equal(db.load()[0].workers[0].accountId, 'second')
  other.emit('offline', 'Offline')
  const cold = new Coordinator(db, client)
  const action = { type: 'worker', project: p.id, name: 'Reviewer', role: 'Review', ...request }
  assert.equal(await cold.action(action), request.key)
  await assert.rejects(cold.action({ ...action, accountId: 'default' }), /different action/)
  const [saved] = cold.projects
  assert.equal(saved.workers.length, 1)
  // Even a matching pre-upgrade digest cannot prove account selection.
  saved.calls['action:' + request.key] = { result: request.key, profileRequest: requestDigest(action) }
  await assert.rejects(cold.action(action), /different action/)
})

test('omitting the account selects primary discovery even when the secondary account reconnects', async (t) => {
  const { act, primary, other, create, secondary } = fixture(t)
  await secondary()
  const listing = act('listThreads')
  other.emit('offline', 'Disconnected')
  other.emit('ready')
  assert.deepEqual(await listing, [{ id: 'same', name: '', preview: '' }])
  primary.signedIn = false
  await assert.rejects(act('listThreads'), /account/)
  await assert.rejects(create({ name: 'Import', importId: 'same' }), /account/)
  await assert.rejects(create({ name: 'Explicit', accountId: 'default' }), /account/)
  await create({ name: 'Offline' })
  assert.equal(primary.calls.length, 1)
  assert.equal(other.calls.length, 1)
})

test('identical native IDs stay separate through discovery, preview, import and cold replay', async (t) => {
  const { act, create, db, p, client, primary, other } = fixture(t)
  p.isolated = true
  other.turns[0].items[0].text = 'Only on secondary'
  const selected = { accountId: 'second' }
  const listing = act('listThreads', selected)
  primary.emit('offline', 'Offline')
  const [row] = await listing
  assert.equal(client.accountOf(row.id), 'second')
  const preview = await act('previewThread', { ...selected, threadId: row.id })
  assert.equal(preview.turns[0].reply, 'Only on secondary')
  const request = { ...selected, key: id(), importId: row.id, effort: 'high' }
  const pending = Promise.all([create(request), create(request)])
  await assert.rejects(create({ ...request, accountId: 'default', importId: 'same' }), /different action/)
  assert.deepEqual(await pending, [request.key, request.key])
  assert.deepEqual(await act('listThreads', selected), [])
  assert.deepEqual(primary.calls, [])
  const [worker] = p.workers
  assert.equal(worker.accountId, 'second')
  assert.equal(worker.codex, row.id)
  assert.equal(worker.imported, true)
  assert.equal(worker.cwd, undefined)
  assert.equal(worker.chat[0].text, 'Only on secondary')
  assert.deepEqual(
    other.calls.filter((r) => r.method === 'history').map((r) => r.params.threadId),
    ['same'],
  )

  primary.emit('ready')
  assert.deepEqual(await act('listThreads'), [{ id: 'same', name: '', preview: '' }])
  await create({ name: 'Default', importId: 'same' })
  assert.equal(p.workers[1].chat[0].text, text)
  assert.equal(p.workers[1].codex, 'same')
  assert.deepEqual(await act('listThreads'), [])
  other.emit('offline', 'Offline')
  const cold = new Coordinator(db, client)
  const action = { type: 'worker', project: p.id, name: 'Reviewer', role: 'Review', ...request }
  assert.equal(await cold.action(action), request.key)
  await assert.rejects(cold.action({ ...action, accountId: 'default', importId: 'same' }), /different action/)
  assert.deepEqual(
    cold.projects[0].workers.map((w) => w.accountId ?? 'default'),
    ['second', 'default'],
  )
})

test('a missing, forged or mismatched account cannot trigger a provider read', async (t) => {
  const { act, create, p, primary, other } = fixture(t)
  const [{ id: foreign }] = await act('listThreads', { accountId: 'second' })
  other.calls.length = 0
  for (const accountId of ['default', 'missing', null, ['second'], '', 'second '])
    await assert.rejects(act('listThreads', { accountId }), /account/)
  for (const fields of [
    { importId: foreign },
    { importId: foreign, accountId: 'missing' },
    { importId: foreign, accountId: 'default' },
    { importId: 'same', accountId: 'second' },
    { importId: [foreign], accountId: 'second' },
    { importId: null, accountId: 'second' },
    { importId: foreign, accountId: 'second', fork: 'other' },
    { importId: foreign, accountId: 'second', forkPoint },
  ])
    await assert.rejects(create(fields), /account/)
  await assert.rejects(act('previewThread', { threadId: foreign }), /preview/)
  await assert.rejects(act('previewThread', { accountId: 'second', threadId: 'same' }), /preview/)
  assert.deepEqual(p.workers, [])
  assert.deepEqual(primary.calls, [])
  assert.deepEqual(other.calls, [])
})

test('connection, checkout and readiness changes invalidate pending scoped reads without fallback', async (t) => {
  const { act, create, db, p, primary, other } = fixture(t)
  const selected = { accountId: 'second' }
  const [{ id: importId }] = await act('listThreads', selected)
  const reconnect = () => {
    other.emit('offline', 'Offline')
    other.emit('ready')
  }
  const listing = act('listThreads', selected)
  reconnect()
  await assert.rejects(listing, /connection/)
  const importing = create({ ...selected, importId })
  reconnect()
  await assert.rejects(importing, /account|reconnected/)
  assert.ok(!other.calls.some((r) => r.method === 'history'))
  const cwd = p.cwd
  for (const change of [reconnect, () => (p.cwd = '/moved'), () => (other.signedIn = false)]) {
    other.history = async () => {
      change()
      return structuredClone(history)
    }
    await assert.rejects(create({ ...selected, importId }), /account|reconnected|checkout/)
    p.cwd = cwd
    other.signedIn = true
  }
  assert.deepEqual(db.load()[0].workers, [])
  assert.deepEqual(p.calls, {})
  assert.deepEqual(primary.calls, [])
})

test('scoped import rejects a mismatched checkout, thread or transcript before saving', async (t) => {
  const { act, create, p, primary, other } = fixture(t)
  const selected = { accountId: 'second' }
  const [{ id: importId }] = await act('listThreads', selected)
  const rpc = other.rpc
  for (const wrong of [{ id: 'other' }, { cwd: '/unrelated' }, { archived: true }]) {
    other.rpc = async () => ({ thread: { id: 'same', cwd: p.cwd, ...wrong } })
    await assert.rejects(create({ ...selected, importId }), /outside/)
  }
  assert.ok(!other.calls.some((r) => r.method === 'history'))
  other.rpc = rpc
  for (const wrong of [{ threadId: 'other' }, { cwd: '/unrelated' }, { items: [{ threadId: 'other' }] }]) {
    other.turns = [{ ...history[0], ...wrong }]
    await assert.rejects(create({ ...selected, importId }), /conversation/)
  }
  assert.deepEqual(p.workers, [])
  assert.deepEqual(primary.calls, [])
})

test('local forks inherit the account before first dispatch and roles can be edited offline', async (t) => {
  const { act, create, p, primary, other } = fixture(t)
  const source = await create({ accountId: 'second' })
  const id = await create({ name: 'Clone', fork: source })
  other.emit('offline', 'Offline')
  await act('editWorker', { id, role: 'Test', name: 'Tester' })
  assert.equal(p.workers[1].accountId, 'second')
  assert.equal(p.workers[1].role, 'Test')
  await assert.rejects(create({ name: 'Stale', fork: id }), /account/)
  assert.deepEqual(primary.calls, [])
  assert.deepEqual(other.calls, [])
})

for (const point of [undefined, forkPoint])
  test(
    (point ? 'reply' : 'full') + ' fork inherits account and defaults even when primary is offline',
    async (t) => {
      const { create, secondary, db, p, primary, other, client } = fixture(t)
      const w = await secondary()
      w.chat = conversation(history)
      primary.emit('offline', 'Offline')
      await create({ name: 'Fork', fork: w.id, forkPoint: point, effort: 'high' })
      const child = db.load()[0].workers[1]
      assert.equal(child.accountId, 'second')
      assert.equal(client.accountOf(child.codex), 'second')
      assert.deepEqual(child.chat, p.workers[0].chat)
      const rpc = other.calls.find((r) => r.method === 'thread/fork')
      assert.equal(rpc.params.threadId, 'same')
      assert.equal(rpc.params.model, 'Other')
      assert.equal(rpc.params.lastTurnId, point && 'turn')
      assert.deepEqual(primary.calls, [])
    },
  )

test('stale or missing bindings cannot redirect a profile, fork, archive, sync or cached bind', async (t) => {
  const { c, db, p, secondary, act, create, primary, other } = fixture(t)
  const w = await secondary()
  const cold = new Coordinator(db, primary)
  await assert.rejects(cold.bind(cold.projects[0], cold.projects[0].workers[0]), /account/)
  other.calls.length = 0
  for (const accountId of ['default', 'missing']) {
    w.accountId = accountId
    await assert.rejects(c.bind(p, w), /account/)
    await assert.rejects(c.sync(p, w), /account/)
    await assert.rejects(act('archive', { id: w.id }), /account/)
    await assert.rejects(act('editWorker', { id: w.id, name: 'Test', role: 'Test' }), /account/)
    await assert.rejects(create({ name: 'Fork', fork: w.id }), /account/)
  }
  assert.deepEqual(primary.calls, [])
  assert.deepEqual(other.calls, [])
})

test('a reconnect during isolated setup invalidates only the selected account', async (t) => {
  const ready = Promise.withResolvers()
  const { p, other, create } = fixture(t, () => ready.promise)
  const pending = create({ accountId: 'second', isolated: true })
  other.emit('offline', 'Offline')
  other.emit('ready')
  ready.resolve({ cwd: '/unused', branch: 'review' })
  await assert.rejects(pending, /connection/)
  assert.deepEqual(p.workers, [])
})

test('reconnecting while opening a thread cannot attach a stale ID or fall back to another account', async (t) => {
  const { c, p, primary, other, create } = fixture(t)
  await create({ accountId: 'second' })
  const [worker] = p.workers
  const gate = Promise.withResolvers()
  const original = other.rpc
  other.rpc = () => gate.promise
  const attaching = c.bind(p, worker)
  other.emit('offline', 'Offline')
  other.emit('ready')
  gate.resolve({ thread: { id: 'stale' } })
  await assert.rejects(attaching, /account|connection/)
  assert.equal(worker.codex, undefined)
  assert.equal(c.loaded.size, 0)
  other.rpc = original
  const retry = c.bind(p, worker)
  primary.emit('offline', 'Offline')
  await retry
  assert.equal(c.client.accountOf(worker.codex), 'second')
  assert.deepEqual(primary.calls, [])
})
