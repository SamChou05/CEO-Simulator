import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import test from 'node:test'
import { configuredClaudeAccounts } from '../server/providers/claude/config.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { emptyRole, validateMembers } from '../src/teams/presets.mjs'
import { workerPayload } from '../src/teams/create.mjs'
import { claudeFixture } from './helpers/claude-cli.mjs'
import { relayServer } from './helpers/relay-server.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const selection = { model: 'claude-sonnet-4-6', effort: 'medium' }

function fixture(t) {
  const { executable, home, cwd: workspace, mode, calls } = claudeFixture(t)
  mode('bare')
  const key = join(home, 'api-key')
  writeFileSync(key, 'sk-ant-api-fixture\n', { mode: 0o600 })
  const profile = { name: 'Text', executable, home, workspace, ...selection }
  return { profile, key, mode, calls }
}

test('opt-in Claude profiles reject unsafe configuration and key or binary changes', async (t) => {
  const { profile, key, mode, calls } = fixture(t)
  const env = { HOME: join(profile.home, 'absent') }
  assert.deepEqual(configuredClaudeAccounts([], env), [])
  const load = (patch, accounts = []) =>
    configuredClaudeAccounts(accounts, {
      ...env,
      RELAY_CLAUDE_ACCOUNTS: JSON.stringify([{ ...profile, ...patch }]),
    })
  const invalid = (fn) =>
    assert.throws(
      fn,
      (e) =>
        /Invalid RELAY_CLAUDE_ACCOUNTS/.test(e.message) &&
        !e.message.includes(profile.home) &&
        !e.message.includes('sk-ant'),
    )
  for (const patch of [
    { name: 'default' },
    { name: 'sk-ant-api-secret' },
    { effort: 'max' },
    { model: 'alias' },
    { workspace: profile.home },
    { flags: ['--tools', 'Bash'] },
    { apiKey: 'sk-ant-api-secret' },
  ])
    invalid(() => load(patch))
  invalid(() => load({}, [{ name: 'Codex', home: profile.home }]))
  chmodSync(key, 0o644)
  invalid(() => load())
  chmodSync(key, 0o600)
  mkdirSync(join(profile.home, '.claude'), { mode: 0o700 })
  const settings = join(profile.home, '.claude', 'settings.json')
  writeFileSync(settings, '{}')
  invalid(() => load())
  unlinkSync(settings)
  mode('ok')
  await assert.rejects(load()[0].client.connect())
  mode('bare')
  const [{ client }] = load()
  await client.connect()
  const cwd = profile.workspace
  const { thread } = await client.rpc('thread/start', { cwd })
  const send = () =>
    client.rpc('turn/start', { cwd, threadId: thread.id, input: [{ type: 'text', text: 'Test' }] })
  writeFileSync(key, 'sk-ant-api-another')
  await assert.rejects(send(), { code: 'SESSION_MISMATCH' })
  writeFileSync(key, 'sk-ant-api-fixture')
  chmodSync(profile.executable, 0o500)
  await assert.rejects(send(), { code: 'SESSION_MISMATCH' })
  assert.deepEqual(calls(), [])
  client.close()
  unlinkSync(key)
  symlinkSync(profile.executable, key)
  invalid(() => load())
})

test('the host rejects another credential source or a response containing its own key', async (t) => {
  for (const error of ['bare-wrong', 'bare-key']) {
    const { profile, mode } = fixture(t)
    mode(error)
    const [{ client }] = configuredClaudeAccounts([], {
      HOME: join(profile.home, 'absent'),
      RELAY_CLAUDE_ACCOUNTS: JSON.stringify([profile]),
    })
    await client.connect()
    const cwd = profile.workspace
    const { thread } = await client.rpc('thread/start', { cwd })
    const events = []
    const done = Promise.withResolvers()
    client.on('event', (event) => {
      events.push(event)
      if (event.method === 'turn/completed') done.resolve(event.params.turn)
    })
    await client.rpc('turn/start', { cwd, threadId: thread.id, input: [{ type: 'text', text: 'Test' }] })
    assert.equal((await done.promise).status, 'failed')
    assert.doesNotMatch(JSON.stringify(events), /sk-ant|Answer to/)
    assert.equal(client.claudeBinding().retired, true)
    await client.close()
  }
})

