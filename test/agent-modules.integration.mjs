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
