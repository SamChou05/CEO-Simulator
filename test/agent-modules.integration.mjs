// Real Codex CLI and SQLite. The only model responses come from a local scripted endpoint.
import test from 'node:test'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'
import { readAgentYaml } from '../src/teams/agentYaml.mjs'

test(
  'a YAML specialist runs with pinned skills and scoped tools on the installed CLI',
  { timeout: 30000 },
  async (t) => {
    const { c, root, requests } = await isolated(t, () => 'Checked API')
    const db = new Store(':memory:')
    t.after(() => db.close())
    db.save(makeProject('Guide', root, 'main'))
    const relay = new Coordinator(db, c)
    const p = relay.projects[0]
    const act = (type, data) => relay.action({ type, key: id(), project: p.id, ...data })
    const rpc = t.mock.method(c, 'rpc')
    const definition = readAgentYaml(`schema: 1
harness: codex
name: Scout
role: API review
sandbox: read-only
tools: [relay_lookup]
skills:
  - name: Compatibility
    version: 2
    instructions: Compare against the released API before reporting.
`)
    const worker = await act('worker', definition)
    const taskId = await act('task', { worker, title: 'Check this release' })
    const task = p.tasks.find((t) => t.id === taskId)
    await until(() => task.status === 'completed' || p.issues.some((i) => !i.closed), 'YAML assignment')
    assert.equal(task.status, 'completed', JSON.stringify(p.issues))
    const packet = (method) => rpc.mock.calls.find((call) => call.arguments[0] === method).arguments[1]
    const start = packet('thread/start')
    assert.equal(start.sandbox, 'read-only')
    assert.equal(start.approvalPolicy, 'never')
    assert.deepEqual(packet('turn/start').sandboxPolicy, { type: 'readOnly', networkAccess: false })
    const request = requests.find((q) => JSON.stringify(q.input).includes('Compare against the released API'))
    assert.ok(request)
    assert.ok(request.tools.some((tool) => tool.name === 'relay_lookup'))
    assert.ok(!request.tools.some((tool) => tool.name === 'relay_note' || tool.name === 'relay_receipt'))
    assert.equal(task.attempts[0].definitionRevision, p.workers[0].definitionRevision)
    const fork = await act('worker', { name: 'Peer', role: 'Compatibility review', fork: worker })
    assert.equal(packet('thread/fork').sandbox, 'read-only')
    const next = await act('task', { worker: fork, title: 'Review the release again' })
    const branch = p.tasks.find((task) => task.id === next)
    await until(() => branch.status === 'completed' || p.issues.some((i) => !i.closed), 'forked assignment')
    assert.equal(branch.status, 'completed', JSON.stringify(p.issues))
    assert.ok(requests.at(-1).tools.some((tool) => tool.name === 'relay_lookup'))
    assert.ok(
      !requests.at(-1).tools.some((tool) => tool.name === 'relay_note' || tool.name === 'relay_receipt'),
    )
    const offline = once(c, 'offline')
    c.close()
    await offline
    await c.connect()
    const last = await act('task', { worker, title: 'Check after reconnect' })
    const resumed = p.tasks.find((task) => task.id === last)
    await until(() => resumed.status === 'completed' || p.issues.some((i) => !i.closed), 'resumed assignment')
    assert.equal(resumed.status, 'completed', JSON.stringify(p.issues))
    assert.equal(packet('thread/resume').sandbox, 'read-only')
    assert.ok(requests.at(-1).tools.some((tool) => tool.name === 'relay_lookup'))
    assert.ok(
      !requests.at(-1).tools.some((tool) => tool.name === 'relay_note' || tool.name === 'relay_receipt'),
    )
  },
)

test(
  'a research project runs without Git, including a fork and cold resume',
  { timeout: 30000 },
  async (t) => {
    const { c, root, requests } = await isolated(t, () => 'Evidence summarized')
    const db = new Store(':memory:')
    t.after(() => db.close())
    const noGit = () => assert.fail('No checkout operations expected')
    const relay = new Coordinator(db, c, undefined, { observeCheckout: noGit, prepareWorktree: noGit })
    const rpc = t.mock.method(c, 'rpc')
    const create = { type: 'createWorkspace', name: 'Research', key: id() }
    const project = await relay.action(create)
    assert.equal(await relay.action(create), project)
    const p = relay.projects.find((p) => p.id === project)
    assert.equal(p.cwd, undefined)
    const act = (type, fields) => relay.action({ type, project, key: id(), ...fields })
    const researcher = await act('worker', {
      name: 'Sage',
      role: 'Analyze evidence',
      modules: { sandbox: 'no-checkout', skills: [], tools: ['web_search', 'relay_lookup'] },
    })
    async function assign(worker, title, web) {
      const key = await act('task', { worker, title })
      const task = p.tasks.find((t) => t.id === key)
      await until(() => task.status === 'completed' || p.issues.some((i) => !i.closed), title)
      assert.equal(task.status, 'completed', JSON.stringify(p.issues))
      assert.equal(task.attempts[0].cwd, '')
      const turn = requests.at(-1)
      if (!web) assert.ok(!turn.tools.some((tool) => tool.type === 'web_search'))
      assert.equal(
        turn.tools.some((tool) => tool.type === 'web_search' && tool.external_web_access),
        web,
      )
      assert.ok(
        !turn.tools.some((tool) =>
          /shell|exec_command|apply_patch|view_image|read_file/.test(tool.name || tool.type),
        ),
      )
      assert.ok(turn.tools.some((tool) => tool.name === 'relay_lookup'))
      assert.ok(!JSON.stringify(turn.input).includes('<cwd>' + root + '<'))
      assert.match(JSON.stringify(turn.input), /No checkout/)
    }
    await assign(researcher, 'Compare options', true)
    const fork = await act('worker', { fork: researcher, name: 'Analyst', role: 'Evaluate' })
    await assign(fork, 'Check assumptions', true)
    const offline = once(c, 'offline')
    c.close()
    await offline
    await c.connect()
    await assign(researcher, 'Compare again', true)
    const writer = await act('worker', { name: 'Writer', role: 'Summarize' })
    await assign(writer, 'Summarize the notes', false)
    for (const {
      arguments: [method, params],
    } of rpc.mock.calls) {
      if (['thread/start', 'thread/fork', 'thread/resume', 'turn/start'].includes(method)) {
        assert.deepEqual(params.environments, [])
        assert.notEqual(params.cwd, root)
        assert.equal(params.approvalPolicy, 'never')
      }
    }
    assert.equal(db.load().find((row) => row.id === project).noRepository, true)
  },
)
