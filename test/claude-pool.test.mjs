import assert from 'node:assert/strict'
import { EventEmitter, on } from 'node:events'
import test from 'node:test'
import { CodexPool } from '../server/accounts/pool.mjs'
import { catalogFor, threadAccountMismatch, transport } from '../server/accounts/routing.mjs'
import { input } from '../server/codex.mjs'
import { ClaudeClient } from '../server/providers/claude/client.mjs'
import { claudeFixture } from './helpers/claude-cli.mjs'

function synthetic(extra = {}) {
  return Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    models: [],
    refreshAccount() {},
    close() {},
    rpc() {
      assert.fail('Unexpected provider call')
    },
    ...extra,
  })
}
function mixed(client, primary = synthetic()) {
  return new CodexPool([
    { id: 'default', name: 'Default', client: primary },
    { id: 'studio', name: 'Studio', client },
  ])
}

async function completion(pool) {
  for await (const [event] of on(pool, 'event', { signal: AbortSignal.timeout(8000) })) {
    if (event.method === 'turn/completed') return event.params.turn
  }
}

test('the private Claude binding qualifies only the local handle, keeping the public catalog path-free', async (t) => {
  const { executable, home, cwd, calls, mode } = claudeFixture(t)
  const model = 'claude-sonnet-4-6'
  const effort = 'medium'
  const client = new ClaudeClient({ executable, home, workspace: cwd, selection: { model, effort } })
  const pool = mixed(client)
  t.after(() => pool.close())
  const scoped = pool.forAccount('studio')
  assert.equal(scoped.provider, 'claude')
  assert.equal(scoped.claudeBinding(), undefined)
  mode('out')
  await pool.connect()
  assert.equal(scoped.claudeBinding(), undefined)
  mode('ok')
  await pool.refreshAccount()
  const initial = {
    accountId: 'studio',
    cwd,
    model,
    effort,
    threadId: null,
    status: 'signed-in',
    version: '2.1.251',
    busy: false,
    retired: false,
  }
  assert.deepEqual(scoped.claudeBinding(), initial)
  assert.equal(pool.forAccount().claudeBinding, undefined)
  const { thread } = await scoped.rpc('thread/start', { cwd })
  assert.match(thread.id, /^acct:studio:/)
  assert.deepEqual(scoped.claudeBinding(), { ...initial, threadId: thread.id })
  const events = []
  pool.on('event', (event) => events.push(event))
  const done = completion(pool)
  const params = { threadId: thread.id, cwd, input: input('hello') }
  const { turn } = await scoped.rpc('turn/start', params)
  assert.equal(scoped.claudeBinding().busy, true)
  const result = await done
  assert.equal(result.id, turn.id)
  assert.equal(result.items[0].text, 'Answer to hello')
  assert.deepEqual(
    events.map((e) => e.method),
    ['turn/started', 'item/completed', 'turn/completed'],
  )
  assert.ok(events.every((e) => e.params.threadId === thread.id))
  const native = calls()[0].args.at(-1)
  assert.notEqual(client.claudeBinding().threadId, native)
  assert.ok(!JSON.stringify([scoped.claudeBinding(), events]).includes(native))
  assert.deepEqual(pool.accounts()[1], {
    id: 'studio',
    name: 'Studio',
    provider: 'claude',
    online: true,
    signedIn: true,
    models: [{ id: model, name: model, defaultEffort: effort, efforts: [effort] }],
    defaultModel: model,
  })
  const refresh = pool.refreshAccount()
  assert.equal(scoped.claudeBinding(), undefined)
  await refresh
  mode('permission')
  const failed = completion(pool)
  await scoped.rpc('turn/start', params)
  assert.equal((await failed).error.code, 'PERMISSION')
  assert.equal(scoped.claudeBinding().retired, true)
  const binding = client.claudeBinding()
  client.claudeBinding = () => ({ ...binding, accountId: 'default', home, sessionId: native })
  assert.deepEqual(scoped.claudeBinding(), { ...initial, threadId: thread.id, retired: true })
  client.claudeBinding = () => ({ ...binding, threadId: thread.id })
  assert.equal(scoped.claudeBinding(), undefined)
  pool.close()
  assert.equal(scoped.claudeBinding(), undefined)
})

