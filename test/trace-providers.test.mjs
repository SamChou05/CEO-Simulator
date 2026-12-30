import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { git } from '../server/git.mjs'
import { configuredAntigravity } from '../server/providers/antigravity/review.mjs'
import { ClaudeChanges } from '../server/providers/claude/code.mjs'
import { codePrompt, readCode } from '../server/providers/claude/code-git.mjs'
import { requestDigest } from '../server/request-digest.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { traceService } from '../server/traces.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

function fixture(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const api = traceService(store.db)
  const enable = () =>
    api.request({ space: 'coding', action: 'settings', enabled: true, days: 30, expected: 0 })
  const runs = () => api.request({ space: 'coding', action: 'inspect' }).runs
  const p = makeProject('Confidential project', temporaryRepository(t), 'main')
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-trace-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { store, p, enable, runs, root }
}

// Script only the external process. Let Relay perform actual identity checks,
// temporary session setup, model selection, prompt routing and cleanup.
function google(root) {
  const home = join(root, 'account')
  const executable = join(root, 'client')
  const folder = join(home, '.gemini', 'antigravity-cli')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const deny = ['command', 'read_file', 'write_file', 'read_url', 'execute_url', 'mcp'].map((s) => s + '(*)')
  writeFileSync(join(folder, 'settings.json'), JSON.stringify({ agentMode: '', permissions: { deny } }))
  writeFileSync(
    executable,
    `#!${process.execPath}
if (process.argv[2] === 'login') console.log('Signed in as confidential@example.invalid (Google OAuth).')
else require('node:readline').createInterface({input: process.stdin}).on('line', line => {
  const {id, method} = JSON.parse(line)
  const send = packet => console.log(JSON.stringify({jsonrpc:'2.0', ...packet}))
  const reply = result => send({id, result})
  const sessionId = 'confidential-session'
  const configOptions = [{id:'model', type:'select', currentValue:'helium', options:[{value:'helium'}]}]
  if (method === 'initialize') reply({protocolVersion:1, agentInfo:{name:'Antigravity ACP Server'}, agentCapabilities:{}})
  if (method === 'session/new') reply({sessionId, configOptions})
  if (method === 'session/set_config_option') reply({configOptions})
  if (method === 'session/prompt') {
    const update = {sessionUpdate:'agent_message_chunk', content:{type:'text', text:'Confidential reply'}}
    send({method:'session/update', params:{sessionId, update}})
    reply({stopReason:'end_turn'})
  }
})
`,
    { mode: 0o700 },
  )
  return configuredAntigravity(JSON.stringify({ home, executable, accountId: 'confidential' }))
}

test('text teams link each approved helper to one lead, respect opt-in, and never copy content', async (t) => {
  const { store, p, runs, enable, root } = fixture(t)
  const models = (id) => [{ id, name: id, efforts: ['low'], defaultEffort: 'low' }]
  Object.assign(p, { model: 'astra', effort: 'low', workerLimit: 4, defaultReview: false })
  store.save(p)
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    models: models('astra'),
    accountDefault: 'astra',
    async rpc(method, { cwd, model } = {}) {
      if (method === 'thread/start')
        return {
          cwd,
          model,
          modelProvider: 'openai',
          thread: { id: 'temporary', cwd, ephemeral: true },
          sandbox: { type: 'readOnly', networkAccess: false },
          approvalPolicy: 'never',
        }
      if (method === 'turn/start') {
        const turn = {
          id: 'answer',
          status: 'completed',
          items: [{ type: 'agentMessage', text: 'Confidential Codex' }],
        }
        this.emit('event', { method: 'turn/completed', params: { threadId: 'temporary', turn } })
        return { turn: { id: turn.id } }
      }
    },
  })
  const c = new Coordinator(store, client, undefined, { subagents: { gemini: [google(root)] } })
  await c.subagents.refresh()
  c.subagents.personal = {
    rows: [{ id: 'personal', name: 'Confidential profile', state: 'Ready', models: models('sonnet') }],
    async answer(_row, _projects, { prompt, confirm }) {
      confirm()
      if (prompt.startsWith('Lead')) return '{"requests":[{"route":1,"goal":"Confidential question"}]}'
      return 'Confidential synthesis'
    },
  }
  for (const provider of ['copilot', 'grok']) {
    c.subagents.connectedHelpers.set(provider, {
      provider,
      row: { id: provider, name: 'Confidential', state: 'Ready', models: models(provider) },
      adapter: {
        async answer(_row, _projects, { confirm }) {
          confirm()
          if (provider === 'grok') throw Error('Confidential provider diagnostic')
          return 'Confidential response'
        },
      },
    })
  }
  const act = (type, data) => c.action({ type, key: id(), project: p.id, ...data })
  const worker = await act('worker', { name: 'Confidential owner', role: 'Plan', lead: true })
  const keys = Object.fromEntries(c.subagents.snapshot().map((a) => [a.provider, a.choices[0].key]))
  async function ask(provider) {
    const request = {
      key: id(),
      worker,
      title: 'Confidential brief',
      modelLeadKey: keys.claude,
      subagentKeys: [keys[provider]],
      review: false,
    }
    await act('task', request)
    await Promise.all([...c.subagents.jobs].map((j) => j.done))
    await act('task', request)
    return c.projects[0].tasks.at(-1)
  }
  assert.equal((await ask('codex')).status, 'completed')
  assert.deepEqual(runs(), [])
  enable()
  for (const provider of ['codex', 'gemini', 'copilot', 'grok']) {
    const previous = runs().length
    const task = await ask(provider)
    const failed = provider === 'grok'
    assert.equal(task.status, failed ? 'failed' : 'completed')
    const result = runs()
    assert.equal(result.length, previous + 2)
    const [helper, lead] = result
    assert.equal(lead.provider, 'claude')
    assert.equal(lead.operation, 'team')
    const exchange = ['request.sent', 'result.received']
    assert.deepEqual(
      lead.events.map((e) => e.kind),
      failed ? exchange : exchange.concat(exchange),
    )
    assert.equal(helper.operation, 'subagent')
    assert.equal(helper.provider, provider)
    assert.equal(helper.parent, lead.id)
    assert.equal(helper.status, failed ? 'failed' : 'succeeded')
    assert.equal(lead.status, helper.status)
    assert.equal(helper.coverage, 'summary')
    assert.doesNotMatch(JSON.stringify(result), /confidential/i)
  }
})

