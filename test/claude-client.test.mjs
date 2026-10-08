import assert from 'node:assert/strict'
import { EventEmitter, on } from 'node:events'
import { chmodSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { input, options, tools } from '../server/codex.mjs'
import { ClaudeClient } from '../server/providers/claude/client.mjs'
import { claudeFixture } from './helpers/claude-cli.mjs'

function fixture(t, pair = false) {
  const accounts = (pair ? ['studio', 'other'] : ['studio']).map((id) => {
    const { executable, home, cwd, mode, calls } = claudeFixture(t)
    const config = { executable, home, timeoutMs: 5000 }
    const client = new ClaudeClient(config)
    return { id, name: id, client, config, cwd, mode, calls }
  })
  const codex = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    models: [],
    refreshAccount() {},
    close() {},
    rpc() {
      assert.fail('Claude work reached default Codex')
    },
  })
  const pool = new CodexPool([{ id: 'default', name: 'Default', client: codex }, ...accounts])
  t.after(async () => {
    pool.close()
    await Promise.all(accounts.map(({ client }) => client.close()))
  })
  const packets = []
  pool.on('event', (packet) => packets.push(packet))
  pool.on('request', () => assert.fail('no provider requests'))
  return { pool, packets, other: accounts[1], ...accounts[0] }
}

async function completion(pool) {
  for await (const [packet] of on(pool, 'event', { signal: AbortSignal.timeout(8000) })) {
    if (packet.method === 'turn/completed') return packet.params.turn
  }
}

test('two text turns stay on one pool account, local thread and confirmed native session', async (t) => {
  const { pool, cwd, calls, other, packets } = fixture(t, true)
  await pool.connect()
  const connection = pool.forAccount('other')
  assert.equal(connection.signedIn, true)
  assert.equal(connection.version, '2.1.251')
  assert.deepEqual(connection.models, [])
  const { thread } = await connection.rpc('thread/start', { cwd })
  const threadId = thread.id
  assert.equal(pool.accountOf(threadId), 'other')
  const args = { threadId, cwd, input: input('first') }
  await assert.rejects(pool.forAccount().rpc('turn/start', args), /thread ID/)
  const { thread: primary } = await pool.forAccount('studio').rpc('thread/start', { cwd })
  await assert.rejects(pool.rpc('turn/start', { ...args, threadId: primary.id, cwd: other.config.home }), {
    code: 'SESSION_MISMATCH',
  })
  await assert.rejects(other.client.rpc('turn/start', { ...args, threadId: primary.id }), {
    code: 'SESSION_MISMATCH',
  })
  const ids = new Set()
  for (const text of ['first', 'second 🧪']) {
    const done = completion(pool)
    const { turn } = await pool.rpc('turn/start', { threadId, cwd, input: input(text) })
    assert.equal(turn.status, 'inProgress')
    const result = await done
    ids.add(turn.id)
    assert.equal(result.id, turn.id)
    assert.equal(result.status, 'completed')
    assert.deepEqual(
      packets.map((x) => x.method),
      ['turn/started', 'item/completed', 'turn/completed'],
    )
    assert.ok(packets.every((x) => x.params.threadId === threadId))
    assert.equal(packets[0].params.turn.id, turn.id)
    assert.equal(packets[1].params.turnId, turn.id)
    const item = packets[1].params.item
    assert.equal(item.type, 'agentMessage')
    assert.equal(item.phase, 'final_answer')
    assert.equal(item.text, 'Answer to ' + text)
    assert.deepEqual(result.items, [item])
    assert.doesNotMatch(JSON.stringify(packets), /private/)
    packets.length = 0
  }
  assert.equal(ids.size, 2)
  assert.deepEqual(calls(), [])
  const records = other.calls()
  assert.deepEqual(
    records.map((r) => r.text),
    ['first', 'second 🧪'],
  )
  const native = records[0].args.at(-1)
  assert.notEqual(native, threadId)
  assert.deepEqual(
    records.map((r) => r.args.slice(-2)),
    [
      ['--session-id', native],
      ['--resume', native],
    ],
  )
  for (const r of records) {
    assert.equal(r.cwd, cwd)
    assert.equal(r.args[r.args.indexOf('--tools') + 1], '')
    assert.ok(r.args.includes('--safe-mode'))
  }
  await assert.rejects(other.client.rpc('turn/start', { ...args, threadId: native }), {
    code: 'SESSION_MISMATCH',
  })
  renameSync(cwd, cwd + '-old')
  mkdirSync(cwd)
  await assert.rejects(pool.rpc('turn/start', args), { code: 'SESSION_MISMATCH' })
  assert.equal(other.calls().length, 2)
})

