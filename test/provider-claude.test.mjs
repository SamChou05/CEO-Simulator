import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { ClaudeError, createClaudeAdapter } from '../server/providers/claude/index.mjs'

// Executed by Node as a separate, local POSIX process. No CLI discovery,
// account, HTTP, real repository, shell commands or host config are needed.
async function fakeCli() {
  const fs = await import('node:fs')
  const args = process.argv.slice(2)
  const home = process.env.HOME
  const mode = fs.readFileSync(home + '/mode', 'utf8')
  let input = ''
  for await (const text of process.stdin.setEncoding('utf8')) input += text
  const session_id = args.at(-1)
  const cwd = process.cwd()
  const record = {
    args,
    input,
    cwd,
    env: Object.keys(process.env),
    config: process.env.CLAUDE_CONFIG_DIR,
    pid: process.pid,
  }
  const trace = () => fs.appendFileSync(home + '/calls', JSON.stringify(record) + '\n')
  const log = (o) => process.stdout.write(JSON.stringify(o) + '\r\n')
  if (args[0] === '--version') {
    trace()
    if (mode === 'timeout') return setInterval(() => {}, 1000)
    if (mode === 'version-error') process.exitCode = 1
    return console.log((mode === 'old' ? '2.1.168' : '2.1.251') + ' (Claude Code)')
  }
  if (args[0] === 'auth') {
    trace()
    const auth = {
      loggedIn: true,
      authMethod: 'claude.ai',
      apiProvider: 'firstParty',
      email: 'private@example.invalid',
      configDirectory: record.config,
    }
    if (mode === 'out' || mode === 'out-elsewhere') {
      process.exitCode = 1
      auth.loggedIn = false
    }
    if (mode === 'conflict') process.exitCode = 1
    if (mode === 'key') auth.apiKeySource = 'environment'
    if (mode === 'token') auth.authMethod = 'oauth_token'
    if (mode === 'gateway') auth.apiProvider = 'bedrock'
    if (mode === 'different-home' || mode === 'out-elsewhere') auth.configDirectory += '-elsewhere'
    if (mode === 'malformed') return console.log('untrusted raw diagnostic')
    if (mode === 'huge') return console.log('x'.repeat(20000))
    return log(auth)
  }
  const init = {
    type: 'system',
    subtype: 'init',
    cwd,
    tools: [],
    mcp_servers: [],
    permissionMode: 'default',
    session_id,
    claude_code_version: '2.1.251',
  }
  const result = {
    type: 'result',
    subtype: 'success',
    session_id,
    is_error: false,
    num_turns: 1,
    stop_reason: 'end_turn',
    result: 'Only final text 🧪',
    permission_denials: [],
    total_cost_usd: 0.042,
    usage: {
      input_tokens: 17,
      output_tokens: 0,
      cache_read_input_tokens: 91,
      cache_creation_input_tokens: 10,
    },
  }
  if (mode === 'hang' || mode === 'stubborn') {
    process.on('SIGINT', () => {
      fs.writeFileSync(home + '/signal-' + process.pid, 'SIGINT')
      if (mode === 'hang') {
        log(result)
        process.exit(0)
      }
    })
    log(init)
    trace()
    setInterval(() => {}, 1000)
    return
  }
  trace()
  if (mode === 'invalid') return process.stdout.write('untrusted raw diagnostic\n')
  if (mode === 'binary') return process.stdout.write(Buffer.from([255, 10]))
  if (mode === 'line') return process.stdout.write('a'.repeat(262145))
  if (mode === 'events') return process.stdout.write('\n'.repeat(1025))
  if (mode === 'stdout') {
    for (let i = 0; i < 40; i++) log({ type: 'rate_limit_event', label: 'x'.repeat(60000) })
    return
  }
  if (mode === 'stderr') return process.stderr.write('x'.repeat(65537))
  if (mode === 'no-init') return log(result)
  if (mode === 'tools') init.tools = ['Bash']
  if (mode === 'old') init.claude_code_version = '2.1.168'
  if (mode === 'unknown-version') delete init.claude_code_version
  if (mode === 'mcp') init.mcp_servers = [{ name: 'fake' }]
  if (mode === 'mode') init.permissionMode = 'auto'
  if (mode === 'wrong-cwd') init.cwd += '-elsewhere'
  if (mode === 'wrong-id') init.session_id = 'e8bd8586-38a3-4960-9b3c-1273a9392c19'
  log(init)
  if (mode === 'incomplete') return
  if (mode === 'duplicate-init') log(init)
  if (mode === 'extra-turn') result.num_turns = 2
  if (mode === 'unexpected') log({ type: 'tool_progress', session_id })
  if (mode === 'permission')
    return log({ type: 'control_request', request: { subtype: 'can_use_tool' }, session_id })
  if (mode === 'permission-event') log({ type: 'system', subtype: 'permission_denied', session_id })
  if (mode === 'denied') result.permission_denials.push({ tool_name: 'Bash' })
  if (mode === 'unknown-usage') {
    result.usage = {
      input_tokens: -1,
      output_tokens: '15',
      cache_read_input_tokens: Number.MAX_SAFE_INTEGER + 1,
      cache_creation_input_tokens: 2.5,
    }
    result.total_cost_usd = 'unknown'
  }
  if (mode === 'partial-usage') {
    result.usage = { input_tokens: 0 }
    result.total_cost_usd = 0
  }
  if (mode === 'selected') {
    // Cache and thinking fixture adapted from T3 Code TurnTokenUsage.test.ts.
    result.usage = {
      input_tokens: 100,
      cache_read_input_tokens: 40,
      cache_creation_input_tokens: 10,
      output_tokens: 20,
      output_tokens_details: { thinking_tokens: 25 },
    }
    const frame = (model, extra = {}) =>
      log({
        type: 'assistant',
        session_id,
        parent_tool_use_id: null,
        message: { model, content: [{ type: 'thinking', thinking: 'private' }] },
        ...extra,
      })
    frame('<synthetic>')
    frame('claude-unbound', { session_id: undefined })
    frame('claude-old', { isReplay: true })
    frame('claude-child', { parent_tool_use_id: 'child' })
    frame('claude-sonnet-4-6')
    frame('claude-sonnet-4-6')
  }
  if (mode === 'overflow') result.usage.input_tokens = Number.MAX_SAFE_INTEGER
  if (mode === 'limited') result.stop_reason = 'max_tokens'
  if (mode === 'failed') {
    result.is_error = true
    result.result = 'untrusted raw diagnostic'
  }
  if (mode === 'wrong-result') result.session_id = 'different'
  if (mode === 'turn-limit') result.subtype = 'error_max_turns'
  if (mode === 'exit') process.exitCode = 1
  if (mode === 'duplicate') log(result)
  log({
    type: 'assistant',
    session_id,
    message: {
      content: [{ type: mode === 'tool-use' ? 'tool_use' : 'text', text: 'intermediate' }],
      usage: { input_tokens: 700 },
    },
  })
  process.stderr.write('untrusted raw diagnostic')
  if (mode !== 'split') return log(result)
  const buf = Buffer.from(JSON.stringify(result))
  const split = buf.indexOf('🧪') + 2
  process.stdout.write(buf.subarray(0, split))
  await new Promise((resolve) => setTimeout(resolve, 10))
  // No trailing newline. The adapter must finish the last frame on close.
  process.stdout.write(buf.subarray(split))
}

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-claude-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'private')
  const cwd = join(root, 'project one')
  const other = join(root, 'project two')
  for (const path of [home, cwd, other]) mkdirSync(path)
  const executable = join(root, 'mock claude.mjs')
  writeFileSync(executable, '#!' + process.execPath + '\nawait (' + fakeCli.toString() + ')()\n', {
    mode: 0o700,
  })
  const config = { executable, home, timeoutMs: 5000 }
  const mode = (value) => writeFileSync(join(home, 'mode'), value)
  const calls = () => {
    try {
      // The interrupt test polls while the child appends. Only a newline
      // commits a record, including when the file has just been created.
      return readFileSync(join(home, 'calls'), 'utf8')
        .split('\n')
        .slice(0, -1)
        .map((line) => JSON.parse(line))
    } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
  }
  mode('split')
  return { config, cwd, other, home, mode, calls }
}

