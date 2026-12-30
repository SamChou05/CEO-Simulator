import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import test from 'node:test'
import { createAcpHelpers } from '../server/providers/acp/index.mjs'

// Self-contained, scripted local clients. Do not use a signed-in CLI or call
// a provider. Check the actual child environment, flags and protocol.
async function script() {
  const fs = await import('node:fs')
  const readline = await import('node:readline')
  const { HOME, COPILOT_HOME, GROK_HOME } = process.env
  const file = (path) => HOME + '/' + path
  const args = process.argv.slice(2)
  const provider = COPILOT_HOME ? 'copilot' : 'grok'
  const behavior = fs.existsSync(file('mode')) ? fs.readFileSync(file('mode'), 'utf8') : 'ok'
  const check = (value) => {
    if (!value) process.exit(2)
  }
  check((COPILOT_HOME || GROK_HOME) === file('.' + provider))
  check(!Object.keys(process.env).some((key) => /TOKEN|API_KEY|RELAY_|GIT_|NODE_OPTIONS|XAI_/.test(key)))
  check(!fs.readdirSync('.').length)
  const log = (line) => fs.appendFileSync(file('log'), line + '\n')
  log(process.cwd())
  if (args[0] === 'login') {
    check(args.join(' ') === (COPILOT_HOME ? 'login --web-flow' : 'login --oauth'))
    if (behavior === 'wait') return setInterval(() => {}, 10000)
    fs.writeFileSync(file(COPILOT_HOME ? '.copilot/config.json' : '.grok/auth.json'), 'native')
    return
  }
  if (COPILOT_HOME)
    check(
      ['--acp', '--stdio', '--available-tools=ask_user', '--no-ask-user', '--disable-builtin-mcps'].every(
        (flag) => args.includes(flag),
      ),
    )
  else {
    check(args.slice(-2).join(' ') === 'agent stdio' && args.includes('--no-subagents'))
    check(fs.readFileSync(file('.grok/config.toml'), 'utf8').includes('action = "deny", tool = "any"'))
  }
  const send = (packet) => console.log(JSON.stringify({ jsonrpc: '2.0', ...packet }))
  const sessionId = 'fresh'
  const update = (update) => send({ method: 'session/update', params: { sessionId, update } })
  const config = (value) => ({
    configOptions: [
      {
        id: 'model',
        type: 'select',
        currentValue: value,
        options: [
          { options: [{ value: 'first' }, { value: 'second' }] },
          { value: 'auto' },
          { value: 'bad\nmodel' },
        ],
      },
    ],
  })
  for await (const line of readline.createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line)
    log(method)
    if (method === 'initialize') {
      if (COPILOT_HOME) check(params.clientCapabilities._meta['github.com/copilot'].interactive === false)
      send({
        id,
        result: {
          protocolVersion: 1,
          ...(COPILOT_HOME
            ? {
                agentInfo: { name: behavior === 'wrong' ? 'other' : provider },
                agentCapabilities: {},
              }
            : {
                authMethods: [{ id: 'grok.com', name: 'Grok Build' }],
                agentCapabilities: { _meta: { 'x.ai/capabilities': {} } },
              }),
        },
      })
    }
    if (method === 'session/new') {
      check(params.cwd === process.cwd() && !params.mcpServers.length)
      if (GROK_HOME) check(params._meta.yoloMode === false && params._meta.autoMode === false)
      if (behavior === 'logout') send({ id, error: { code: -32000, message: 'sensitive login diagnostic' } })
      else
        send({
          id,
          result: {
            sessionId,
            modes: { currentModeId: behavior === 'auto' ? 'always-approve' : 'default' },
            ...(COPILOT_HOME
              ? config('first')
              : {
                  models: {
                    currentModelId: args[0] === '--model' ? args[1] : 'first',
                    availableModels: [{ modelId: 'first' }, { modelId: 'second' }],
                  },
                }),
          },
        })
    }
    if (method === 'session/set_config_option') {
      check(params.value === 'second' && params.sessionId === sessionId)
      send({ id, result: config(behavior === 'fallback' ? 'first' : 'second') })
    }
    if (method === 'session/prompt') {
      check(args[0] === '--model' && args[1] === 'second' && params.prompt[0].text === 'brief')
      if (behavior === 'wait') continue
      if (behavior === 'deny')
        send({
          id: 42,
          method: 'session/request_permission',
          params: { sessionId, options: [{ kind: 'allow_once', optionId: 'allow' }] },
        })
      if (behavior === 'tool') update({ sessionUpdate: 'tool_call' })
      if (behavior === 'switch') update({ sessionUpdate: 'config_option_update', ...config('first') })
      if (behavior === 'change') fs.writeFileSync(file('relay-login'), 'other')
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello ' } })
      update({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: behavior === 'secret' ? 'ghp_' + 'a'.repeat(32) : provider },
      })
      send({ id, result: { stopReason: behavior === 'partial' ? 'max_tokens' : 'end_turn' } })
    }
  }
}

