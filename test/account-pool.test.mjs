import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { CodexPool } from '../server/accounts/pool.mjs'

function transport(label) {
  const client = new EventEmitter()
  Object.assign(client, {
    online: true,
    signedIn: true,
    calls: [],
    writes: [],
    version: label + ' version',
    home: '/private',
    token: 'secret',
    models: [{ id: label, name: label, defaultEffort: 'low', efforts: ['low'], privateData: 'secret' }],
    accountDefault: label,
    connect() {
      client.online = true
      client.emit('ready')
    },
    refreshAccount() {
      client.refreshed = true
    },
    close() {
      client.online = false
      client.emit('offline', 'Disconnected')
    },
    rpc(method, params) {
      client.calls.push([method, params])
      return client.reply?.(method, params) ?? { thread: { id: 'same' } }
    },
    history(threadId) {
      client.calls.push(['history', threadId])
      return [{ id: 'turn', threadId, items: [{ id: 'item', threadId }] }]
    },
    send(packet) {
      client.writes.push(packet)
    },
    answer(id, result) {
      client.send({ id, result })
    },
    request(id, params = {}) {
      client.emit('request', {
        id,
        method: 'item/tool/call',
        params: { threadId: 'same', turnId: 'turn', ...params },
      })
    },
  })
  return client
}

function setup() {
  const main = transport('Alpha')
  const work = transport('Beta')
  const entries = [
    { id: 'default', name: 'Default', client: main },
    { id: 'work', name: 'Work', home: '/private', client: work },
  ]
  const pool = new CodexPool(entries)
  const requests = []
  const events = []
  pool.on('request', (packet) => requests.push(packet))
  pool.on('event', (packet) => events.push(packet))
  return { main, work, entries, pool, requests, events }
}

const start = async (client) => (await client.rpc('thread/start', {})).thread.id

test('native thread IDs remain distinct across accounts, restarts, lists, forks and history', async () => {
  const { main, work, pool, events } = setup()
  const scoped = pool.forAccount('work')
  const id = await start(scoped)
  assert.equal(await start(pool), 'same')
  assert.equal(await start(setup().pool.forAccount('work')), id)
  assert.equal(pool.accountOf('same'), 'default')
  assert.equal(pool.accountOf(id), 'work')
  assert.match(id, /^acct:work:[A-Za-z0-9_-]+$/)
  const turn = { id: 'turn', threadId: 'same', items: [{ id: 'item', threadId: 'same' }] }
  const thread = { id: 'same', turns: [turn] }
  const expected = { id: 'turn', threadId: id, items: [{ id: 'item', threadId: id }] }
  const records = {
    'thread/list': { data: [thread], nextCursor: 'opaque' },
    'thread/loaded/list': { data: ['same'] },
    'thread/fork': { thread: { id: 'fork', forkedFromId: 'same', turns: [turn] } },
    'thread/turns/list': { threadId: 'same', data: [turn] },
    'thread/items/list': { data: [{ threadId: 'same', item: turn.items[0] }] },
    'turn/start': { turn },
  }
  work.reply = (method) => records[method]
  assert.deepEqual(await scoped.rpc('thread/list', {}), {
    data: [{ id, turns: [expected] }],
    nextCursor: 'opaque',
  })
  assert.deepEqual(await scoped.rpc('thread/loaded/list', {}), { data: [id] })
  const params = { threadId: id }
  const fork = await pool.rpc('thread/fork', params)
  assert.notEqual(fork.thread.id, id)
  assert.equal(pool.accountOf(fork.thread.id), 'work')
  assert.equal(fork.thread.forkedFromId, id)
  assert.deepEqual(fork.thread.turns, [expected])
  assert.deepEqual(await pool.rpc('thread/turns/list', params), { threadId: id, data: [expected] })
  assert.deepEqual(await scoped.rpc('thread/items/list', params), {
    data: [{ threadId: id, item: expected.items[0] }],
  })
  assert.deepEqual(await pool.rpc('turn/start', params), { turn: expected })
  assert.deepEqual(await pool.history(id), [expected])
  assert.deepEqual(await scoped.history(id), [expected])
  assert.deepEqual(
    work.calls.slice(3, 7).map(([, p]) => p.threadId),
    Array(4).fill('same'),
  )
  assert.equal(params.threadId, id)
  assert.deepEqual(main.calls, [['thread/start', {}]])
  for (const client of [main, work]) client.emit('event', { method: 'thread/started', params: { thread } })
  assert.deepEqual(
    events.map((e) => e.params.thread),
    [thread, { id, turns: [expected] }],
  )
  assert.equal(turn.items[0].threadId, 'same')
})

