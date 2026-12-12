import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

const approved = 'Allow once'
const command = 'item/commandExecution/requestApproval'
const input = 'item/tool/requestUserInput'
const decision = { tool: 'relay_decide', arguments: { question: 'Which version?', reason: 'Choose API' } }

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const answers = []
  const errors = []
  const starts = []
  let c, client
  const restart = () => {
    client = new EventEmitter()
    client.online = client.signedIn = true
    client.answer = (key, result) => answers.push({ key, result })
    client.send = (packet) => errors.push(packet)
    client.rpc = async (method, params) => {
      if (method === 'turn/start') {
        starts.push(params)
        return { turn: { id: id() } }
      }
      return {}
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'mock', dirty: false }) })
    c.bind = async (p, w) => {
      w.codex ??= id()
    }
    client.emit('ready')
  }
  restart()
  const act = (p, type, data) => c.action({ type, project: p.id, key: id(), ...data })
  const worker = async (name) => {
    const p = makeProject(name, '/' + name, 'main')
    c.projects.push(p)
    await act(p, 'worker', { name, role: 'Test' })
    const [w] = p.workers
    await act(p, 'task', { title: 'Update ' + name, worker: w.id })
    await flush()
    return { p, w, task: p.tasks[0] }
  }
  const request = (w, key, method = command, args = {}) =>
    client.emit('request', {
      id: key,
      method,
      params: { threadId: w.codex, turnId: w.run.turn, ...args },
    })
  const event = (w, method, args) => client.emit('event', { method, params: { threadId: w.codex, ...args } })
  const resolved = (w, requestId) => event(w, 'serverRequest/resolved', { requestId })
  const finish = (w) => event(w, 'turn/completed', { turn: { id: w.run.turn, status: 'completed' } })
  const answer = (p, issue, answer = approved) => act(p, 'resolve', { id: issue.id, answer })
  return {
    db,
    restart,
    answers,
    errors,
    starts,
    worker,
    request,
    event,
    resolved,
    finish,
    answer,
    act,
    get c() {
      return c
    },
    get client() {
      return client
    },
    project: (p) => c.projects.find((x) => x.id === p.id),
  }
}

test('Codex resolution targets one worker and one typed request ID, even with concurrent prompts', async (t) => {
  const f = fixture(t)
  const { p, w, task } = await f.worker('A')
  const other = await f.worker('B')
  f.request(w, 0)
  f.request(w, 0)
  f.request(w, '0', input, { questions: [{ id: 'v', question: 'Version?' }] })
  const [choice, approval] = p.issues
  assert.equal(p.issues.length, 2)
  f.resolved(other.w, 0)
  assert.equal(approval.closed, undefined)
  f.resolved(w, 0)
  f.resolved(w, 0)
  assert.equal(approval.closed, 'Resolved by Codex')
  assert.equal(task.status, 'blocked')
  await assert.rejects(f.answer(p, approval))
  assert.equal(choice.closed, undefined)
  await f.act(p, 'resolve', { id: choice.id, answer: 'v2', answers: { v: 'v2' } })
  f.resolved(w, '0')
  assert.equal(choice.closed, 'v2')
  assert.equal(task.status, 'working')
  assert.deepEqual(f.answers, [{ key: '0', result: { answers: { v: { answers: ['v2'] } } } }])
  f.finish(w)
  assert.equal(task.status, 'completed')
})

test('resolution without turnId is ordered behind the request while turn/start is pending', async (t) => {
  const f = fixture(t)
  const gate = Promise.withResolvers()
  const rpc = f.client.rpc
  f.client.rpc = (method, params) => (method === 'turn/start' ? gate.promise : rpc(method, params))
  const { p, w, task } = await f.worker('A')
  f.request(w, 3, command, { turnId: 'soon' })
  f.resolved(w, 3)
  gate.resolve({ turn: { id: 'soon' } })
  await flush()
  assert.equal(p.issues.length, 1)
  assert.equal(p.issues[0].closed, 'Resolved by Codex')
  assert.equal(task.status, 'working')
  assert.deepEqual(f.answers, [])
  assert.deepEqual(f.errors, [])
})

