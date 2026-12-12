import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { connectAntigravity } from '../server/providers/antigravity/index.mjs'

const executable = '/fixture/Antigravity CLI/agy'
const cwd = '/fixture/checkout'
const home = '/fixture/account-a'
const binding = { provider: 'antigravity', accountId: 'local-a', cwd, sessionId: 'native-42' }
const hello = {
  protocolVersion: 1,
  agentInfo: { name: 'Antigravity ACP Server', version: 'fixture' },
  agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } },
  authMethods: [{ id: 'oauth-personal', name: 'Google' }],
}

// Inject both ends of the pipes. No provider command or shell is ever run.
function fixture(t, options = {}) {
  const child = Object.assign(new EventEmitter(), {
    pid: 123,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    signals: [],
    kill(signal) {
      this.signals.push(signal)
      if (!this.stubborn || signal === 'SIGKILL') this.emit('exit', null, signal)
    },
  })
  const sent = []
  child.stdin.on('data', (data) => {
    const line = data.toString()
    assert.ok(line.endsWith('\n'))
    assert.equal(line.trim().split('\n').length, 1)
    sent.push(JSON.parse(line))
  })
  const launch = t.mock.fn(() => child)
  const ready = connectAntigravity({
    executable,
    cwd,
    home,
    accountId: binding.accountId,
    launch,
    ...options,
  })
  const send = (packet) => child.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n')
  const reply = (result) => send({ id: sent.at(-1).id, result })
  const update = (text, sessionId = binding.sessionId, sessionUpdate = 'agent_message_chunk') => ({
    method: 'session/update',
    params: { sessionId, update: { sessionUpdate, content: { type: 'text', text } } },
  })
  async function connected(response = hello) {
    reply(response)
    return ready
  }
  async function active() {
    const client = await connected()
    const creating = client.newSession()
    reply({ sessionId: binding.sessionId })
    await creating
    return client
  }
  t.after(() => child.emit('exit', 0))
  return { launch, child, sent, ready, send, reply, update, connected, active }
}

test('native stdio session, chunk framing, single-flight text and explicit close', async (t) => {
  const f = fixture(t)
  assert.deepEqual(f.launch.mock.calls[0].arguments, [
    executable,
    ['acp'],
    {
      cwd,
      shell: false,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' },
    },
  ])
  assert.deepEqual(f.sent, [
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'Relay', version: '0.1.0' } },
    },
  ])
  const client = await f.connected()
  await assert.rejects(client.prompt('before session'), { code: 'session_required' })
  const opened = client.newSession()
  assert.deepEqual(f.sent[1], {
    jsonrpc: '2.0',
    id: 2,
    method: 'session/new',
    params: { cwd, mcpServers: [] },
  })
  await assert.rejects(client.newSession(), { code: 'busy' })
  f.reply({ sessionId: binding.sessionId })
  assert.deepEqual(await opened, binding)
  const response = client.prompt('explain\nthis')
  assert.deepEqual(f.sent[2], {
    jsonrpc: '2.0',
    id: 3,
    method: 'session/prompt',
    params: { sessionId: binding.sessionId, prompt: [{ type: 'text', text: 'explain\nthis' }] },
  })
  await assert.rejects(client.prompt('do not steer'), { code: 'busy' })
  f.send(f.update('other account', 'other-session'))
  f.send(f.update('private', binding.sessionId, 'agent_thought_chunk'))
  f.send(f.update('ignore', binding.sessionId, 'tool_call'))
  const wire = Buffer.from(
    [f.update('A 🌿'), f.update(' grows'), { id: 3, result: { stopReason: 'end_turn' } }, f.update('late')]
      .map((packet) => JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n')
      .join(''),
  )
  const split = wire.indexOf('🌿') + 1
  f.child.stdout.write(wire.subarray(0, split))
  f.child.stdout.write(wire.subarray(split))
  assert.deepEqual(await response, { text: 'A 🌿 grows', stopReason: 'end_turn', denied: 0 })
  const again = client.prompt('second')
  f.reply({ stopReason: 'max_tokens' })
  assert.equal((await again).stopReason, 'max_tokens')
  const done = client.close()
  assert.equal(client.close(), done)
  await assert.rejects(client.prompt('during close'), { code: 'closed' })
  assert.deepEqual(f.sent.at(-1), {
    jsonrpc: '2.0',
    id: 5,
    method: 'session/close',
    params: { sessionId: binding.sessionId },
  })
  f.reply({})
  await done
  await client.close()
  assert.deepEqual(f.child.signals, ['SIGTERM'])
  await assert.rejects(client.prompt('stale'), { code: 'closed' })
})