const fails = (code) => (error) => {
  assert.ok(error instanceof ClaudeError)
  assert.equal(error.code, code)
  assert.ok(error.message.length < 180)
  assert.doesNotMatch(error.message, /untrusted|diagnostic|project one|mock claude|prompt-secret/i)
  return true
}

test('one no-tool print turn and exact resume use stdin in the selected checkout', async (t) => {
  const { config, cwd, other, calls, home, mode } = fixture(t)
  const adapter = createClaudeAdapter(config)
  const prompt = '--resume elsewhere\n$(echo prompt-secret)\n/tool 🧪'
  const turn = adapter.startTurn({ cwd, prompt })
  assert.throws(() => adapter.startTurn({ cwd, prompt }), fails('BUSY'))
  const reply = await turn.result
  assert.equal(turn.interrupt(), false)
  assert.match(reply.sessionId, /^[0-9a-f-]{36}$/)
  assert.deepEqual(reply, {
    sessionId: reply.sessionId,
    text: 'Only final text 🧪',
    usage: { inputTokens: 17, outputTokens: 0, cacheReadInputTokens: 91, cacheCreationInputTokens: 10 },
    turnUsage: {
      models: [],
      usageStatus: 'complete',
      inputTokens: 118,
      outputTokens: 0,
      reasoningTokens: null,
    },
    estimatedSessionCostUsd: 0.042,
  })
  const [first] = calls()
  assert.equal(first.input, prompt)
  assert.equal(first.cwd, cwd)
  assert.equal(first.config, join(home, '.claude'))
  // macOS can inject this locale hint after spawn.
  assert.deepEqual(first.env.filter((key) => key !== '__CF_USER_TEXT_ENCODING').sort(), [
    'CLAUDE_CONFIG_DIR',
    'HOME',
    'LANG',
    'PATH',
  ])
  const expected = [
    '--print',
    '--safe-mode',
    '--setting-sources',
    'user',
    '--permission-mode',
    'default',
    '--tools',
    '',
    '--disallowedTools',
    'mcp__*',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--no-chrome',
    '--max-turns',
    '1',
    '--input-format',
    'text',
    '--output-format',
    'stream-json',
    '--verbose',
  ]
  assert.deepEqual(first.args, [...expected, '--session-id', reply.sessionId])
  for (const input of [
    { cwd, prompt },
    { cwd, prompt, sessionId: 'latest' },
    { cwd: other, prompt, sessionId: reply.sessionId },
  ])
    assert.throws(() => adapter.startTurn(input), fails('SESSION_MISMATCH'))
  mode('partial-usage')
  const next = await adapter.startTurn({ cwd, prompt: 'next', sessionId: reply.sessionId }).result
  assert.equal(next.sessionId, reply.sessionId)
  assert.deepEqual(next.usage, {
    inputTokens: 0,
    outputTokens: null,
    cacheReadInputTokens: null,
    cacheCreationInputTokens: null,
  })
  assert.deepEqual(next.turnUsage, {
    models: [],
    usageStatus: 'partial',
    inputTokens: null,
    outputTokens: null,
    reasoningTokens: null,
  })
  assert.equal(next.estimatedSessionCostUsd, 0)
  assert.deepEqual(calls()[1].args, [...expected, '--resume', reply.sessionId])
  assert.equal(calls().length, 2)
  mode('wrong-result')
  await assert.rejects(
    adapter.startTurn({ cwd, prompt, sessionId: reply.sessionId }).result,
    fails('SESSION_MISMATCH'),
  )
  assert.equal(calls().length, 3)
})