function seedReview(root) {
  const p = makeProject('Review', root, 'main')
  const worker = 'writer',
    result = 'PRIVATE START\nShare this line\nPRIVATE END'
  p.workers.push({
    id: worker,
    name: 'Writer',
    role: 'Developer',
    skin: 1,
    chat: [{ role: 'user', text: 'PRIVATE CHAT', at: 1, id: 'private' }],
  })
  p.tasks.push({
    id: 'task',
    worker,
    title: 'PRIVATE GOAL',
    expected: 'PRIVATE OUTCOME',
    context: 'PRIVATE NOTES',
    review: true,
    status: 'completed',
    deps: [],
    at: 1,
    result,
    attempts: [
      {
        worker,
        id: 'attempt',
        turn: 'turn',
        status: 'completed',
        startedAt: 2,
        endedAt: 3,
        cwd: root,
        settings: { model: 'codex-example' },
      },
    ],
  })
  p.issues.push({
    id: 'review',
    task: 'task',
    worker,
    kind: 'review',
    closed: 'Accept result',
    title: 'Review',
    result,
    at: 4,
    acceptance: { at: 5, attempt: 'attempt', decisions: [] },
  })
  p.notes.push({ id: 'brief', text: 'PRIVATE DECISION', decision: true, at: 1 })
  return p
}

async function poll(read) {
  for (let i = 0; i < 100; i++) {
    const value = await read()
    if (value) return value
    await wait(50)
  }
  assert.fail('Expected the scripted Claude CLI to report completion.')
}

