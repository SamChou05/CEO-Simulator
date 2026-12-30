// Run explicitly after npm ci --prefix scripts/claude-local --omit=optional.
// Real Agent SDK talking only to a scripted executable. No paid requests.
import assert from 'node:assert/strict'
import test from 'node:test'
import { homedir, tmpdir } from 'node:os'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { personalClaude } from '../scripts/claude-local/adapter.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'
import { relayServer } from './helpers/relay-server.mjs'
import { poll } from './helpers/loopback-host.mjs'

async function scripted() {
  const fs = await import('node:fs')
  const { createInterface } = await import('node:readline')
  const env = process.env
  const dir = env.CLAUDE_CONFIG_DIR
  const args = process.argv.slice(2)
  if (
    !dir.startsWith(env.HOME + '/.relay/claude-interactive/') ||
    env.ANTHROPIC_API_KEY ||
    env.CLAUDE_CODE_OAUTH_TOKEN ||
    env.CODEX_HOME ||
    env.ANTHROPIC_BASE_URL
  )
    process.exit(2)
  const mode = fs.existsSync(dir + '/mode') ? fs.readFileSync(dir + '/mode', 'utf8') : 'out'
  const user = dir.split('/').at(-1)
  const email = (mode === 'changed' ? 'changed' : user) + '@example.invalid'
  const log = (row) => console.log(JSON.stringify(row))
  if (args[0] === '--version') return console.log('2.1.326 (Claude Code)')
  if (args.join(' ') === 'auth login --claudeai') return fs.writeFileSync(dir + '/mode', 'ok')
  if (args.join(' ') === 'auth status' && mode === 'out') {
    process.exitCode = 1
    return log({ loggedIn: false, configDirectory: dir })
  }
  if (args.join(' ') === 'auth status')
    return log({
      loggedIn: true,
      email,
      authMethod: 'claude.ai',
      apiProvider: 'firstParty',
      subscriptionType: mode === 'free' ? 'free' : 'pro',
      configDirectory: dir,
    })
  const cwd = process.cwd()
  fs.appendFileSync(dir + '/launches', JSON.stringify({ args, cwd }) + '\n')
  const session_id = args.find((a) => a.startsWith('--session-id=')).split('=')[1]
  const model = args.find((a) => a.startsWith('--model='))?.split('=')[1]
  const lines = createInterface({ input: process.stdin })
  for await (const line of lines) {
    const msg = JSON.parse(line)
    if (msg.request?.subtype === 'initialize') {
      log({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: msg.request_id,
          response: {
            account: {
              email: mode === 'mismatch' ? 'other' : email,
              subscriptionType: 'pro',
              tokenSource: 'claude.ai',
              apiProvider: 'firstParty',
              apiKeySource: mode === 'key' ? 'api' : 'none',
            },
            commands: [],
            models:
              mode === 'removed'
                ? []
                : [
                    { value: 'sonnet', resolvedModel: 'claude-sonnet-4-6' },
                    { value: 'claude-opus-4-6' },
                    { value: 'default' },
                    { value: '--unsafe' },
                    { value: 'claude-opus-4-6' },
                  ],
          },
        },
      })
    } else if (msg.type === 'user') {
      fs.appendFileSync(
        dir + '/calls',
        JSON.stringify({ session_id, model, cwd, content: msg.message.content }) + '\n',
      )
      if (mode === 'hang') continue
      log({
        type: 'system',
        subtype: 'init',
        session_id,
        cwd,
        model,
        apiKeySource: 'none',
        claude_code_version: '2.1.326',
        permissionMode: 'default',
        tools: mode === 'tools' ? ['Bash'] : [],
        mcp_servers: [],
      })
      log({
        type: 'assistant',
        session_id,
        message: { model, content: [{ type: 'text', text: 'hidden intermediate' }] },
      })
      log({
        type: 'result',
        subtype: 'success',
        session_id,
        is_error: false,
        num_turns: 1,
        stop_reason: 'end_turn',
        result: '703',
        permission_denials: [],
      })
    }
  }
}