test('reject unsupported routing, permission and malformed requests before spawn', async (t) => {
  const { config, cwd, calls } = fixture(t)
  const { startTurn } = createClaudeAdapter(config)
  for (const options of [
    { cwd: '.' },
    { cwd: config.home },
    { cwd: config.executable },
    { cwd: undefined },
    { prompt: '  ' },
    { prompt: '🧪'.repeat(17000) },
    { prompt: 'a\0b' },
    { prompt: '\ud800' },
  ])
    assert.throws(() => startTurn({ cwd, prompt: 'test', ...options }), fails('INVALID_INPUT'))
  for (const unsupported of [
    { model: 'other' },
    { tools: ['read'] },
    { permissionMode: 'auto' },
    { account: 'name' },
    { env: {} },
  ])
    assert.throws(() => startTurn({ cwd, prompt: 'test', ...unsupported }), fails('UNSUPPORTED'))
  assert.throws(() => createClaudeAdapter({ ...config, executable: 'claude' }), fails('INVALID_INPUT'))
  assert.throws(() => startTurn({ cwd, prompt: 'test', sessionId: '--continue' }), fails('SESSION_MISMATCH'))
  const missing = createClaudeAdapter({ ...config, executable: join(config.home, 'missing') })
  await assert.rejects(missing.startTurn({ cwd, prompt: 'test' }).result, fails('UNAVAILABLE'))
  assert.deepEqual(calls(), [])
})

