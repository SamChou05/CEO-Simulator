import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

async function fixture(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const seed = makeProject('Dispatch', '/fixture', 'main')
  seed.workers = ['A', 'B'].map((id) => ({ id, name: id, codex: id, chat: [] }))
  store.save(seed)
  const client = new EventEmitter()
  const starts = []
  client.online = client.signedIn = false
  client.rpc = async (method, params) => {
    if (method !== 'turn/start') return {}
    const worker = params.threadId
    starts.push(worker)
    // The first byte of a turn request must follow a durable charge.
    const [saved] = store.load()
    assert.equal(saved.usage.workers['worker:' + worker].key, params.clientUserMessageId)
    return { turn: { id: id() } }
  }
  const c = new Coordinator(store, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  const p = c.projects[0]
  const act = (type, data) => c.action({ type, project: p.id, key: id(), ...data })
  const abort = (condition) =>
    store.db.exec(`CREATE TEMP TRIGGER write_fault BEFORE INSERT ON projects
    WHEN ${condition} BEGIN SELECT RAISE(ABORT,'write unavailable'); END`)
  const saved = () => store.load()[0]
  async function pump() {
    client.online = client.signedIn = true
    c.pump(p)
    await flush()
  }
  const restore = () => store.db.exec('DROP TRIGGER write_fault')
  await act('usageLimits', { turns: 1, concurrent: 1, peer: 1 })
  return { c, p, act, starts, abort, pump, saved, restore }
}

for (const stage of ['reservation', 'charge']) {
  test(stage + ' write failure never sends a turn, spends allowance or strands capacity', async (t) => {
    const { p, act, starts, abort, pump, saved, restore } = await fixture(t)
    const key = await act('task', { worker: 'A', title: 'Review the change' })
    await act('task', { worker: 'B', title: 'Independent work' })
    abort(
      stage === 'reservation'
        ? "json_extract(NEW.data,'$.workers[0].run.key') IS NOT NULL"
        : 'json_extract(NEW.data,\'$.usage.workers."worker:A".turns\') > 0',
    )
    await pump()
    for (const view of [p, saved()]) {
      assert.equal(view.workers[0].run, null)
      assert.equal(view.tasks[0].status, 'failed')
      assert.equal(view.usage.workers['worker:A'], undefined)
      assert.equal(view.usage.roots['task:' + key], undefined)
      const issue = view.issues.find((i) => !i.closed && i.worker === 'A')
      assert.match(issue.reason, /before sending/i)
    }
    assert.deepEqual(starts, ['B'])
    restore()
    await pump()
    assert.deepEqual(starts, ['B'])
  })
}

test('a failed charge keeps deferred context available on an explicit retry', async (t) => {
  const { p, c, act, starts, abort, pump, saved, restore } = await fixture(t)
  await act('task', { worker: 'A', title: 'Retry with context' })
  await act('message', { to: 'A', kind: 'message', text: 'Shared note', defer: true })
  abort('json_extract(NEW.data,\'$.usage.workers."worker:A".turns\') > 0')
  await pump()
  assert.deepEqual(starts, [])
  assert.equal(saved().messages[0].attempt, undefined)
  assert.equal(p.messages[0].failed, undefined)
  assert.equal(p.tasks[0].attempts[0].deferred, undefined)
  restore()
  const issue = p.issues.find((i) => i.worker === 'A' && !i.closed)
  await act('resolve', { id: issue.id, answer: 'Resume' })
  await flush()
  c.pump(p)
  await flush()
  assert.deepEqual(starts, ['A'])
  assert.equal(saved().messages[0].state, 'received')
  assert.equal(p.usage.workers['worker:A'].turns, 1)
})

test('an unavailable failure log still releases the live turn without an unhandled rejection', async (t) => {
  const { p, act, starts, abort, pump, saved, restore } = await fixture(t)
  await act('task', { worker: 'A', title: 'Storage outage' })
  abort('1')
  await pump()
  assert.equal(p.workers[0].run, null)
  assert.equal(p.usage.workers['worker:A'], undefined)
  assert.equal(saved().tasks[0].status, 'queued')
  assert.match(p.issues.find((i) => !i.closed).reason, /storage/i)
  restore()
  await pump()
  assert.deepEqual(starts, [])
})

test('a lost provider acknowledgement retains the committed charge on recovery', async (t) => {
  const { c, act, starts, pump, saved } = await fixture(t)
  const rpc = c.client.rpc
  c.client.rpc = async (method, params) => {
    const result = await rpc(method, params)
    if (method === 'turn/start') throw new Error('Connection lost after submission')
    return result
  }
  const key = await act('task', { worker: 'A', title: 'Ambiguous outcome' })
  await pump()
  await pump()
  const view = saved()
  assert.equal(view.usage.workers['worker:A'].turns, 1)
  assert.equal(view.usage.roots['task:' + key].turns, 1)
  assert.equal(view.tasks[0].status, 'failed')
  assert.match(view.issues[0].reason, /Connection lost after submission/)
  assert.deepEqual(starts, ['A'])
})

for (const gate of ['decision confirmation', 'code prerequisite waiver']) {
  test('a rejected ' + gate + ' cannot release the waiting task when dispatch resumes', async (t) => {
    const { c, p, act, starts, abort, pump, saved, restore } = await fixture(t)
    const decision = gate === 'decision confirmation'
    const source = decision
      ? await act('note', { text: 'Contract v1', decision: true })
      : await act('task', { worker: 'A', title: 'Implement API' })
    const task = await act('task', {
      worker: 'B',
      title: 'Test API',
      ...(decision
        ? { decisionRefs: [{ id: source, revision: 1 }] }
        : { deps: [source], codeDeps: [source] }),
    })
    if (decision) await act('note', { id: source, expectedRevision: 1, text: 'Contract v2' })
    else await act('cancel', { id: source })
    const [view] = c.snapshot().projects
    const consumer = view.tasks.find((row) => row.id === task)
    assert.equal(consumer.status, 'waiting')
    const issue = view.issues.find((row) => row.task === task && row.kind === 'dependency')
    const key = id()
    const request = {
      key,
      expectedAssignmentVersion: consumer.assignmentVersion,
      ...(decision
        ? { id: source, task, previousRevision: 1, revision: 2 }
        : {
            id: issue.id,
            answer: 'Skip cancelled prerequisites',
            cancelledPrerequisites: issue.cancelledPrerequisites,
          }),
    }
    const submit = () => act(decision ? 'confirmDecision' : 'resolve', request)
    const before = saved()
    abort('1')
    await assert.rejects(submit(), /write unavailable/)
    restore()
    assert.deepEqual(saved(), before)
    await pump()
    assert.deepEqual(starts, [])
    assert.equal(p.usage.roots['task:' + task], undefined)
    await submit()
    await flush()
    await submit()
    assert.deepEqual(starts, ['B'])
    assert.ok(saved().calls['action:' + key])
    assert.equal(saved().usage.roots['task:' + task].total, 1)
  })
}