test('an independent Antigravity review records only its own outcome', async (t) => {
  const { store, p, runs, enable, root } = fixture(t)
  const profile = google(root)
  const result = 'Confidential paragraph'
  p.workers.push({ id: 'worker', name: 'Staff', role: 'Builder', chat: [] })
  const attempt = { id: 'a', worker: 'worker', turn: 'turn', status: 'completed', startedAt: 2, endedAt: 3 }
  p.tasks.push({
    id: 't',
    title: 'Private',
    worker: 'worker',
    deps: [],
    status: 'completed',
    result,
    attempts: [attempt],
  })
  p.issues.push({
    id: 'i',
    at: 4,
    task: 't',
    worker: 'worker',
    kind: 'review',
    result,
    closed: 'Accept result',
    acceptance: { at: 5, attempt: 'a' },
  })
  store.save(p)
  const c = new Coordinator(store, new EventEmitter(), undefined, { antigravity: profile })
  enable()
  c.antigravity.start(c.projects[0], {
    binding: c.antigravity.label.binding,
    issue: 'i',
    attempt: 'a',
    excerpt: result,
    question: 'Confidential question',
  })
  await c.antigravity.active.done
  assert.equal(c.projects[0].issues[0].secondOpinion.text, 'Confidential reply')
  const [run] = runs()
  assert.equal(run.provider, 'antigravity')
  assert.equal(run.operation, 'review')
  assert.equal(run.status, 'succeeded')
  assert.doesNotMatch(JSON.stringify(run), /confidential/i)
})

test('Claude patch receipts distinguish stale approval from a verified Git change', async (t) => {
  const { store, p, runs, enable, root } = fixture(t)
  const c = { store, worktreeRoot: root, changed() {} }
  const path = 'confidential.js'
  writeFileSync(join(p.cwd, path), 'const value = 1\n')
  await git(p.cwd, ['add', '--', path])
  await git(p.cwd, [
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=test@localhost',
    '-c',
    'commit.gpgSign=false',
    'commit',
    '-m',
    'setup',
  ])
  const { base, files } = await readCode(p.cwd, p.cwd, [path])
  const title = 'Confidential goal'
  const settings = { model: 'claude-sonnet-4-6', effort: 'medium' }
  const account = 'confidential'
  const claudePatch = {
    ...settings,
    account,
    base,
    paths: [path],
    digest: requestDigest(codePrompt(title, files)),
  }
  const result = JSON.stringify({
    summary: 'Confidential summary',
    edits: [{ path, before: '= 1', after: '= 2' }],
  })
  const worker = { id: 'worker', name: 'Builder', provider: 'claude', accountId: account }
  const attempt = {
    id: 'a',
    worker: worker.id,
    provider: 'claude',
    accountId: account,
    turn: 'turn',
    status: 'completed',
    startedAt: 2,
    endedAt: 3,
    settings,
  }
  p.workers.push(worker)
  p.tasks.push({
    id: 't',
    worker: worker.id,
    title,
    deps: [],
    review: true,
    status: 'blocked',
    result,
    claudePatch,
    attempts: [attempt],
  })
  p.issues.push({ id: 'confidential-issue', worker: worker.id, task: 't', at: 4, kind: 'review', result })
  store.save(p)
  const changes = new ClaudeChanges()
  const target = { issue: p.issues[0].id, attempt: attempt.id }
  enable()
  const { review } = await changes.review(c, p, target)
  assert.deepEqual(runs(), [])
  await assert.rejects(changes.apply(c, p, { ...target, review, attempt: 'stale' }), /changed/)
  assert.equal(runs()[0].status, 'rejected')
  assert.deepEqual(runs()[0].events, [])
  const next = await changes.review(c, p, target)
  const revision = await changes.apply(c, p, { ...target, review: next.review })
  assert.equal((await git(next.target.cwd, ['rev-parse', 'HEAD'])).trim(), revision)
  const [run] = runs()
  assert.equal(run.status, 'succeeded')
  assert.equal(run.provider, 'claude')
  assert.deepEqual(
    run.events.map((e) => e.kind),
    ['approval.accepted', 'change.applied'],
  )
  assert.ok(run.events[0].item)
  assert.equal(run.events[0].item, run.events[1].item)
  assert.doesNotMatch(JSON.stringify(run), /confidential/i)
})