test(
  'production launcher sends just the reviewed excerpt once, then holds the prior worker on restart',
  { timeout: 25000 },
  async (t) => {
    const service = relayServer('text-provider', { built: existsSync('dist/index.html') })
    t.after(() => service.cleanup())
    const { profile, calls } = fixture(t)
    service.env.RELAY_CLAUDE_ACCOUNTS = JSON.stringify([profile])
    const db = new Store(service.db)
    const project = seedReview(temporaryRepository(t))
    db.save(project)
    db.close()
    const url = await service.start()
    const ready = async () => {
      const state = await service.state()
      if (state.accounts?.find((a) => a.provider === 'claude')?.signedIn) return state
    }
    const snapshot = await poll(ready)
    const accountId = snapshot.accounts.find((a) => a.provider === 'claude').id
    const p = snapshot.projects[0]
    const member = {
      ...emptyRole(),
      name: 'Scout',
      role: 'ROLE PRIVATE',
      instructions: 'PRIVATE INSTRUCTIONS',
      isolated: false,
      provider: 'claude',
      accountId,
      ...selection,
    }
    assert.deepEqual(validateMembers([member], p, snapshot), [''])
    assert.match(validateMembers([{ ...member, lead: true }], p, snapshot)[0], /lead/)
    assert.match(validateMembers([member, { ...member, name: 'Other' }], p, snapshot)[0], /different Claude/)
    const act = async (type, fields) => {
      const response = await fetch(url + '/api/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: url },
        body: JSON.stringify({ type, project: p.id, key: id(), ...fields }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error)
      return body.result
    }
    const payload = workerPayload(member, p)
    await assert.rejects(act('worker', { ...payload, expectedProvider: 'codex' }), /provider/)
    const worker = await act('worker', payload)
    const current = async () => (await service.state()).projects[0]
    const target = (await current()).workers.find((w) => w.id === worker)
    assert.equal(target.receiveDelegation, false)
    const reviewedText = { issue: 'review', attempt: 'attempt', fromAccount: 'default', toAccount: accountId }
    const fields = {
      worker,
      key: id(),
      expectedTaskOwner: target.missionVersion,
      title: 'Summarize',
      context: 'Share this line',
      review: true,
      reviewedText,
    }
    for (const patch of [
      { context: 'extra text' },
      { reviewedText: { ...reviewedText, attempt: 'other' } },
      { reviewedText: { ...reviewedText, toAccount: 'default' } },
      { worker: 'writer' },
      { expectedTaskOwner: 'wrong' },
      { review: false },
    ]) {
      await assert.rejects(act('task', { ...fields, ...patch, key: id() }))
    }
    assert.deepEqual(calls(), [])
    const task = await act('task', fields)
    assert.equal(await act('task', fields), task)
    const saved = await poll(async () => {
      const p = await current()
      const t = p.tasks.find((t) => t.id === task)
      if (!['queued', 'working'].includes(t?.status)) return p
    })
    const job = saved.tasks.find((t) => t.id === task)
    assert.equal(job.status, 'blocked', JSON.stringify(saved.issues))
    assert.equal(job.attempts[0].provider, 'claude')
    assert.equal(job.attempts[0].accountId, accountId)
    assert.deepEqual(job.reviewedText, reviewedText)
    assert.equal(calls().length, 1)
    const [{ args, cwd, text }] = calls()
    assert.equal(cwd, profile.workspace)
    assert.ok(
      args.includes('--bare') &&
        args.includes('--strict-mcp-config') &&
        args.includes('--disable-slash-commands'),
    )
    assert.equal(args[args.indexOf('--tools') + 1], '')
    assert.deepEqual(JSON.parse(text.split('\n')[1]), { question: fields.title, excerpt: fields.context })
    assert.doesNotMatch(text, /PRIVATE|Writer|Scout/)
    assert.doesNotMatch(JSON.stringify(saved), /sk-ant-api|relay-claude-client/)
    await assert.rejects(act('task', { ...fields, key: id() }))
    await service.stop()
    await service.start()
    const next = await poll(ready)
    assert.ok(!next.accounts.some((a) => a.id === accountId))
    assert.equal(next.projects[0].workers.find((w) => w.id === worker).textAssignmentHold, 'new-worker')
    assert.equal(await act('task', fields), task)
    assert.equal(calls().length, 1)
  },
)

test('delegated Claude models use separate fresh CLI sessions with the chosen model and no copied history', async (t) => {
  const { profile, calls } = fixture(t)
  const { Subagents } = await import('../server/providers/subagents.mjs')
  const claude = configuredClaudeAccounts([], {
    RELAY_CLAUDE_ACCOUNTS: JSON.stringify([{ ...profile, subagentModels: ['claude-opus-4-6'] }]),
  })
  const [entry] = claude
  await entry.client.connect()
  t.after(() => entry.client.close())
  const router = new Subagents(
    {
      client: {
        accounts: () => [
          {
            ...entry,
            models: entry.client.models,
            online: true,
            signedIn: entry.client.signedIn,
            provider: 'claude',
          },
        ],
      },
      connectionFor: () => 0,
      projects: [],
    },
    { claude },
  )
  const routes = router.snapshot()[0].choices
  assert.deepEqual(
    routes.map((x) => x.model),
    [selection.model, 'claude-opus-4-6'],
  )
  for (const route of routes) {
    const [choice] = router.resolve([route.key])
    assert.equal(
      await router.answer(choice, 'test ' + route.model, {}, () => {}),
      'Answer to test ' + route.model,
    )
  }
  const [first, next] = calls()
  assert.notEqual(first.args.at(-1), next.args.at(-1))
  assert.equal(next.args[next.args.indexOf('--model') + 1], 'claude-opus-4-6')
  assert(!next.args.includes('--resume'))
  assert(!existsSync(next.cwd))
  assert.throws(() => entry.helper('claude-other'))
})
