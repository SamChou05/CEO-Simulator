import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Requests', '/fixture', 'main')
  project.workerLimit = 5
  project.workers = ['A', 'B', 'C', 'D'].map((name) => ({
    name,
    id: name,
    codex: name,
    lead: name === 'A',
    chat: [],
  }))
  db.save(project)
  const starts = []
  const replies = new Map()
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.answer = (key, result) => replies.set(key, { result })
  client.send = (packet) => replies.set(packet.id, packet)
  client.rpc = async (method, params) => {
    if (method === 'turn/interrupt') return client.interrupt?.promise
    if (method !== 'turn/start') return {}
    starts.push(params)
    return { turn: { id: id() } }
  }
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async () => {}
  const [p] = c.projects
  const worker = (name) => p.workers.find((w) => w.id === name)
  const act = async (type, data) => {
    const result = await c.action({ type, key: id(), project: p.id, ...data })
    await flush()
    return result
  }
  const assign = (worker, params) => act('task', { worker, title: 'Build ' + worker, ...params })
  const request = async (threadId, method, body, turnId = worker(threadId).run.turn) => {
    const key = id()
    client.emit('request', { id: key, method, params: { threadId, turnId, ...body } })
    await flush()
    return replies.get(key)
  }
  const tool = (threadId, tool, args, callId = id(), turnId) =>
    request(threadId, 'item/tool/call', { tool, arguments: args, callId }, turnId)
  const finish = async (threadId, status = 'completed') => {
    const w = worker(threadId)
    w.run.output = 'Result from ' + threadId
    client.emit('event', { method: 'turn/completed', params: { threadId, turn: { id: w.run.turn, status } } })
    await flush()
  }
  return { c, p, client, starts, worker, act, assign, request, tool, finish }
}

test('a stopping turn cannot replay cached calls, send orphan questions or create workers', async (t) => {
  const { c, p, client, starts, worker, act, assign, request, tool, finish } = fixture(t)
  const task = await assign('A')
  const turn = worker('A').run.turn
  const note = { text: 'Already recorded' }
  assert.equal((await tool('A', 'relay_note', note, 'prior')).result.success, true)
  const gate = (client.interrupt = Promise.withResolvers())
  const stopping = act('cancel', { id: task, expectedTurnId: turn })
  const question = { kind: 'question', to: 'B', text: 'Choose a route' }
  assert.ok((await tool('A', 'relay_send', question)).error)
  assert.ok((await tool('A', 'relay_note', note, 'prior')).error)
  assert.ok((await request('A', 'item/commandExecution/requestApproval', { command: 'example' })).error)
  gate.resolve({})
  await stopping
  // Even a successful interrupt RPC is only intent until the turn ends.
  assert.ok((await tool('A', 'relay_delegate', { to: 'Extra', goal: 'Do not start', role: 'Design' })).error)
  assert.throws(() => c.agent(p, worker('A'), 'relay_send', question), /stopping/)
  await finish('A', 'interrupted')
  assert.equal(p.tasks[0].status, 'cancelled')
  assert.equal(p.notes.length, 1)
  assert.equal(p.workers.length, 4)
  assert.deepEqual(p.messages, [])
  assert.deepEqual(p.issues, [])
  assert.deepEqual(
    starts.map((x) => x.threadId),
    ['A'],
  )
  await assign('A')
  assert.ok((await tool('A', 'relay_send', question, 'late', turn)).error)
  assert.deepEqual(p.messages, [])
  assert.deepEqual(
    starts.map((x) => x.threadId),
    ['A', 'A'],
  )
})

test('a late answer during interruption cannot wake a waiting assignment or discard its question', async (t) => {
  const { p, starts, act, assign, tool, finish } = fixture(t)
  await assign('A')
  const asking = await assign('B')
  await tool('B', 'relay_send', { kind: 'question', to: 'A', text: 'Which route?' })
  const [question] = p.messages
  await finish('B')
  await act('interrupt', { worker: 'A' })
  const reply = { kind: 'message', replyTo: question.id, to: 'B', text: 'Stale answer' }
  assert.ok((await tool('A', 'relay_send', reply)).error)
  await finish('A', 'interrupted')
  assert.equal(question.state, 'received')
  assert.equal(p.tasks[1].status, 'waiting')
  assert.equal(starts.length, 2)
  const [issue] = p.issues
  assert.equal(issue.message, question.id)
  assert.equal(issue.task, asking)
  await act('resolve', { id: issue.id, answer: 'Use /api' })
  assert.equal(question.state, 'acted')
  assert.equal(p.messages[0].resume, asking)
  assert.equal(p.messages[0].state, 'received')
  assert.deepEqual(
    starts.map((x) => x.threadId),
    ['A', 'B', 'B'],
  )
})

test('a rejected interrupt restores live calls, and a successful completion can still win cancellation', async (t) => {
  const { p, client, act, assign, tool, finish } = fixture(t)
  const task = await assign('A')
  const gate = (client.interrupt = Promise.withResolvers())
  const stopped = act('cancel', { id: task })
  const note = { text: 'Retain only on retry' }
  assert.ok((await tool('A', 'relay_note', note, 'retry')).error)
  gate.reject(new Error('Interrupt failed'))
  await assert.rejects(stopped, /Interrupt failed/)
  assert.equal((await tool('A', 'relay_note', note, 'retry')).result.success, true)
  assert.equal(p.notes.length, 1)
  delete client.interrupt
  await act('cancel', { id: task })
  await finish('A')
  assert.equal(p.tasks[0].status, 'completed')
  assert.equal(p.tasks[0].result, 'Result from A')
})

test('after a child cancellation the lead still reviews remaining results before downstream work', async (t) => {
  const { p, starts, act, assign, finish } = fixture(t)
  const parent = await assign('A')
  const child = await assign('B', { parent })
  await assign('C', { parent })
  await finish('A')
  await act('cancel', { id: child })
  await finish('B', 'interrupted')
  assert.equal(p.tasks[0].status, 'waiting')
  const follow = await assign('D', { deps: [parent] })
  assert.equal(p.tasks.find((t) => t.id === follow).status, 'waiting')
  // The skipped report edge must not hide an explicit cancelled prerequisite.
  await assert.rejects(assign('D', { deps: [parent, child] }), /cancelled/)
  await assert.rejects(assign('D', { deps: [child, parent] }), /cancelled/)
  await finish('C')
  assert.equal(p.tasks[0].status, 'working')
  assert.deepEqual(
    starts.map((x) => x.threadId),
    ['A', 'B', 'C', 'A'],
  )
  const context = starts.at(-1).additionalContext.relay.value
  assert.match(context, /Cancelled by developer/)
  assert.match(context, /Result from C/)
  await finish('A')
  assert.equal(p.tasks[0].status, 'completed')
  assert.equal(p.tasks.find((t) => t.id === follow).status, 'working')
  await assign('B', { deps: [parent] })
  assert.deepEqual(
    starts.map((x) => x.threadId),
    ['A', 'B', 'C', 'A', 'D', 'B'],
  )
})
