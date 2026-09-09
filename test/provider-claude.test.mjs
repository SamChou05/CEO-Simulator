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