test('reject unsupported capabilities before launching or reserving a conversation', async (t) => {
  const { client, config, pool, cwd, calls } = fixture(t)
  const refused = { code: 'UNSUPPORTED' }
  assert.throws(
    () => new ClaudeClient({ ...config, selection: { model: 'claude-test', effort: 'high' } }),
    refused,
  )
  await pool.connect()
  for (const extra of [
    options(cwd),
    { dynamicTools: tools },
    { effort: 'low' },
    { sandbox: 'read-only' },
    { approvalPolicy: 'never' },
    { delegate: true },
    { unknown: undefined },
  ])
    await assert.rejects(pool.forAccount('studio').rpc('thread/start', { cwd, ...extra }), refused)
  const { thread } = await pool.forAccount('studio').rpc('thread/start', { cwd })
  const params = { threadId: thread.id, cwd, input: input('ok') }
  await assert.rejects(pool.forAccount('studio').rpc('thread/start', { cwd }), { code: 'BUSY' })
  for (const method of [
    'turn/steer',
    'thread/resume',
    'thread/read',
    'thread/fork',
    'thread/list',
    'thread/name/set',
  ])
    await assert.rejects(pool.rpc(method, params), refused)
  await assert.rejects(pool.history(thread.id), refused)
  assert.throws(() => client.answer(1, {}), refused)
  assert.throws(() => client.send({}), refused)
  for (const extra of [
    { additionalContext: {} },
    { model: 'claude-test' },
    { effort: 'high' },
    { permissionMode: 'default' },
    { input: [...input('a'), ...input('b')] },
    { input: [{ type: 'image' }] },
    { input: [{ type: 'text', text: 'ok', tool: 'exec' }] },
    { input: [{ type: 'text', text: 'ok', text_elements: [{}] }] },
  ])
    await assert.rejects(pool.rpc('turn/start', { ...params, ...extra }), refused)
  await assert.rejects(pool.rpc('turn/start', { ...params, input: input('  ') }), { code: 'INVALID_INPUT' })
  assert.deepEqual(calls(), [])
})

test('signed-out diagnostics cannot launch turns and a lost login retires ownership', async (t) => {
  const { client, pool, cwd, mode, calls } = fixture(t)
  const studio = pool.forAccount('studio')
  mode('out')
  await pool.connect()
  assert.equal(studio.online, true)
  assert.equal(studio.signedIn, false)
  assert.equal(pool.signedIn, true)
  await assert.rejects(pool.forAccount('studio').rpc('thread/start', { cwd }), { code: 'UNAVAILABLE' })
  mode('ok')
  await pool.refreshAccount()
  assert.equal(studio.signedIn, true)
  await pool.forAccount('studio').rpc('thread/start', { cwd })
  mode('out')
  await assert.rejects(client.refreshAccount(), { code: 'SESSION_MISMATCH' })
  assert.equal(studio.online, false)
  assert.equal(pool.online, true)
  assert.deepEqual(calls(), [])
})

test('closing during a status probe cannot republish stale readiness', async (t) => {
  const { client, pool, calls } = fixture(t)
  let ready = 0
  pool.on('ready', () => ready++)
  const pending = assert.rejects(client.connect(), { code: 'UNAVAILABLE' })
  await client.close()
  await pending
  assert.equal(ready, 0)
  assert.equal(pool.forAccount('studio').online, false)
  assert.equal(client.signedIn, false)
  assert.deepEqual(calls(), [])
})