test('turn completion expires every outstanding request before asynchronous checkout observation', async (t) => {
  const f = fixture(t)
  const { p, w, task } = await f.worker('A')
  f.request(w, 1)
  f.request(w, 2, input, { questions: [{ id: 'v', question: 'Version?' }] })
  f.request(w, 3, 'item/tool/call', { callId: 'decision', ...decision })
  const gate = Promise.withResolvers()
  f.c.observeCheckout = () => gate.promise
  f.finish(w)
  f.request(w, 4)
  assert.equal(f.errors[0].id, 4)
  assert.equal(p.issues.length, 3)
  for (const i of p.issues) {
    assert.equal(i.closed, 'Expired')
    await assert.rejects(f.answer(p, i))
  }
  gate.resolve({ branch: 'mock', dirty: false })
  await flush()
  assert.equal(task.status, 'completed')
  assert.equal(w.run, null)
  assert.deepEqual(p.notes, [])
  f.restart()
  assert.ok(f.project(p).issues.every((i) => i.closed === 'Expired'))
  const other = await f.worker('B')
  f.request(other.w, 1)
  await assert.rejects(f.answer(f.project(p), p.issues[2]))
  assert.deepEqual(f.answers, [])
  await f.answer(other.p, other.p.issues[0], 'Decline')
  assert.deepEqual(f.answers, [{ key: 1, result: { decision: 'decline' } }])
})

test('legacy orphaned permissions become a single review on restart, never authorization in another project', async (t) => {
  const f = fixture(t)
  const { p, w } = await f.worker('A')
  f.request(w, 1)
  f.request(w, 2)
  const old = p.issues[0]
  // Simulate an older persisted record which ended the turn but kept its prompts open.
  w.run = null
  f.db.save(p)
  f.restart()
  f.restart()
  const recovered = f.project(p)
  assert.equal(recovered.tasks[0].status, 'interrupted')
  assert.deepEqual(
    recovered.issues.filter((i) => !i.closed).map((i) => i.kind),
    ['interrupted'],
  )
  assert.equal(f.starts.length, 1)
  const other = await f.worker('B')
  f.request(other.w, 2)
  await assert.rejects(f.answer(recovered, old))
  assert.deepEqual(f.answers, [])
  assert.equal(other.task.status, 'blocked')
  await f.answer(other.p, other.p.issues[0])
  assert.deepEqual(f.answers, [{ key: 2, result: { decision: 'accept' } }])
})

test('a request cannot be answered from a different run, thread or turn, or during interruption', async (t) => {
  const f = fixture(t)
  const { p, w } = await f.worker('A')
  f.request(w, 1)
  const issue = p.issues[0]
  const { run, codex } = w
  const { turn } = run
  w.run = { ...run }
  await assert.rejects(f.answer(p, issue), /no longer active/)
  w.run = run
  run.turn = 'other'
  await assert.rejects(f.answer(p, issue), /no longer active/)
  run.turn = turn
  w.codex = 'other'
  await assert.rejects(f.answer(p, issue), /no longer active/)
  w.codex = codex
  await f.act(p, 'interrupt', { id: p.tasks[0].id, worker: w.id })
  await assert.rejects(f.answer(p, issue), /no longer active/)
  assert.deepEqual(f.answers, [])
  f.client.emit('offline', 'Connection lost')
  assert.equal(issue.closed, 'Expired')
  f.client.emit('ready')
  const other = await f.worker('B')
  f.request(other.w, 1)
  await assert.rejects(f.answer(p, issue))
  assert.deepEqual(f.answers, [])
  await f.answer(other.p, other.p.issues[0])
  assert.equal(f.answers.length, 1)
})

test('a final imported decision survives restart without a live provider request or phantom interruption', async (t) => {
  const f = fixture(t)
  const { p, w } = await f.worker('A')
  w.imported = true
  f.event(w, 'item/completed', {
    turnId: w.run.turn,
    item: { type: 'agentMessage', id: id(), text: 'RELAY_' + w.run.key + ' ' + JSON.stringify(decision) },
  })
  f.finish(w)
  f.restart()
  const recovered = f.project(p)
  assert.equal(recovered.workers[0].run, null)
  assert.equal(recovered.tasks[0].attempts[0].status, 'completed')
  assert.equal(recovered.tasks[0].status, 'blocked')
  assert.equal(recovered.issues.length, 1)
  assert.equal(recovered.issues[0].kind, 'question')
  await f.answer(recovered, recovered.issues[0], 'Use version 2')
  await flush()
  assert.deepEqual(f.answers, [])
  assert.equal(f.starts.length, 2)
  assert.equal(recovered.tasks[0].status, 'working')
  assert.match(JSON.stringify(f.starts[1]), /Use version 2/)
})