test('numeric and string request IDs, including zero, reach only the issuing server', async () => {
  const { main, work, pool, requests, events } = setup()
  const id = await start(pool.forAccount('work'))
  const args = { threadId: 'user-data', requestId: 0 }
  for (const client of [main, work]) {
    client.request(0)
    client.request('0', { arguments: args })
  }
  const ids = requests.map((q) => q.id)
  assert.equal(new Set(ids).size, 4)
  assert.ok(ids.every((k) => typeof k === 'string' && k !== '0'))
  assert.deepEqual(
    requests.map((q) => q.params.threadId),
    ['same', 'same', id, id],
  )
  assert.deepEqual(requests[3].params.arguments, args)
  assert.throws(() => pool.forAccount('default').answer(ids[2], {}))
  assert.throws(() => pool.forAccount('work').send({ id: ids[0], error: {} }))
  assert.throws(() => pool.send({ id: '0', error: {} }))
  work.emit('event', { method: 'serverRequest/resolved', params: { threadId: 'same', requestId: 0 } })
  assert.deepEqual(events[0].params, { threadId: id, requestId: ids[2] })
  assert.throws(() => pool.answer(ids[2], {}))
  pool.answer(ids[3], 'approved')
  pool.forAccount('default').answer(ids[0], 'declined')
  pool.send({ id: ids[1], error: { code: -32601, message: 'unsupported' } })
  assert.throws(() => pool.answer(ids[3], 'replay'))
  assert.deepEqual(main.writes, [
    { id: 0, result: 'declined' },
    { id: '0', error: { code: -32601, message: 'unsupported' } },
  ])
  assert.deepEqual(work.writes, [{ id: '0', result: 'approved' }])
})

test('an old turn or another thread cannot resolve a still-pending approval', () => {
  const { pool, work, requests } = setup()
  work.request(7)
  for (const params of [{ threadId: 'other' }, { threadId: 'same', turnId: 'previous' }]) {
    work.emit('event', { method: 'serverRequest/resolved', params: { ...params, requestId: 7 } })
  }
  pool.answer(requests[0].id, 'accept')
  assert.deepEqual(work.writes, [{ id: 7, result: 'accept' }])
})

test('invalid, ambiguous, missing and cross-account IDs never fall back to another connection', async () => {
  const { pool, main, work, events, entries } = setup()
  const scoped = pool.forAccount('work')
  const id = await start(scoped)
  for (const threadId of [
    undefined,
    '',
    'acct:',
    id + ':extra',
    'acct:work:YQ.',
    'acct:default:YQ',
    'acct:gone:YQ',
    'a'.repeat(257),
  ]) {
    await assert.rejects(pool.rpc('thread/read', { threadId }))
    await assert.rejects(pool.history(threadId))
  }
  await assert.rejects(pool.forAccount('default').rpc('thread/read', { threadId: id }))
  await assert.rejects(scoped.rpc('turn/start', { threadId: 'same' }))
  await assert.rejects(scoped.history('same'))
  assert.throws(() => pool.forAccount('missing'))
  assert.deepEqual(main.calls, [])
  assert.equal(work.calls.length, 1)
  for (const client of [main, work]) {
    client.reply = () => ({ thread: { id } })
    client.emit('event', { method: 'turn/started', params: { threadId: id } })
  }
  await assert.rejects(start(pool))
  await assert.rejects(start(scoped))
  assert.deepEqual(events, [])
  assert.throws(() => new CodexPool([...entries, entries[0]]))
  assert.throws(() => new CodexPool([...entries, { id: 'other', client: work }]))
  assert.throws(() => new CodexPool([entries[0], { ...entries[1], id: 'bad:id' }]))
})

test('reconnecting one account invalidates its pending replies, RPC and history alone', async () => {
  const { pool, main, work, requests, events } = setup()
  const scoped = pool.forAccount('work')
  const id = await start(scoped)
  const lifecycle = []
  for (const name of ['ready', 'offline']) pool.on(name, (...args) => lifecycle.push([name, ...args]))
  const gate = Promise.withResolvers()
  work.reply = work.history = () => gate.promise
  const pending = scoped.rpc('thread/read', { threadId: id })
  const history = pool.history(id)
  work.request(1)
  main.request(1)
  work.close()
  work.emit('event', { method: 'thread/closed', params: { threadId: 'same' } })
  assert.deepEqual(events, [])
  assert.ok(pool.online && pool.signedIn && !scoped.online && !scoped.signedIn)
  await assert.rejects(pool.rpc('turn/start', { threadId: id }))
  await pool.refreshAccount()
  assert.ok(main.refreshed && scoped.online)
  work.request(1)
  assert.notEqual(requests[0].id, requests[2].id)
  assert.throws(() => pool.answer(requests[0].id, 'stale'))
  pool.answer(requests[1].id, 'main')
  pool.answer(requests[2].id, 'work')
  gate.resolve([])
  await assert.rejects(pending, /unavailable/)
  await assert.rejects(history, /unavailable/)
  assert.deepEqual(main.writes, [{ id: 1, result: 'main' }])
  assert.deepEqual(work.writes, [{ id: 1, result: 'work' }])
  assert.deepEqual(lifecycle, [
    ['offline', 'Disconnected', 'work'],
    ['ready', 'work'],
  ])
})