test('only complete terminal evidence survives malformed, oversized, denied and failed streams', async (t) => {
  const { config, cwd, mode } = fixture(t)
  const cases = {
    INVALID_STREAM: ['invalid', 'binary', 'no-init', 'incomplete', 'duplicate-init', 'duplicate'],
    OUTPUT_LIMIT: ['line', 'events', 'stdout', 'stderr'],
    SESSION_MISMATCH: ['wrong-id', 'wrong-cwd', 'wrong-result'],
    PERMISSION: ['tools', 'mode', 'mcp', 'permission', 'permission-event', 'denied'],
    UNSUPPORTED: ['limited', 'tool-use', 'old', 'unknown-version', 'unexpected', 'extra-turn'],
    CLI_ERROR: ['exit', 'failed', 'turn-limit'],
  }
  function run(scenario) {
    mode(scenario)
    return createClaudeAdapter(config).startTurn({ cwd, prompt: 'prompt-secret' }).result
  }
  for (const [code, scenarios] of Object.entries(cases))
    for (const scenario of scenarios) await assert.rejects(run(scenario), fails(code), scenario)
  const reply = await run('unknown-usage')
  assert.equal(reply.usage, null)
  assert.equal(reply.turnUsage.usageStatus, 'unavailable')
  const overflow = await run('overflow')
  assert.equal(overflow.turnUsage.inputTokens, null)
  assert.equal(overflow.turnUsage.usageStatus, 'partial')
  assert.equal(reply.estimatedSessionCostUsd, null)
})

test('interrupt is idempotent, bounded, and never accepts a late success', async (t) => {
  const { config, cwd, mode, calls, home } = fixture(t)
  for (const [index, scenario] of ['hang', 'stubborn'].entries()) {
    mode(scenario)
    const turn = createClaudeAdapter(config).startTurn({ cwd, prompt: 'stop' })
    const outcome = assert.rejects(turn.result, fails('INTERRUPTED'))
    for (let i = 0; i < 200 && calls().length <= index; i++) await delay(10)
    assert.equal(turn.interrupt(), true)
    assert.equal(turn.interrupt(), false)
    await outcome
    const { pid } = calls()[index]
    assert.equal(readFileSync(join(home, 'signal-' + pid), 'utf8'), 'SIGINT')
    assert.equal(turn.interrupt(), false)
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  }
  const timeout = createClaudeAdapter({ ...config, timeoutMs: 50 })
  await assert.rejects(timeout.startTurn({ cwd, prompt: 'stop' }).result, fails('TIMEOUT'))
})

