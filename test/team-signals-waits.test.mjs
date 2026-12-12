import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

async function fixture(t, hold) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Test', '/fixture', 'main')
  project.workers = ['Lead', 'QA'].map((name) => ({
    id: name + '-id',
    name,
    codex: name,
    lead: name === 'Lead',
    role: 'Developer',
    chat: [],
  }))
  db.save(project)
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.rpc = async (method) => {
    assert.equal(method, 'turn/start')
    return { turn: { id: id() } }
  }
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  const [p] = c.projects
  const [lead, qa] = p.workers
  const view = () => c.snapshot().projects[0]
  const act = (type, data) => c.action({ project: p.id, type, key: id(), ...data })
  if (hold === 'workspace') await act('workspaceCapacity', { limit: 1, expectedRevision: 0 })
  if (hold === 'project') await act('usageLimits', { concurrent: 1, turns: 0, peer: 0 })
  const parent = await act('task', { worker: lead.id, title: 'Ship', files: 'src/api' })
  await flush()
  const { task: child } = await c.agent(p, lead, 'relay_delegate', {
    to: qa.name,
    goal: 'Test',
    files: hold === 'overlap' ? 'src/api/spec.ts' : 'spec.ts',
  })
  await flush()
  assert.equal(view().tasks.find((t) => t.id === child).status, 'queued')
  const signals = async (w) => {
    let reply
    client.answer = (_, result) => {
      reply = result
    }
    await c.onRequest({
      method: 'item/tool/call',
      id: id(),
      params: { tool: 'relay_team', threadId: w.codex, turnId: w.run.turn, arguments: {} },
    })
    assert.equal(reply.success, true)
    return JSON.parse(reply.contentItems[0].text).coordination
  }
  const before = await signals(lead)
  const snapshot = view()
  await c.finish(p, lead, { id: lead.run.turn, status: 'completed' })
  await flush()
  assert.equal(qa.run?.task, child)
  const after = await signals(qa)
  assert.deepEqual(after.threads, [{ thread: qa.name, turn: 'active' }])
  assert.deepEqual(after.gates, [{ task: parent, pendingResults: [child] }])
  return { parent, child, lead, qa, snapshot, before }
}

for (const scope of ['project', 'workspace']) {
  test(
    'relay_team reports a ' + scope + ' capacity wait only until the lead releases its slot',
    async (t) => {
      const { snapshot, before, child, qa } = await fixture(t, scope)
      const [wait] = snapshot.usage.waits
      assert.equal(wait.task, child)
      assert.equal(wait.worker, qa.id)
      assert.equal(wait.kind, 'capacity')
      assert.equal(!!wait.workspace, scope === 'workspace')
      assert.deepEqual(
        before.threads.find((r) => r.thread === qa.name),
        { thread: qa.name, waitingFor: scope === 'workspace' ? 'workspaceCapacity' : 'capacity' },
      )
    },
  )
}

test('relay_team reports a shared-file hold without creating a reverse dependency', async (t) => {
  const { snapshot, before, parent, child, lead } = await fixture(t, 'overlap')
  const task = snapshot.tasks.find((t) => t.id === child)
  assert.deepEqual(task.delegatedWait, { task: parent, worker: lead.id })
  assert.deepEqual(task.deps, [])
  assert.deepEqual(before.gates, [{ task: child, sharedFilesWithTask: parent }])
})