function setup(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'relay-personal-')))
  const bin = join(home, 'claude')
  const env = process.env
  const saved = { ...env }
  t.after(() => {
    process.env = env
    for (const key of Object.keys(env)) if (!(key in saved)) delete env[key]
    Object.assign(env, saved)
    rmSync(home, { recursive: true, force: true })
  })
  Object.assign(env, {
    HOME: home,
    RELAY_CLAUDE_BIN: bin,
    ANTHROPIC_API_KEY: 'ignored',
    CLAUDE_CODE_OAUTH_TOKEN: 'ignored',
  })
  assert.equal(homedir(), home)
  writeFileSync(bin, '#!' + process.execPath + '\n(' + scripted.toString() + ')()\n', { mode: 0o700 })
  const path = (name, file) => join(home, '.relay', 'claude-interactive', name, file)
  const mode = (name, value) => writeFileSync(path(name, 'mode'), value)
  for (const name of ['one', 'two']) {
    mkdirSync(path(name, ''), { mode: 0o700, recursive: true })
    mode(name, 'ok')
  }
  const read = (name, file = 'calls') =>
    existsSync(path(name, file))
      ? readFileSync(path(name, file), 'utf8').trim().split('\n').map(JSON.parse)
      : []
  return { env, mode, read }
}

test('normal startup discovers signed-in profiles and respects an explicit profile filter', async (t) => {
  const host = relayServer('local-sdk', { built: existsSync('dist/index.html') })
  t.after(() => host.cleanup())
  const bin = join(host.home, 'claude')
  writeFileSync(bin, '#!' + process.execPath + '\n(' + scripted.toString() + ')()\n', { mode: 0o700 })
  for (const name of ['one', 'two']) {
    const dir = join(host.home, '.relay', 'claude-interactive', name)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dir, 'mode'), 'ok')
  }
  Object.assign(host.env, { RELAY_CLAUDE_BIN: bin, RELAY_PERSONAL_CLAUDE: 'two' })
  const profiles = async () => (await host.state()).subagentAccounts.filter((a) => a.personal)
  await host.start()
  await poll(async () => (await profiles())[0]?.state === 'Ready', 'model discovery')
  const rows = await profiles()
  assert.deepEqual(
    rows.map((r) => r.account),
    ['Subscription · two'],
  )
  assert.equal(rows[0].choices.length, 2)
  await host.stop()
  delete host.env.RELAY_PERSONAL_CLAUDE
  await host.start()
  await poll(async () => (await profiles()).length === 2, 'automatic profile discovery')
  assert.notEqual(
    (await profiles()).find((r) => r.account === 'Subscription · two').choices[0].key,
    rows[0].choices[0].key,
  )
  await host.stop()
  host.env.RELAY_PERSONAL_CLAUDE = ''
  await host.start()
  assert.deepEqual(await profiles(), [])
})

test('login exposes helpers without restart and logout or identity changes expire choices', async (t) => {
  const host = relayServer('sdk-login', { built: existsSync('dist/index.html') })
  t.after(() => host.cleanup())
  const bin = join(host.home, 'claude')
  writeFileSync(bin, '#!' + process.execPath + '\n(' + scripted.toString() + ')()\n', { mode: 0o700 })
  host.env.RELAY_CLAUDE_BIN = bin
  const url = await host.start()
  const profile = async (action, review) => {
    const response = await fetch(url + '/api/claude-profiles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ action, name: 'personal', review }),
    })
    assert.equal(response.status, 200)
    return response.json()
  }
  const keys = async () =>
    (await host.state()).subagentAccounts
      .filter((a) => a.personal)
      .flatMap((a) => a.choices.map((c) => c.key))
  const dir = join(host.home, '.relay', 'claude-interactive', 'personal')
  const mode = (value) => writeFileSync(join(dir, 'mode'), value)
  const added = await profile('add')
  assert.equal(added.status, 'signed-out')
  assert.deepEqual(await keys(), [])
  assert.ok(!existsSync(join(dir, 'launches')))
  assert.equal((await profile('login', added.review)).helpers, true)
  const approved = await keys()
  assert.equal(approved.length, 2)
  await profile('check')
  assert.deepEqual(await keys(), approved)
  mode('changed')
  await profile('check')
  const changed = await keys()
  assert.equal(changed.length, 2)
  assert.ok(changed.every((key) => !approved.includes(key)))
  mode('out')
  assert.equal((await profile('check')).status, 'signed-out')
  assert.deepEqual(await keys(), [])
  mode('free')
  assert.equal((await profile('check')).helpers, false)
  assert.deepEqual(await keys(), [])
  mode('ok')
  await profile('check')
  assert.equal((await keys()).length, 2)
  assert.ok(!existsSync(join(dir, 'calls')))
})

