import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { handleCodexRequest } from '../server/codex-requests.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'
import { emptyRole } from '../src/teams/presets.mjs'
import { workerPayload } from '../src/teams/create.mjs'
import { exportPreset, importPreset } from '../src/teams/transfer.mjs'
import { agentYaml, readAgentYaml } from '../src/teams/agentYaml.mjs'

const skill = { name: 'Contracts', version: 2, instructions: 'Report public API changes.' }
const modules = { sandbox: 'read-only', tools: ['relay_lookup'], skills: [skill] }
const role = { ...emptyRole(), name: 'Iris', role: 'API review', instructions: 'Inspect the diff.', modules }

test('portable agent and team definitions retain skill versions and reject extra fields, aliases and unknown settings', () => {
  const file = agentYaml(role)
  assert.deepEqual(readAgentYaml(file).modules, modules)
  for (const bad of [
    file.replace('codex', 'unsupported'),
    file.replace('schema: 1', 'schema: 2'),
    file.replace('version: 2', 'version: 0'),
    file.replace('read-only', 'unrestricted'),
    file.replace('relay_lookup', 'relay_unknown'),
    file.replace('name: Contracts', 'name: Contracts\n    lead: true'),
    file.replace('name: Contracts', 'name: Contracts\n    name: Extra'),
    file.replace('relay_lookup', '&key relay_lookup'),
  ])
    assert.throws(() => readAgentYaml(bad))
  const team = {
    id: 'team',
    kind: 'team',
    name: 'Release',
    members: [role, { ...emptyRole(), name: 'Sam', role: 'Build' }],
    rules: [{ from: 1, to: 0, note: 'Check release', defer: true, includeResult: false }],
  }
  for (const preset of [team, { id: 'solo', kind: 'role', name: 'Review', members: [role] }]) {
    const raw = exportPreset(preset)
    assert.equal(JSON.parse(raw).version, 3)
    const copy = importPreset(raw, [], preset.id).preset
    assert.deepEqual(copy, preset)
    assert.deepEqual(workerPayload(copy.members[0], {}).modules, modules)
    assert.throws(() =>
      importPreset(raw.replace('"version": 2', '"version": 1, "version": 2'), [], preset.id),
    )
  }
})

function fixture(t, confirm = true) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(makeProject('Agents', temporaryRepository(t), 'main'))
  const replies = [],
    turns = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    models: [],
    answer(_, response) {
      replies.push(response)
    },
    send(packet) {
      replies.push(packet.error)
    },
    async rpc(method, params) {
      if (method === 'thread/start' || method === 'thread/fork')
        return {
          thread: { id: id() },
          cwd: params.cwd,
          runtimeWorkspaceRoots: [],
          approvalPolicy: 'never',
          sandbox: { type: 'readOnly', networkAccess: !confirm },
        }
      if (method === 'turn/start') {
        turns.push(params)
        return { turn: { id: id() } }
      }
      return {}
    },
  })
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ dirty: false, branch: 'main' }),
  })
  const p = c.projects[0]
  async function act(type, data) {
    const result = await c.action({ type, key: id(), project: p.id, ...data })
    await flush()
    return result
  }
  return { db, c, p, act, replies, turns }
}

