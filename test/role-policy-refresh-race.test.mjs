import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { projectDefaults } from '../server/project-defaults.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

// Exercise the single-client path including the real refresh parser. All RPCs
// are intercepted locally. No transport, account home or provider is opened.
function fixture(t, pooled = false) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Trial', temporaryRepository(t), 'main')
  project.effortPolicy = 'medium'
  project.workers = [{ id: 'dev', name: 'Dev', role: 'Developer', chat: [] }]
  db.save(project)
  const turns = []
  const client = new Codex()
  client.online = true
  const account = { account: { type: 'chatgpt' }, requiresOpenaiAuth: true }
  const catalog = (...levels) => ({
    data: [
      {
        model: 'test',
        displayName: 'Same',
        isDefault: true,
        supportedReasoningEfforts: levels.map((reasoningEffort) => ({ reasoningEffort })),
      },
    ],
  })
  const responses = { account: () => account, catalog: () => catalog('medium', 'high') }
  client.rpc = async (method, params) => {
    if (method === 'account/read') return responses.account()
    if (method === 'config/read') return { config: {} }
    if (method === 'model/list') return responses.catalog()
    if (method === 'thread/start') return { thread: { id: id(), status: { type: 'idle' } } }
    if (method === 'turn/start') {
      turns.push(params)
      return { turn: { id: id() } }
    }
    if (method === 'thread/name/set') return {}
    throw Error('Unexpected fixture RPC ' + method)
  }
  const pool = pooled
    ? new CodexPool([
        { id: 'default', name: 'Default', client },
        {
          id: 'other',
          name: 'Other',
          client: Object.assign(new Codex(), {
            online: true,
            signedIn: true,
            models: [],
            async refreshAccount() {},
            async rpc() {
              throw Error('Wrong account')
            },
          }),
        },
      ])
    : client
  const c = new Coordinator(db, pool, undefined, {
    observeCheckout: () => ({ dirty: false, branch: 'main' }),
  })
  const [p] = c.projects
  const act = (type, fields) => c.action({ project: p.id, type, key: id(), ...fields })
  const refresh = () => act('reconnect')
  const assign = async () => {
    await act('task', { worker: 'dev', title: 'Check fixture' })
    await flush()
  }
  return { c, p, act, refresh, assign, responses, catalog, turns, client }
}

test('failed single-account identity refresh invalidates a previously usable effort catalog', async (t) => {
  const f = fixture(t)
  await f.refresh()
  const normal = f.responses.account
  f.responses.account = () => {
    throw Error('fixture identity unavailable')
  }
  await assert.rejects(f.refresh(), /fixture identity unavailable/)
  await f.assign()
  assert.equal(f.turns.length, 0)
  assert.equal(f.p.tasks[0].status, 'queued')
  assert.equal(f.p.tasks[0].attempts?.length ?? 0, 0)
  f.responses.account = normal
  await f.refresh()
  await flush()
  assert.deepEqual(
    f.turns.map((turn) => turn.effort),
    ['medium'],
  )
})

test('a delayed older catalog cannot restore effort support removed by a later refresh', async (t) => {
  const f = fixture(t)
  await f.refresh()
  const pending = Promise.withResolvers()
  const entered = Promise.withResolvers()
  f.responses.catalog = () => {
    entered.resolve()
    return pending.promise
  }
  const earlier = f.refresh()
  await entered.promise
  f.responses.catalog = () => f.catalog('low', 'xhigh')
  await f.refresh()
  assert.ok(f.c.snapshot().projects[0].workers[0].effortHold)
  pending.resolve(f.catalog('medium', 'high'))
  await earlier
  await f.assign()
  assert.equal(f.turns.length, 0)
  assert.equal(f.p.tasks[0].status, 'queued')
})

test('a policy change during checkout preparation is applied to exactly one submitted attempt', async (t) => {
  const f = fixture(t)
  await f.refresh()
  const checkout = Promise.withResolvers()
  f.c.observeCheckout = () => checkout.promise
  await f.assign()
  assert.ok(f.p.workers[0].run?.key)
  await f.act('limits', { workerLimit: 0, expectedDefaults: projectDefaults(f.p), effortPolicy: 'high' })
  assert.equal(f.turns.length, 0)
  checkout.resolve({ dirty: false, branch: 'main' })
  await flush()
  assert.deepEqual(
    f.turns.map((turn) => turn.effort),
    ['high'],
  )
  assert.deepEqual(
    f.p.tasks[0].attempts.map((a) => a.settings.effort),
    ['high'],
  )
})