test('explicit Claude diagnostics check the private CLI without a turn, login or account details', async (t) => {
  const { config, mode, calls, home } = fixture(t)
  const adapter = createClaudeAdapter(config)
  assert.deepEqual(calls(), [])
  const cases = Object.entries({
    signed: 'signed-in',
    out: 'signed-out',
    key: 'unsupported-auth',
    token: 'unsupported-auth',
    gateway: 'unsupported-auth',
    'different-home': 'config-mismatch',
    'out-elsewhere': 'config-mismatch',
    malformed: 'unknown',
    huge: 'unknown',
    conflict: 'unknown',
  })
  for (const [name, status] of cases) {
    mode(name)
    assert.deepEqual(await adapter.checkStatus(), { version: '2.1.251', status }, name)
  }
  mode('old')
  assert.deepEqual(await adapter.checkStatus(), { version: '2.1.168', status: 'unsupported-version' })
  mode('version-error')
  assert.deepEqual(await adapter.checkStatus(), { version: null, status: 'unknown' })
  const trace = calls()
  assert.equal(trace.length, 2 * cases.length + 2)
  for (const [i, call] of trace.entries()) {
    assert.deepEqual(call.args, i < 2 * cases.length && i % 2 ? ['auth', 'status'] : ['--version'])
    assert.equal(call.input, '')
    assert.equal(call.config, join(home, '.claude'))
    assert.equal(call.cwd, home)
    assert.deepEqual(call.env.filter((k) => k !== '__CF_USER_TEXT_ENCODING').sort(), [
      'CLAUDE_CONFIG_DIR',
      'HOME',
      'LANG',
      'PATH',
    ])
  }
  mode('timeout')
  assert.deepEqual(await createClaudeAdapter({ ...config, timeoutMs: 50 }).checkStatus(), {
    version: null,
    status: 'unknown',
  })
  assert.deepEqual(
    await createClaudeAdapter({ ...config, executable: join(home, 'missing') }).checkStatus(),
    { version: null, status: 'missing' },
  )
})

test('Claude selection survives resume and stays distinct from observed model and inclusive usage', async (t) => {
  const { config, mode, calls, cwd } = fixture(t)
  for (const model of ['--resume', 'claude-a --dangerous', 'claude-a,b', 'sonnet', null])
    assert.throws(() => createClaudeAdapter({ ...config, selection: { model } }), fails('INVALID_INPUT'))
  const selection = { model: 'claude-opus-4-6', effort: 'high' }
  for (const extra of [{ effort: 'auto' }, { fast: true }, { env: {} }])
    assert.throws(
      () => createClaudeAdapter({ ...config, selection: { ...selection, ...extra } }),
      fails('UNSUPPORTED'),
    )
  assert.deepEqual(calls(), [])
  const adapter = createClaudeAdapter({ ...config, selection })
  mode('selected')
  const first = await adapter.startTurn({ cwd, prompt: 'first' }).result
  assert.deepEqual(first.turnUsage, {
    models: ['claude-sonnet-4-6'],
    usageStatus: 'complete',
    inputTokens: 150,
    outputTokens: 20,
    reasoningTokens: 20,
  })
  assert.equal(first.usage.inputTokens, 100)
  assert.doesNotMatch(JSON.stringify(first), /private|synthetic|child|old/)
  selection.effort = 'max'
  mode('partial-usage')
  const second = await adapter.startTurn({ cwd, prompt: 'second', sessionId: first.sessionId }).result
  assert.deepEqual(second.turnUsage.models, [])
  assert.equal(calls().length, 2)
  for (const [i, call] of calls().entries()) {
    assert.deepEqual(call.args.slice(-6), [
      '--model',
      'claude-opus-4-6',
      '--effort',
      'high',
      i ? '--resume' : '--session-id',
      first.sessionId,
    ])
  }
})

test('two private Claude homes keep concurrent diagnostics and session ownership separate', async (t) => {
  const a = fixture(t)
  const b = fixture(t)
  a.mode('signed')
  b.mode('out')
  const left = createClaudeAdapter(a.config)
  const right = createClaudeAdapter(b.config)
  const snapshots = await Promise.all([left.checkStatus(), right.checkStatus()])
  assert.deepEqual(
    snapshots.map((row) => row.status),
    ['signed-in', 'signed-out'],
  )
  b.mode('signed')
  assert.equal((await right.checkStatus()).status, 'signed-in')
  const request = { cwd: a.cwd, prompt: 'same checkout' }
  const [first, second] = await Promise.all([left.startTurn(request).result, right.startTurn(request).result])
  assert.notEqual(first.sessionId, second.sessionId)
  assert.throws(() => right.startTurn({ ...request, sessionId: first.sessionId }), fails('SESSION_MISMATCH'))
  assert.throws(() => left.startTurn({ ...request, sessionId: second.sessionId }), fails('SESSION_MISMATCH'))
  for (const fixture of [a, b]) {
    assert.equal(fixture.calls().filter((call) => call.args.includes('--print')).length, 1)
    assert.ok(fixture.calls().every((call) => call.config === join(fixture.home, '.claude')))
  }
})