test('saved workers cannot cross providers when an account ID is recycled', async () => {
  const claude = mixed(synthetic({ provider: 'claude', rpc: () => ({ thread: { id: 'same' } }) }))
  const codex = mixed(synthetic())
  const { thread } = await claude.forAccount('studio').rpc('thread/start', {})
  const account = { accountId: 'studio' }
  assert.equal(catalogFor(claude, account).provider, 'claude')
  assert.equal(catalogFor(codex, account).provider, undefined)
  for (const identity of [{ id: 'agent' }, { codex: thread.id }, { id: 'agent', codex: thread.id }]) {
    const saved = { ...account, ...identity }
    for (const [pool, provider] of [
      [claude, undefined],
      [claude, 'codex'],
      [codex, 'claude'],
      [codex, 'other'],
    ]) {
      const worker = { ...saved, provider }
      assert.equal(threadAccountMismatch(pool, worker), true)
      const blocked = transport(pool, worker)
      assert.equal(blocked.online, false)
      assert.throws(() => blocked.rpc('thread/start', {}), /unavailable/)
      assert.deepEqual(catalogFor(pool, worker), { ...account, models: [], defaultModel: undefined })
    }
    assert.equal(transport(claude, { ...saved, provider: 'claude' }).online, true)
    assert.equal(transport(codex, saved).online, true)
  }
  assert.equal(threadAccountMismatch(claude, { ...account, provider: 'claude', codex: 'default-id' }), true)
  assert.equal(transport(synthetic(), { id: 'a', provider: 'claude' }).online, false)
})

test('Claude is never the default and invalid provider declarations are rejected', () => {
  assert.throws(() => mixed(synthetic(), synthetic({ provider: 'claude' })), /default/)
  for (const provider of ['Claude', 'other', null, false, {}])
    assert.throws(() => mixed(synthetic({ provider })), /provider/)
  assert.throws(() => new CodexPool([{ id: 'default', client: synthetic(), provider: 'claude' }]), /provider/)
})

test('Claude cannot inject requests, commands or unexpected event payloads into the pool', () => {
  const client = synthetic({ provider: 'claude' })
  const main = synthetic({ answer: (id, value) => assert.deepEqual([id, value], [42, 'deny']) })
  const pool = mixed(client, main)
  const requests = [],
    events = []
  pool.on('request', (r) => requests.push(r))
  pool.on('event', (e) => events.push(e))
  const scope = { threadId: 't', turnId: 'turn' }
  const request = { id: 42, method: 'item/tool/call', params: scope }
  main.emit('request', request)
  client.emit('request', request)
  let inspected = false
  client.emit('request', {
    get params() {
      inspected = true
      return scope
    },
  })
  assert.equal(inspected, false)
  assert.equal(requests.length, 1)
  const item = { id: 'reply', type: 'agentMessage', phase: 'final_answer', text: 'answer' }
  const completed = { method: 'item/completed', params: { ...scope, item } }
  for (const packet of [
    request,
    { ...completed, id: 42 },
    { ...completed, method: 'item/started' },
    { method: 'serverRequest/resolved', params: { ...scope, requestId: 42 } },
    { method: 'thread/tokenUsage/updated', params: scope },
    { ...completed, params: { ...scope, item, requestId: 42 } },
    ...[
      { phase: 'commentary' },
      { hidden: true },
      { type: 'fileChange' },
      { type: 'commandExecution' },
      { threadId: 't' },
      { text: '' },
    ].map((change) => ({ ...completed, params: { ...scope, item: { ...item, ...change } } })),
    ...['turn/started', 'turn/completed'].map((method) => ({
      method,
      params: {
        threadId: 't',
        turn: {
          id: 'turn',
          status: method === 'turn/started' ? 'inProgress' : 'completed',
          items: [{ type: 'commandExecution' }],
        },
      },
    })),
  ])
    client.emit('event', packet)
  assert.deepEqual(events, [])
  assert.throws(() => pool.forAccount('studio').answer(requests[0].id, 'yes'))
  pool.answer(requests[0].id, 'deny')
})