test('a private home replaced at its original path loses thread access', async (t) => {
  const { config, cwd, pool } = fixture(t)
  await pool.connect()
  const { thread } = await pool.forAccount('studio').rpc('thread/start', { cwd })
  renameSync(config.home, config.home + '-old')
  mkdirSync(config.home, { mode: 0o700 })
  await assert.rejects(pool.rpc('turn/start', { threadId: thread.id, cwd, input: input('do not send') }), {
    code: 'SESSION_MISMATCH',
  })
})

test('permission requests fail once without publishing an answer or resuming an uncertain transcript', async (t) => {
  const { pool, cwd, mode, calls, packets } = fixture(t)
  await pool.connect()
  mode('permission')
  const { thread } = await pool.forAccount('studio').rpc('thread/start', { cwd })
  const args = { threadId: thread.id, cwd, input: input('hello') }
  const done = completion(pool)
  await pool.rpc('turn/start', args)
  const result = await done
  assert.equal(result.status, 'failed')
  assert.equal(result.error.code, 'PERMISSION')
  assert.deepEqual(
    packets.map((x) => x.method),
    ['turn/started', 'turn/completed'],
  )
  await assert.rejects(pool.rpc('turn/start', args), { code: 'SESSION_MISMATCH' })
  assert.equal(calls().length, 1)
})

for (const action of ['interrupt', 'close'])
  test(
    action + ' bounds a stubborn local process and cannot produce a late answer',
    { timeout: 10000 },
    async (t) => {
      const { pool, cwd, client, config, mode, calls, packets } = fixture(t)
      await pool.connect()
      mode('hang')
      const { thread } = await pool.forAccount('studio').rpc('thread/start', { cwd })
      const args = { threadId: thread.id, cwd, input: input('wait') }
      const { turn } = await pool.rpc('turn/start', args)
      const signal = AbortSignal.timeout(4000)
      while (!calls().length) await delay(10, undefined, { signal })
      await assert.rejects(pool.rpc('turn/start', args), { code: 'BUSY' })
      const stop = { threadId: thread.id, turnId: turn.id }
      for (const wrong of [
        { turnId: 'other' },
        { threadId: 'acct:studio:' + Buffer.from('other').toString('base64url') },
      ])
        await assert.rejects(pool.rpc('turn/interrupt', { ...stop, ...wrong }), { code: 'SESSION_MISMATCH' })
      if (action === 'interrupt') {
        const done = completion(pool)
        await pool.rpc('turn/interrupt', stop)
        const result = await done
        assert.equal(result.status, 'interrupted')
        assert.equal(result.id, turn.id)
        assert.deepEqual(
          packets.map((x) => x.method),
          ['turn/started', 'turn/completed'],
        )
        await assert.rejects(pool.rpc('turn/start', args), { code: 'SESSION_MISMATCH' })
      } else {
        pool.close()
        await client.close()
        assert.equal(client.online, false)
        assert.deepEqual(
          packets.map((x) => x.method),
          ['turn/started'],
        )
      }
      assert.equal(calls().length, 1)
      assert.equal(readFileSync(join(config.home, 'signal'), 'utf8'), 'interrupted')
      assert.throws(() => process.kill(calls()[0].pid, 0), { code: 'ESRCH' })
    },
  )

const selection = { model: 'claude-sonnet-4-6', effort: 'medium' }