function fixture(t, provider = 'copilot') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-acp-test-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cli = join(root, 'cli')
  writeFileSync(cli, '#!' + process.execPath + '\n(' + script.toString() + ')()\n', { mode: 0o700 })
  const env = {
    HOME: root,
    RELAY_COPILOT_BIN: cli,
    RELAY_GROK_BIN: cli,
    GH_TOKEN: 'fake',
    XAI_API_KEY: 'fake',
  }
  const local = (name) => createAcpHelpers([provider], env, name)
  const helper = local('work')
  t.after(() => helper.close())
  const [row] = helper.rows
  const home = join(root, '.relay', 'acp', provider, 'work')
  const mode = (state) => writeFileSync(join(home, 'mode'), state)
  const log = () => readFileSync(join(home, 'log'), 'utf8')
  const answer = (options = {}) =>
    helper.answer(row, [], { model: 'second', prompt: 'brief', job: {}, confirm() {}, ...options })
  return { root, cli, home, helper, row, local, mode, log, answer }
}

for (const provider of ['copilot', 'grok']) {
  test(provider + ' subscription uses only the dedicated native profile and verified model', async (t) => {
    const { home, helper, row, local, log, answer } = fixture(t, provider)
    await helper.refresh([])
    assert.equal(row.state, 'Sign in required')
    assert.ok(!existsSync(join(home, 'log')))
    await helper.login(provider, [])
    assert.equal(row.state, 'Ready')
    assert.deepEqual(
      row.models.map((item) => item.id),
      ['first', 'second'],
    )
    assert.ok(!log().includes('session/prompt'))
    const generation = row.generation
    await helper.refresh([])
    assert.equal(row.generation, generation)
    let calls = 0
    assert.equal(
      await answer({
        confirm() {
          calls++
        },
      }),
      'hello ' + provider,
    )
    assert.equal(calls, 1)
    assert.equal(log().split('session/prompt').length, 2)
    for (const path of log()
      .split('\n')
      .filter((line) => line.startsWith('/')))
      assert.ok(!existsSync(path))
    assert.ok(!JSON.stringify(row).includes(home))
    const restart = local('work')
    const other = local('other')
    await restart.refresh([])
    await other.refresh([])
    assert.equal(restart.rows[0].state, 'Ready')
    assert.equal(other.rows[0].state, 'Sign in required')
    await helper.login(provider, [])
    assert.notEqual(row.generation, generation)
    await assert.rejects(
      restart.answer(restart.rows[0], [], { model: 'second', prompt: 'brief', job: {}, confirm() {} }),
    )
    restart.close()
    other.close()
  })
}

test('explicit opt-in, installed CLI trust and name validation', async (t) => {
  const { cli, helper, row, home } = fixture(t)
  assert.deepEqual(createAcpHelpers().rows, [])
  assert.throws(() => createAcpHelpers(['other']))
  assert.throws(() => createAcpHelpers(['copilot'], {}, '../bad'))
  chmodSync(cli, 0o777)
  await helper.refresh()
  assert.equal(row.state, 'Check CLI and profile')
  assert.ok(!existsSync(home))
  rmSync(cli)
  await helper.refresh()
  assert.equal(row.state, 'Install CLI')
})

test('logout, unverified mode or CLI, changed login and wrong model cannot submit', async (t) => {
  const { helper, row, mode, answer, log, home } = fixture(t)
  await helper.login('copilot', [])
  for (const behavior of ['logout', 'wrong', 'auto', 'fallback']) {
    mode(behavior)
    await assert.rejects(answer(), /did not confirm/)
    assert.equal(row.state, behavior === 'logout' ? 'Sign in required' : 'Check CLI and profile')
    mode('ok')
    await helper.refresh()
  }
  await assert.rejects(answer({ model: 'auto' }))
  await assert.rejects(answer({ prompt: 'ghp_' + 'x'.repeat(32) }))
  writeFileSync(join(home, '.copilot', 'config.json'), 'other account')
  await assert.rejects(answer())
  assert.ok(!log().includes('session/prompt'))
})

test('refuse tool use, permission requests, partial answers, secrets and mid-turn model or login changes', async (t) => {
  const { helper, row, mode, answer } = fixture(t)
  await helper.login('copilot', [])
  for (const behavior of ['tool', 'deny', 'partial', 'secret', 'switch', 'change']) {
    mode(behavior)
    await assert.rejects(answer(), /did not confirm/)
    assert.deepEqual(row.models, [])
    mode('ok')
    await helper.refresh()
  }
})

async function until(check) {
  for (let i = 0; i < 200; i++) {
    if (check()) return
    await wait(10)
  }
  assert.fail('subprocess timeout')
}

test('cancellation terminates login and prompt, rejecting their late outcomes', async (t) => {
  const { helper, row, mode, answer, log, home } = fixture(t)
  await helper.refresh()
  mode('wait')
  const login = helper.login('copilot', [])
  await until(() => existsSync(join(home, 'log')))
  helper.cancelLogin('copilot')
  await assert.rejects(login, /Sign-in/)
  assert.equal(row.state, 'Sign in required')
  mode('ok')
  await helper.login('copilot', [])
  const job = {}
  mode('wait')
  const call = answer({ job })
  await until(() => log().includes('session/prompt'))
  await assert.rejects(helper.login('copilot', []), /Wait/)
  job.cancel()
  await assert.rejects(call)
  helper.close()
  await assert.rejects(answer())
})