test('resume pins provider, account and checkout without creating a replacement or replaying history', async (t) => {
  const f = fixture(t)
  const client = await f.connected()
  for (const change of [
    { provider: 'other' },
    { accountId: 'another' },
    { cwd: '/other' },
    { sessionId: '' },
  ])
    await assert.rejects(client.resumeSession({ ...binding, ...change }), { code: 'binding' })
  const restoring = client.resumeSession(binding)
  assert.deepEqual(f.sent[1], {
    jsonrpc: '2.0',
    id: 2,
    method: 'session/resume',
    params: { cwd, sessionId: binding.sessionId, mcpServers: [] },
  })
  f.send(f.update('old text'))
  f.reply({})
  assert.deepEqual(await restoring, binding)
  const turn = client.prompt('next')
  f.send(f.update('new text'))
  f.reply({ stopReason: 'end_turn' })
  assert.equal((await turn).text, 'new text')
  const closing = client.close()
  f.send({ id: 4, error: { code: -32002, message: 'session missing' } })
  await closing
  assert.equal(client.closed, true)
})

test('load or unknown capabilities never imply resume or close', async (t) => {
  const f = fixture(t)
  const client = await f.connected({
    ...hello,
    agentCapabilities: { loadSession: true, sessionCapabilities: { resume: true, close: null, other: {} } },
  })
  assert.deepEqual(client.capabilities, {
    newSession: true,
    text: true,
    cancel: true,
    resumeSession: false,
    closeSession: false,
  })
  await assert.rejects(client.resumeSession(binding), { code: 'unsupported' })
  const opening = client.newSession()
  f.reply({ sessionId: 'new' })
  await opening
  await client.close()
  assert.deepEqual(
    f.sent.map((r) => r.method),
    ['initialize', 'session/new'],
  )
})

test('permission requests only select a unique reject_once and never call client tools', async (t) => {
  const f = fixture(t)
  const client = await f.active()
  const turn = client.prompt('review')
  const sessionId = binding.sessionId
  const options = [
    { optionId: 'deny', kind: 'allow_once', name: 'Reject' },
    { optionId: 'r', kind: 'reject_once', name: 'No' },
  ]
  const request = {
    id: 3,
    method: 'session/request_permission',
    params: { sessionId, options, toolCall: { toolCallId: 'tool', rawInput: 'secret' } },
  }
  f.send(request)
  assert.deepEqual(f.sent.at(-1), {
    jsonrpc: '2.0',
    id: 3,
    result: { outcome: { outcome: 'selected', optionId: 'r' } },
  })
  for (const method of ['terminal/create', 'fs/read_text_file', 'fs/write_text_file', '_unknown']) {
    f.send({ id: 'server', method, params: { sessionId, path: 'secret' } })
    assert.equal(f.sent.at(-1).error.code, -32601)
  }
  assert.equal(client.cancel(), true)
  assert.equal(client.cancel(), false)
  assert.deepEqual(f.sent.at(-1), { jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } })
  f.send(request)
  assert.deepEqual(f.sent.at(-1).result, { outcome: { outcome: 'cancelled' } })
  f.send({ id: 3, result: { stopReason: 'cancelled' } })
  assert.deepEqual(await turn, { text: '', denied: 1, stopReason: 'cancelled' })
  assert.equal(client.cancel(), false)
  assert.doesNotMatch(JSON.stringify(f.sent), /secret|oauth-personal|local-a/)
})

test('ambiguous denial options cancel the turn, a timeout never confirms cancellation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture(t, { timeoutMs: 50 })
  const client = await f.active()
  const turn = client.prompt('review')
  f.send({
    id: 'permission',
    method: 'session/request_permission',
    params: {
      sessionId: binding.sessionId,
      options: [
        { kind: 'reject_always', optionId: 'persistent' },
        { kind: 'reject_once', optionId: 'a' },
        { kind: 'allow_once', optionId: 'a' },
      ],
    },
  })
  assert.equal(f.sent.at(-2).method, 'session/cancel')
  assert.deepEqual(f.sent.at(-1).result, { outcome: { outcome: 'cancelled' } })
  t.mock.timers.tick(50)
  await assert.rejects(turn, { code: 'timeout' })
  assert.equal(client.closed, true)
})

test('a silent executable is never connected and a stubborn process is reaped', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture(t, { timeoutMs: 50 })
  f.child.stubborn = true
  t.mock.timers.tick(50)
  await assert.rejects(f.ready, { code: 'unsupported_client', message: /supports agy acp/ })
  assert.equal(f.child.stdout.destroyed, true)
  assert.equal(f.child.stdin.destroyed, true)
  t.mock.timers.tick(500)
  assert.deepEqual(f.child.signals, ['SIGTERM', 'SIGKILL'])
})