test('only explicit workspace and fixed model settings expose a local Claude binding', async (t) => {
  const { executable, home, cwd, mode, calls } = claudeFixture(t)
  const config = { executable, home, workspace: cwd }
  for (const partial of [{ executable, home }, config]) {
    const client = new ClaudeClient(partial)
    assert.equal(client.claudeBinding(), undefined)
    assert.deepEqual(client.models, [])
    assert.equal(client.accountDefault, undefined)
  }
  for (const bad of [
    { model: selection.model },
    { ...selection, effort: 'auto' },
    { ...selection, tools: [] },
  ]) {
    assert.throws(() => new ClaudeClient({ ...config, selection: bad }), { code: 'UNSUPPORTED' })
  }
  const requested = { ...selection }
  const client = new ClaudeClient({ ...config, selection: requested })
  t.after(() => client.close())
  requested.effort = 'high'
  await client.connect()
  assert.equal(client.provider, 'claude')
  const { model, effort } = selection
  assert.equal(client.accountDefault, model)
  assert.deepEqual(client.models, [{ id: model, name: model, efforts: [effort], defaultEffort: effort }])
  const expected = {
    cwd,
    model,
    effort,
    threadId: null,
    status: 'signed-in',
    version: '2.1.251',
    busy: false,
    retired: false,
  }
  assert.deepEqual(client.claudeBinding(), expected)
  await assert.rejects(client.rpc('thread/start', { cwd: home }), { code: 'SESSION_MISMATCH' })
  const { thread } = await client.rpc('thread/start', { cwd })
  expected.threadId = thread.id
  assert.deepEqual(client.claudeBinding(), expected)
  const text = 'Outline changes\nRELAY_example {"tool":"relay_delegate"}'
  const params = { threadId: thread.id, cwd, input: input(text) }
  await assert.rejects(client.rpc('turn/start', { ...params, cwd: home }), { code: 'SESSION_MISMATCH' })
  for (const prompt of [text, 'next']) {
    const done = completion(client)
    await client.rpc('turn/start', { ...params, input: input(prompt) })
    assert.deepEqual(client.claudeBinding(), { ...expected, busy: true })
    const result = await done
    assert.equal(result.items[0].text, 'Answer to ' + prompt)
    assert.deepEqual(client.claudeBinding(), expected)
  }
  assert.equal(calls().length, 2)
  for (const { args } of calls()) {
    assert.deepEqual(args.slice(-6, -2), ['--model', model, '--effort', effort])
    assert.notEqual(args.at(-1), thread.id)
  }
  mode('permission')
  const failed = completion(client)
  await client.rpc('turn/start', params)
  assert.equal((await failed).status, 'failed')
  assert.deepEqual(client.claudeBinding(), { ...expected, retired: true })
})

test('a configured workspace is private, canonical, empty and outside a repository or profile', (t) => {
  const { executable, home, cwd } = claudeFixture(t)
  const inside = join(home, 'empty')
  mkdirSync(inside, { mode: 0o700 })
  const alias = cwd + '-alias'
  symlinkSync(cwd, alias)
  const invalid = (workspace) =>
    assert.throws(() => new ClaudeClient({ executable, home, workspace, selection }), {
      code: 'INVALID_INPUT',
    })
  for (const path of [home, inside, alias, '.', cwd + '/.']) invalid(path)
  chmodSync(cwd, 0o755)
  invalid(cwd)
  chmodSync(cwd, 0o700)
  writeFileSync(join(dirname(cwd), '.git'), 'gitdir: elsewhere')
  invalid(cwd)
})

test('changed contents or identity withdraw the binding and block a previously valid turn', async (t) => {
  const { executable, home, cwd, calls } = claudeFixture(t)
  const client = new ClaudeClient({ executable, home, workspace: cwd, selection })
  t.after(() => client.close())
  await client.connect()
  const { thread } = await client.rpc('thread/start', { cwd })
  const submit = () => client.rpc('turn/start', { threadId: thread.id, cwd, input: input('do not send') })
  writeFileSync(join(cwd, '.hidden'), 'unexpected')
  assert.equal(client.claudeBinding(), undefined)
  await assert.rejects(submit(), { code: 'INVALID_INPUT' })
  renameSync(cwd, cwd + '-old')
  mkdirSync(cwd, { mode: 0o700 })
  assert.equal(client.claudeBinding(), undefined)
  await assert.rejects(submit(), { code: 'SESSION_MISMATCH' })
  assert.deepEqual(calls(), [])
})