test('SDK discovers named logins, gates input on identity and model, and rejects tool access', async (t) => {
  const { mode, read } = setup(t)
  const personal = personalClaude(['one', 'two'])
  t.after(() => personal.close())
  const [one, two] = personal.rows
  mode('two', 'free')
  await personal.refresh([])
  assert.deepEqual(read('one'), [])
  assert.deepEqual(two.models, [])
  assert.deepEqual(
    one.models.map((x) => x.id),
    ['claude-sonnet-4-6', 'claude-opus-4-6'],
  )
  const ask = (job = {}) =>
    personal.answer(one, [], { model: 'claude-opus-4-6', job, confirm() {}, prompt: 'Only this text' })
  for (const error of ['changed', 'mismatch', 'key', 'removed']) {
    mode('one', error)
    await assert.rejects(ask())
    assert.deepEqual(read('one'), [])
    assert.deepEqual(one.models, [])
    mode('one', 'ok')
    await personal.refresh([])
  }
  mode('one', 'tools')
  await assert.rejects(ask())
  assert.equal(read('one').length, 1)
  mode('one', 'hang')
  await personal.refresh([])
  const job = {}
  const pending = assert.rejects(ask(job))
  await until(() => read('one').length === 2, 'Claude started')
  job.cancel()
  await pending
})

test('lead automatically consults just the approved SDK profile and receives its final answer', async (t) => {
  const { env, read } = setup(t)
  let route
  const { c, root, requests } = await isolated(t, ({ input }, n) => {
    if (n === 1) {
      assert.ok(JSON.stringify(input).includes(route))
      return tool('relay_delegate', { to: 'MathCheck', role: 'Reviewer', goal: 'Multiply 37 by 19', route })
    }
    return 'Finished.'
  })
  process.env = env
  const db = new Store(':memory:')
  const seed = makeProject('Local trial', root, 'main')
  seed.workerLimit = 2
  db.save(seed)
  const personal = personalClaude(['one', 'two'])
  const relay = new Coordinator(db, c, () => {}, { subagents: { personal } })
  t.after(async () => {
    await relay.subagents.close()
    db.close()
  })
  await relay.subagents.refresh()
  const accounts = relay.snapshot().subagentAccounts
  assert.doesNotMatch(JSON.stringify(accounts), /@example|claude-interactive|ignored/)
  const choices = accounts.filter((a) => a.personal)
  assert.equal(choices.length, 2)
  route = choices[1].choices[0].key
  const act = (type, data) => relay.action({ key: id(), type, project: seed.id, ...data })
  const worker = await act('worker', { name: 'Astra', role: 'Lead', lead: true })
  await act('task', {
    worker,
    title: 'PRIVATE lead goal',
    subagentKeys: [route],
    delegation: { mode: 'project', limit: 1 },
  })
  const task = relay.projects[0].tasks[0]
  await until(() => task.result, 'lead completion')
  assert.equal(requests.length, 2)
  assert.equal(JSON.parse(requests[1].input.at(-1).output).answer, '703')
  assert.deepEqual(read('one'), [])
  const calls = read('two')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].model, 'claude-sonnet-4-6')
  assert.match(calls[0].content, /Multiply 37/)
  assert.doesNotMatch(calls[0].content, /PRIVATE/)
  assert.ok(!existsSync(calls[0].cwd))
  assert.equal(db.load()[0].tasks[0].subagents[0].result, '703')
  for (const { args } of read('two', 'launches')) {
    for (const flag of [
      '--safe-mode',
      '--strict-mcp-config',
      '--no-session-persistence',
      '--disable-slash-commands',
    ])
      assert.ok(args.includes(flag), flag)
    assert.ok(args.includes('--tools='))
    assert.ok(args.includes('--max-turns=1'))
    assert.ok(!args.includes('--bare'))
  }
})