test('a failed refresh hides only that account until retry and preserves active turn controls', async () => {
  const { pool, main, work, requests, events } = setup()
  const scoped = pool.forAccount('work')
  const id = await start(scoped)
  const refresh = work.refreshAccount
  work.refreshAccount = () => {
    throw new Error('account read failed')
  }
  work.request(7)
  await pool.refreshAccount()
  assert.ok(pool.online && pool.signedIn && main.refreshed)
  assert.equal(await start(pool), 'same')
  assert.equal(scoped.online, true)
  assert.equal(scoped.signedIn, false)
  assert.deepEqual(scoped.models, [])
  assert.equal(scoped.accountDefault, undefined)
  const [primary, secondary] = pool.accounts()
  assert.ok(primary.signedIn && primary.defaultModel === 'Alpha')
  assert.equal(secondary.signedIn, false)
  assert.deepEqual(secondary.models, [])
  assert.equal(secondary.defaultModel, undefined)
  await assert.rejects(start(scoped), /unavailable/)
  await assert.rejects(pool.rpc('turn/start', { threadId: id }), /unavailable/)
  await assert.rejects(pool.history(id), /unavailable/)

  pool.answer(requests[0].id, 'accept')
  await pool.rpc('turn/steer', { threadId: id, expectedTurnId: 'turn' })
  await scoped.rpc('turn/interrupt', { threadId: id, turnId: 'turn' })
  work.emit('event', { method: 'turn/completed', params: { threadId: 'same' } })
  assert.deepEqual(work.writes, [{ id: 7, result: 'accept' }])
  assert.deepEqual(work.calls, [
    ['thread/start', {}],
    ['turn/steer', { threadId: 'same', expectedTurnId: 'turn' }],
    ['turn/interrupt', { threadId: 'same', turnId: 'turn' }],
  ])
  assert.equal(events.at(-1).params.threadId, id)

  work.refreshAccount = refresh
  await pool.refreshAccount()
  assert.ok(work.refreshed && scoped.signedIn)
  assert.equal(scoped.accountDefault, 'Beta')
  assert.deepEqual(scoped.models, work.models)
  assert.equal(await start(scoped), id)
})

test('the default account cannot retain a cached catalog or invalidate a newer connection on late failure', async () => {
  const { pool, main, work } = setup()
  work.signedIn = false
  const gate = Promise.withResolvers()
  main.refreshAccount = () => gate.promise
  const pending = pool.refreshAccount()
  main.close()
  await pool.refreshAccount()
  gate.reject(new Error('old failure'))
  await pending
  assert.ok(pool.signedIn)
  assert.equal(pool.accountDefault, 'Alpha')
  assert.equal(await start(pool), 'same')

  await pool.refreshAccount()
  assert.ok(pool.online && !pool.signedIn)
  assert.deepEqual(pool.models, [])
  assert.equal(pool.accountDefault, undefined)
  await assert.rejects(start(pool), /unavailable/)
  main.close()
  await pool.connect()
  assert.equal(pool.accountDefault, 'Alpha')
  assert.equal(await start(pool), 'same')
})

test('the public roster excludes private configuration and partial connection failures remain isolated', async () => {
  const { pool, main, work } = setup()
  assert.equal(pool.version, main.version)
  assert.equal(pool.models, main.models)
  assert.equal(pool.accountDefault, main.accountDefault)
  const accounts = pool.accounts()
  assert.doesNotMatch(JSON.stringify(accounts), /secret|private|token|home/i)
  assert.deepEqual(accounts[1], {
    id: 'work',
    name: 'Work',
    provider: 'codex',
    online: true,
    signedIn: true,
    models: [{ id: 'Beta', name: 'Beta', defaultEffort: 'low', efforts: ['low'] }],
    defaultModel: 'Beta',
  })
  accounts[1].models[0].efforts.push('high')
  assert.deepEqual(work.models[0].efforts, ['low'])
  pool.close()
  assert.ok(!pool.online && !pool.signedIn && !main.online && !work.online)
  main.connect = () => {
    throw new Error('Failed')
  }
  work.signedIn = false
  await pool.connect()
  assert.ok(pool.online && !pool.signedIn)
  work.signedIn = true
  assert.ok(pool.signedIn)
  assert.equal(pool.forAccount('default').online, false)
  await assert.rejects(start(pool))
  assert.equal(pool.accountOf(await start(pool.forAccount('work'))), 'work')
  pool.close()
  work.connect = main.connect
  await assert.rejects(pool.connect(), /Failed/)
})