test('an in-flight account refresh cannot submit from the old pooled catalog while checkout finishes', async (t) => {
  const f = fixture(t, true)
  await f.refresh()
  const checkout = Promise.withResolvers()
  f.c.observeCheckout = () => checkout.promise
  await f.assign()
  assert.ok(f.p.workers[0].run?.key)
  const thread = f.p.workers[0].codex
  const normal = f.responses.account
  const pending = Promise.withResolvers()
  const entered = Promise.withResolvers()
  f.responses.account = () => {
    entered.resolve()
    return pending.promise
  }
  const refreshing = f.refresh()
  await entered.promise
  checkout.resolve({ dirty: false, branch: 'main' })
  await flush()
  pending.resolve({ account: null, requiresOpenaiAuth: true })
  await refreshing
  await flush()
  assert.equal(f.turns.length, 0)
  assert.equal(f.p.tasks[0].status, 'queued')
  assert.deepEqual(f.c.snapshot().projects[0].usage.roots, [])
  f.responses.account = normal
  f.responses.catalog = () => f.catalog('high')
  await f.refresh()
  await flush()
  assert.ok(thread)
  assert.deepEqual(
    f.turns.map(({ threadId, effort }) => [threadId, effort]),
    [[thread, 'high']],
  )
})

test('a late identity response cannot replace a newer sign-out or read models from another login', async (t) => {
  const f = fixture(t)
  await f.refresh()
  const earlier = Promise.withResolvers()
  f.responses.account = () => earlier.promise
  const read = f.refresh()
  f.responses.account = () => ({ account: null, requiresOpenaiAuth: true })
  await f.refresh()
  const catalog = t.mock.method(f.responses, 'catalog')
  earlier.resolve({ account: { type: 'chatgpt' }, requiresOpenaiAuth: true })
  await read
  assert.equal(catalog.mock.callCount(), 0)
  assert.equal(f.client.signedIn, false)
  assert.deepEqual(f.client.models, [])
  assert.equal(f.client.accountDefault, undefined)
})

test('unsupported model listing preserves verified non-policy access without cached effort data', async (t) => {
  const f = fixture(t)
  await f.refresh()
  f.responses.catalog = () => {
    throw Error('unsupported')
  }
  await f.refresh()
  assert.equal(f.client.signedIn, true)
  assert.deepEqual(f.client.models, [])
  assert.equal(f.client.accountDefault, undefined)
  await f.assign()
  assert.equal(f.turns.length, 0)
  await f.act('limits', { workerLimit: 0, expectedDefaults: projectDefaults(f.p), effortPolicy: 'off' })
  await flush()
  assert.equal(f.turns.length, 1)
  assert.equal(f.turns[0].effort, undefined)
})

// Exercise actual process loss and reconnect, with a stub replacing the CLI.
test(
  'disconnect during initial catalog discovery cannot mark a dead transport ready',
  { timeout: 10000 },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), 'relay-refresh-stub-'))
    const bin = join(home, 'fixture.cjs')
    const prior = process.env.CODEX_BIN
    const client = new Codex({ home })
    t.after(async () => {
      if (prior === undefined) delete process.env.CODEX_BIN
      else process.env.CODEX_BIN = prior
      if (client.proc) {
        const exit = once(client.proc, 'exit')
        client.close()
        await exit
      }
      rmSync(home, { recursive: true, force: true })
    })
    writeFileSync(
      bin,
      `#!/usr/bin/env node
const fs=require('node:fs')
const first=!fs.existsSync(process.env.CODEX_HOME+'/retry')
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method}=JSON.parse(line)
  if(id==null)return
  if(first && method==='model/list')process.exit(1)
  const result=method==='account/read'?{account:{type:'chatgpt'},requiresOpenaiAuth:true}:
    method==='config/read'?{config:{}}:
    method==='model/list'?{data:[{model:'new',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'high'}]}]}:{}
  console.log(JSON.stringify({id,result}))
})
`,
      { mode: 0o700 },
    )
    process.env.CODEX_BIN = bin
    const events = []
    client.on('offline', () => events.push('offline'))
    client.on('ready', () => events.push('ready'))
    await assert.rejects(client.connect(), /disconnect|offline/i)
    assert.deepEqual(events, ['offline'])
    assert.equal(client.online, false)
    assert.equal(client.signedIn, false)
    assert.deepEqual(client.models, [])
    writeFileSync(join(home, 'retry'), '')
    await client.connect()
    assert.deepEqual(events, ['offline', 'ready'])
    assert.equal(client.signedIn, true)
    assert.equal(client.accountDefault, 'new')
    const offline = once(client, 'offline')
    client.close()
    await offline
    assert.equal(client.signedIn, false)
    assert.deepEqual(client.models, [])
    assert.equal(client.accountDefault, undefined)
  },
)