test('a researcher on an isolated Git team shares results, never a checkout or code prerequisite', async (t) => {
  const { c, p, act, turns } = fixture(t)
  p.isolated = true
  p.workerLimit = 4
  const profile = {
    ...role,
    role: 'Research',
    lead: true,
    modules: { ...modules, sandbox: 'no-checkout', tools: ['relay_lookup', 'web_search'] },
  }
  const yaml = agentYaml(profile)
  assert.deepEqual(readAgentYaml(yaml).modules, profile.modules)
  assert.throws(() => readAgentYaml(yaml.replace('no-checkout', 'read-only')))
  const worker = await act('worker', profile)
  const author = await act('worker', { name: 'Lee', role: 'Build', isolated: false })
  const lead = p.workers.find((w) => w.id === worker)
  assert.equal(lead.cwd, undefined)
  for (const action of ['listFiles', 'changes'])
    await assert.rejects(act(action, { worker }), /requires a repository/)
  for (const fields of [{ files: 'index.js' }, { requireCheck: true }])
    await assert.rejects(act('task', { worker, title: 'Read', ...fields }), /no checkout/)
  await act('task', { worker, title: 'Compare sources' })
  for (let i = 0; i < 100 && !turns.length; i++) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(turns.length, 1)
  assert.equal(turns[0].cwd, undefined)
  const deps = [p.tasks[0].id]
  const next = { worker: author, title: 'Use findings', deps }
  await assert.rejects(act('task', { ...next, codeDeps: deps }), /cannot supply code/)
  await act('task', next)
  assert.deepEqual(p.tasks.find((t) => t.worker === author).deps, deps)
  await c.agent(p, lead, 'relay_delegate', { to: 'Casey', role: 'Check citations', goal: 'Validate sources' })
  const helper = p.workers.find((w) => w.name === 'Casey')
  assert.equal(helper.modules.sandbox, 'no-checkout')
  assert.deepEqual(helper.modules.tools, ['relay_lookup'])
  assert.equal(helper.cwd, undefined)
  await flush()
})

test('dispatch pins the reviewed revision, enforces disabled tools even on direct calls, and preserves the pin across forks', async (t) => {
  const { db, c, p, act, replies, turns } = fixture(t)
  const input = structuredClone(role)
  const worker = await act('worker', input)
  input.modules.skills[0].instructions = 'Changed elsewhere'
  const w = p.workers[0]
  assert.deepEqual(w.modules, modules)
  const revision = w.definitionRevision
  assert.match(revision, /^[0-9a-f]{64}$/)
  await act('task', { worker, title: 'Review changes' })
  assert.equal(turns.length, 1)
  const call = (tool, args = {}) =>
    handleCodexRequest(c, {
      method: 'item/tool/call',
      id: id(),
      params: {
        tool,
        callId: id(),
        threadId: w.codex,
        turnId: w.run.turn,
        arguments: args,
      },
    })
  await call('relay_note', { text: 'Must not be published.' })
  assert.equal(replies.at(-1).success, false)
  assert.match(JSON.stringify(replies.at(-1)), /disabled/)
  assert.throws(() => c.agent(p, w, 'relay_note', { text: 'Forbidden' }), /disabled/)
  assert.equal(p.notes.length, 0)
  await call('relay_lookup', { query: 'release' })
  assert.equal(replies.at(-1).success, true)
  await handleCodexRequest(c, {
    method: 'item/commandExecution/requestApproval',
    id: id(),
    params: { threadId: w.codex, turnId: w.run.turn },
  })
  assert.match(replies.at(-1).message, /read-only/)
  await assert.rejects(
    act('editWorker', { ...role, id: worker, modules: { ...modules, sandbox: 'workspace-write' } }),
    /Existing threads/,
  )
  await act('editWorker', { id: worker, name: 'Iris', role: role.role, instructions: 'New prompt' })
  assert.notEqual(w.definitionRevision, revision)
  assert.equal(w.run.definitionRevision, revision)
  assert.equal(db.load()[0].tasks[0].attempts[0].definitionRevision, revision)
  await act('worker', { fork: worker, name: 'Copy', role: 'Review', instructions: 'New prompt' })
  const copy = db.load()[0].workers[1]
  assert.deepEqual(copy.modules, modules)
  await assert.rejects(
    act('worker', { name: 'Unsafe', role: 'Test', modules: { ...modules, tools: ['other'] } }),
    /Unknown tools/,
  )
})

test('no turn starts if Codex cannot confirm a requested read-only sandbox', async (t) => {
  const { p, act, turns } = fixture(t, false)
  const worker = await act('worker', role)
  await act('task', { worker, title: 'Check changes' })
  assert.equal(turns.length, 0)
  assert.match(JSON.stringify(p.issues), /did not confirm/)
})