test('reject relative paths, injected flags, environment overrides and unsupported controls before launch', async (t) => {
  for (const [options, code] of [
    [{ cwd: '.' }, 'invalid'],
    [{ home: '' }, 'invalid'],
    [{ executable: 'agy' }, 'invalid'],
    [{ timeoutMs: 0 }, 'invalid'],
    [{ env: {} }, 'unsupported'],
    [{ args: ['--login'] }, 'unsupported'],
    [{ model: 'model' }, 'unsupported'],
  ]) {
    const f = fixture(t, options)
    await assert.rejects(f.ready, { code })
    assert.equal(f.launch.mock.callCount(), 0)
  }
})

test('a different returned session or auto-approving mode cannot be prompted', async (t) => {
  for (const [result, code] of [
    [{ sessionId: 'another' }, 'protocol'],
    [{ modes: { currentModeId: 'accept-edits' } }, 'unsupported'],
    [{ configOptions: [{ id: 'mode', currentValue: 'auto' }] }, 'unsupported'],
  ]) {
    const f = fixture(t)
    const client = await f.connected()
    const pending = client.resumeSession(binding)
    f.reply(result)
    await assert.rejects(pending, { code })
    assert.equal(client.closed, true)
    assert.equal(f.sent.length, 2)
  }
  const f = fixture(t)
  const client = await f.active()
  f.send({
    method: 'session/update',
    params: {
      sessionId: binding.sessionId,
      update: { sessionUpdate: 'current_mode_update', currentModeId: 'auto' },
    },
  })
  await assert.rejects(client.prompt('next'), { code: 'closed' })
})

test('separate transports isolate identical session IDs, and closing a busy client never reports success', async (t) => {
  const a = fixture(t)
  const b = fixture(t, { accountId: 'local-b', home: '/fixture/account-b' })
  const first = await a.active()
  const second = await b.active()
  const stopped = first.prompt('first turn')
  const live = second.prompt('second turn')
  a.send(a.update('partial'))
  b.send(b.update('separate'))
  await first.close()
  await assert.rejects(stopped, { code: 'closed' })
  assert.equal(second.closed, false)
  b.reply({ stopReason: 'end_turn' })
  assert.equal((await live).text, 'separate')
  assert.doesNotMatch(JSON.stringify(b.sent), /first turn|partial|account-a/)
})

test('wrong implementation, protocol version or missing executable fails before session creation', async (t) => {
  for (const patch of [
    { protocolVersion: 2 },
    { agentInfo: { name: 'other' } },
    { agentCapabilities: null },
  ]) {
    const f = fixture(t)
    await assert.rejects(f.connected({ ...hello, ...patch }), { code: 'unsupported_client' })
    assert.equal(f.sent.length, 1)
    assert.deepEqual(f.child.signals, ['SIGTERM'])
  }
  const f = fixture(t)
  f.child.emit('error', new Error('secret path'))
  await assert.rejects(f.ready, { code: 'unsupported_client' })
})

test('authentication and missing-session errors do not expose diagnostics, retry, or sign in', async (t) => {
  for (const [code, expected] of [
    [-32000, 'authentication_required'],
    [-32002, 'session_missing'],
    [-32603, 'rejected'],
  ]) {
    const f = fixture(t)
    const client = await f.connected()
    const pending = client.resumeSession(binding)
    f.send({ id: 2, error: { code, message: 'secret', data: { secret: 'never surface' } } })
    await assert.rejects(pending, (err) => err.code === expected && !err.stack.includes('secret'))
    assert.deepEqual(
      f.sent.map((r) => r.method),
      ['initialize', 'session/resume'],
    )
    assert.equal(client.closed, true)
  }
})

test('bound prompts, partial lines, message counts and aggregated text, and reject malformed frames', async (t) => {
  for (const [code, inject] of [
    ['limit', (f) => f.child.stdout.write(Buffer.alloc(1024 * 1024 + 1, 65))],
    [
      'limit',
      (f) => {
        for (let i = 0; i < 3; i++) f.send(f.update('x'.repeat(400000)))
      },
    ],
    [
      'limit',
      (f) => {
        for (let i = 0; i < 4097; i++) f.send({ method: '_unknown' })
      },
    ],
    ['protocol', (f) => f.child.stdout.write(Buffer.from([255, 10]))],
    ['protocol', (f) => f.send({ id: 4, result: { stopReason: 'end_turn' } })],
    ['protocol', (f) => f.send({ id: 3, error: { code: 1 }, result: { stopReason: 'end_turn' } })],
    ['unsupported', (f) => f.reply({ stopReason: 'unknown' })],
    ['closed', (f) => f.child.emit('exit', 1)],
  ]) {
    const f = fixture(t)
    const client = await f.active()
    await assert.rejects(client.prompt('x'.repeat(128 * 1024 + 1)), { code: 'limit' })
    const turn = client.prompt('brief')
    inject(f)
    await assert.rejects(turn, { code })
    assert.equal(client.closed, true)
  }
})
