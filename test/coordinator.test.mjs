import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate as flush } from 'node:timers/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { makeProject, id, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'
import { groupText } from './helpers/context-groups.mjs'

// Never call a live model in these tests. Complete each turn explicitly so
// notification ordering, disconnects and concurrent delivery are reproducible.
class Client extends EventEmitter {
  constructor(cwd) {
    super()
    this.cwd = cwd
  }
  online = true
  signedIn = true
  calls = []
  answers = []
  async rpc(method, params) {
    this.calls.push({ method, params })
    switch (method) {
      case 'turn/start':
        return { turn: { id: id(), status: 'inProgress' } }
      case 'thread/fork':
      case 'thread/start':
        return { thread: { id: id(), status: { type: 'idle' } } }
      case 'thread/resume':
        return { thread: { id: params.threadId, status: { type: 'idle' } } }
      case 'thread/list':
        return { data: [{ id: 'imported', name: 'External', cwd: params.cwd }] }
      case 'thread/read':
        return { thread: { id: params.threadId, cwd: this.cwd } }
      default:
        return {}
    }
  }
  async history() {
    return [{ items: [{ type: 'agentMessage', text: 'hello', id: 'fromCodex' }] }]
  }
  answer(key, result) {
    this.answers.push({ key, result })
  }
  count(method) {
    return this.calls.filter((c) => c.method === method).length
  }
  event(w, method, fields) {
    this.emit('event', { method, params: { threadId: w.codex, turnId: w.run.turn, ...fields } })
  }
  finish(w, status = 'completed') {
    this.event(w, 'turn/completed', { turn: { id: w.run.turn, status } })
  }
  request(w, method, params) {
    const key = id()
    this.emit('request', { id: key, method, params: { threadId: w.codex, turnId: w.run.turn, ...params } })
    return key
  }
  tool(w, tool, args, callId = id()) {
    const key = this.request(w, 'item/tool/call', { tool, arguments: args, callId })
    const item = this.answers.find((x) => x.key === key)
    return item?.result
  }
}

async function fixture(t) {
  const db = new Store(':memory:')
  const cwd = temporaryRepository(t)
  const client = new Client(cwd)
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'mock', dirty: false }),
  })
  const p = makeProject('test', cwd, 'main')
  c.projects.push(p)
  const action = (type, data = {}) => c.action({ type, key: id(), project: p.id, ...data })
  await action('worker', { name: 'A', role: 'Lead', lead: true, skin: 0 })
  await action('worker', { name: 'B', role: 'Developer', skin: 1 })
  const [a, b] = p.workers
  const assign = async (w, title = 'Build tests', args = {}) => {
    const key = await action('task', { title, worker: w.id, ...args })
    await flush()
    return p.tasks.find((t) => t.id === key)
  }
  t.after(() => db.close())
  return { db, c, p, client, action, a, b, assign }
}

test('demo is isolated, decisions unblock work, completed dependencies dispatch once', async (t) => {
  const { client, c } = await fixture(t)
  const p = c.projects[0]
  const exec = (type, args) => c.action({ type, project: p.id, key: id(), ...args })
  const i = p.issues[0]
  await exec('resolve', { id: i.id, answer: i.recommendation })
  assert.equal(p.tasks.find((x) => x.id === i.task).status, 'working')
  assert.equal(p.notes[0].issue, i.id)
  await exec('complete', { id: i.task })
  assert.equal(p.tasks.find((x) => x.deps.includes(i.task)).status, 'working')
  await assert.rejects(exec('complete', { id: i.task }))
  assert.equal(client.calls.length, 0)
})

test('stable queue, persisted action identity, dependencies and role assignments', async (t) => {
  const { client, action, a, b, assign, p, c, db } = await fixture(t)
  const payload = { key: id(), title: 'Define API', worker: a.id }
  const [key, duplicate] = await Promise.all([action('task', payload), action('task', payload)])
  assert.equal(key, duplicate)
  const next = await assign(a, 'Deploy later')
  const follow = await assign(b, 'Integrate', { deps: [key] })
  assert.equal(next.status, 'queued')
  assert.equal(follow.status, 'waiting')
  assert.equal(client.count('turn/start'), 1)
  client.event(a, 'item/completed', { item: { type: 'agentMessage', text: 'Use /session', id: id() } })
  client.finish(a)
  await flush()
  assert.equal(client.count('turn/start'), 3)
  assert.equal(follow.status, 'working')
  assert.equal(next.status, 'working')
  assert.equal(client.count('thread/start'), 2)
  const params = client.calls.filter((x) => x.method === 'turn/start').at(-1).params
  assert.doesNotMatch(groupText(params.additionalContext), /Use \/session/)
  assert.deepEqual(JSON.parse(groupText(params.additionalContext, 'relayResults')), [
    { id: 'R1', source: 'result', text: 'Use /session', truncated: false },
  ])
  client.finish(a)
  client.finish(b)
  assert.equal(await action('task', payload), key)
  assert.equal(p.tasks.length, 3)
  assert.equal(c.snapshot().projects.at(-1).calls, undefined)
  assert.ok(db.history(p).length >= 8)
})

test('real requests block until a human responds and secrets are never auto-approved', async (t) => {
  const { client, p, action, a, assign } = await fixture(t)
  const task = await assign(a)
  client.request(a, 'item/commandExecution/requestApproval', {
    command: 'example',
    reason: 'Requires permission',
  })
  assert.equal(task.status, 'blocked')
  assert.equal(client.answers.length, 0)
  const issue = p.issues[0]
  await action('resolve', { id: issue.id, answer: 'Decline' })
  assert.equal(client.answers[0].result.decision, 'decline')
  assert.equal(task.status, 'working')
  await assert.rejects(action('resolve', { id: issue.id, answer: 'Allow once' }))
  client.tool(a, 'relay_decide', { question: 'How long?', reason: 'Expiry', recommendation: 'Seven days' })
  assert.equal(task.status, 'blocked')
  await action('resolve', { id: p.issues[0].id, answer: 'One day' })
  assert.equal(p.notes[0].decision, true)
  assert.equal(client.count('turn/start'), 1)
  assert.match(client.answers.at(-1).result.contentItems[0].text, /One day/)
})

test('question and answer wait for acknowledgement, then resume precisely once', async (t) => {
  const { client, p, a, b, assign } = await fixture(t)
  const task = await assign(a)
  const call = id()
  const args = { kind: 'question', to: b.name, text: 'What is the endpoint?' }
  const result = client.tool(a, 'relay_send', args, call)
  assert.equal(result.success, true)
  assert.deepEqual(client.tool(a, 'relay_send', args, call), result)
  assert.equal(p.messages.length, 1)
  const q = p.messages[0]
  assert.equal(q.state, 'sent')
  client.finish(a)
  await flush()
  assert.equal(task.status, 'waiting')
  assert.equal(q.state, 'received')
  assert.equal(
    client.tool(b, 'relay_send', { kind: 'message', to: 'A', replyTo: q.id, text: '/login' }).success,
    true,
  )
  client.finish(b)
  await flush()
  assert.equal(task.status, 'working')
  assert.equal(q.state, 'acted')
  assert.equal(p.messages[0].state, 'received')
  assert.equal(a.run.task, task.id)
  client.finish(a)
  await flush()
  assert.equal(task.status, 'completed')
  assert.equal(client.count('turn/start'), 3)
})

test('steer, acknowledge and hand off without rerunning an active assignment', async (t) => {
  const { client, p, a, b, assign, action } = await fixture(t)
  await assign(b)
  await action('chat', { worker: b.id, text: 'Change direction' })
  await action('message', {
    from: a.id,
    to: b.id,
    kind: 'handoff',
    text: 'Done',
    files: 'src/test.ts',
    remaining: 'Check it',
  })
  await flush()
  assert.equal(p.messages[0].state, 'received')
  assert.match(b.chat.at(-1).text, /Check it/)
  assert.equal(client.count('turn/start'), 1)
  assert.equal(client.count('turn/steer'), 2)
  client.tool(b, 'relay_ack', { id: p.messages[0].id, result: 'Verified' })
  assert.equal(p.messages[0].state, 'acted')
  assert.equal(p.messages[0].result, 'Verified')
})

test('only a lead may create workers, with explicit capacity, and reviews results', async (t) => {
  const { client, p, a, b, assign, action } = await fixture(t)
  const parent = await assign(a)
  await assign(b, 'Other work')
  const args = { to: 'C', goal: 'Design API', context: 'API ownership', expected: 'Spec', role: 'Architect' }
  assert.equal(client.tool(a, 'relay_delegate', args).success, false)
  await action('limits', { workerLimit: 3 })
  assert.equal(client.tool(b, 'relay_delegate', args).success, false)
  assert.equal(client.tool(a, 'relay_delegate', { ...args, after: parent.id }).success, false)
  assert.equal(client.tool(a, 'relay_delegate', args).success, true)
  assert.equal(client.tool(a, 'relay_delegate', { ...args, to: 'D' }).success, false)
  const child = p.workers[2]
  assert.equal(p.workers.length, 3)
  client.finish(a)
  assert.equal(parent.status, 'waiting')
  await flush()
  client.finish(child)
  await flush()
  assert.equal(parent.status, 'working')
  assert.equal(a.run.task, parent.id)
  client.finish(a)
  assert.equal(parent.status, 'completed')
})

test('overlap pauses before dispatch, wait creates a dependency', async (t) => {
  const { client, p, a, b, assign, action } = await fixture(t)
  const first = await assign(a, 'A', { files: 'src/api' })
  const next = await assign(b, 'B', { files: 'src/api/session.ts' })
  assert.equal(next.status, 'blocked')
  assert.equal(client.count('turn/start'), 1)
  await action('resolve', { id: p.issues[0].id, answer: 'Wait' })
  assert.equal(next.status, 'waiting')
  assert.deepEqual(next.deps, [first.id])
  client.finish(a)
  await flush()
  assert.equal(next.status, 'working')
})

test('restart preserves identity, flags uncertain work and never replays it automatically', async (t) => {
  const { p, a, assign, db } = await fixture(t)
  const task = await assign(a)
  const fresh = new Client(p.cwd)
  const c = new Coordinator(db, fresh, undefined, {
    observeCheckout: () => ({ branch: 'mock', dirty: false }),
  })
  const restored = c.projects.find((x) => x.id === p.id)
  fresh.emit('ready')
  await flush()
  assert.equal(restored.tasks[0].status, 'interrupted')
  assert.equal(fresh.count('turn/start'), 0)
  assert.equal(restored.issues[0].task, task.id)
  await c.action({ type: 'resolve', project: p.id, key: id(), id: restored.issues[0].id, answer: 'Resume' })
  await flush()
  assert.equal(fresh.count('thread/resume'), 1)
  assert.equal(fresh.count('turn/start'), 1)
  assert.equal(restored.workers[0].codex, a.codex)
})

test('reassignment waits until interruption, then starts on the new worker', async (t) => {
  const { client, a, b, assign, action } = await fixture(t)
  const task = await assign(a)
  await action('reassign', { id: task.id, worker: b.id })
  assert.equal(client.count('turn/interrupt'), 1)
  assert.equal(client.count('turn/start'), 1)
  client.finish(a, 'interrupted')
  await flush()
  assert.equal(client.count('turn/start'), 2)
  assert.equal(b.run.task, task.id)
  await action('cancel', { id: task.id })
  client.finish(b, 'interrupted')
  assert.equal(task.status, 'cancelled')
})

test('Codex import, fork and archive keep identities distinct', async (t) => {
  const { client, p, action } = await fixture(t)
  const [choice] = await action('listThreads')
  const key = await action('worker', { name: 'C', role: 'Review', importId: choice.id })
  assert.equal((await action('listThreads')).length, 0)
  const fork = await action('worker', { name: 'D', role: 'Check', fork: key })
  const [source, child] = p.workers.slice(-2)
  assert.notEqual(child.codex, source.codex)
  assert.equal(child.chat[0].text, 'hello')
  await action('archive', { id: fork })
  assert.equal(client.count('thread/archive'), 1)
  await action('restore', { id: fork })
  assert.equal(client.count('thread/unarchive'), 1)
})

test('one process at a time owns the persistent queue, and can reopen it', () => {
  const path = mkdtempSync(join(tmpdir(), 'relay-store-'))
  const file = join(path, 'relay.sqlite')
  try {
    const db = new Store(file)
    db.save(makeProject('saved', '/repo', 'main'))
    assert.throws(() => new Store(file), /already owns/)
    db.close()
    const restored = new Store(file)
    assert.equal(restored.load()[0].name, 'saved')
    restored.close()
  } finally {
    rmSync(path, { recursive: true, force: true })
  }
})

test('manual delegation prevents cycles and the lead waits for child review', async (t) => {
  const { c } = await fixture(t)
  const p = c.projects[0]
  const act = (type, data) => c.action({ type, key: id(), project: p.id, ...data })
  const lead = await act('worker', { name: 'Manager', role: 'Owner', lead: true })
  const parentKey = await act('task', { worker: lead, title: 'Test releases' })
  const parent = p.tasks.find((x) => x.id === parentKey)
  const worker = await act('worker', { name: 'Temp', role: 'Tester' })
  const args = { parent: parent.id, worker, title: 'Check integration' }
  await assert.rejects(act('task', { ...args, worker: parent.worker }))
  await assert.rejects(act('task', { ...args, deps: [parent.id] }))
  const child = await act('task', args)
  await act('complete', { id: parent.id })
  assert.equal(parent.status, 'waiting')
  assert.deepEqual(parent.deps, [child])
  await act('complete', { id: child })
  assert.equal(parent.status, 'working')
  await act('complete', { id: parent.id })
  assert.equal(parent.status, 'completed')
  await assert.rejects(act('task', args))
})

test('a fast answer waits for the asking turn to finish instead of racing a steer', async (t) => {
  const { client, p, a, b, assign, action } = await fixture(t)
  const task = await assign(a)
  client.tool(a, 'relay_send', { kind: 'question', to: b.name, text: 'API route?' })
  await flush()
  const question = p.messages[0]
  await action('ack', { id: question.id, result: '/session' })
  assert.equal(question.actedByUser, true)
  assert.equal(p.messages[0].createdByUser, true)
  assert.equal(client.count('turn/steer'), 0)
  assert.equal(client.count('turn/start'), 2)
  client.finish(a)
  await flush()
  assert.equal(task.status, 'working')
  assert.equal(a.run.task, task.id)
  assert.equal(client.count('turn/start'), 3)
  client.finish(a)
  assert.equal(task.status, 'completed')
})

test('a stale completion cannot consume a later turn, even during startup', async (t) => {
  const { client, a, assign } = await fixture(t)
  await assign(a, 'First')
  const old = a.run.turn
  const next = await assign(a, 'Next')
  const late = () =>
    client.emit('event', {
      method: 'turn/completed',
      params: { threadId: a.codex, turn: { id: old, status: 'completed' } },
    })
  client.finish(a)
  late()
  await flush()
  late()
  assert.equal(next.status, 'working')
  assert.notEqual(a.run.turn, old)
  client.finish(a)
  assert.equal(next.status, 'completed')
})

test('disconnect expires approval callbacks and forces explicit resumption', async (t) => {
  const { client, a, p, action, assign } = await fixture(t)
  const task = await assign(a)
  client.request(a, 'item/permissions/requestApproval', { permissions: { network: { enabled: true } } })
  const prompt = p.issues[0]
  client.emit('offline', 'Test disconnect')
  assert.equal(task.status, 'interrupted')
  assert.equal(prompt.closed, 'Expired')
  await assert.rejects(action('resolve', { id: prompt.id, answer: 'Allow once' }))
  client.emit('ready')
  assert.equal(client.count('turn/start'), 1)
  await action('resolve', { id: p.issues[0].id, answer: 'Resume' })
  await flush()
  assert.equal(client.count('turn/start'), 2)
  assert.equal(client.count('thread/resume'), 1)
})

test('failed message delivery is recoverable and does not mark the note received early', async (t) => {
  const { client, b, p, action } = await fixture(t)
  const rpc = client.rpc.bind(client)
  client.rpc = async (method, params) => {
    if (method === 'turn/start') throw new Error('Not connected')
    return rpc(method, params)
  }
  await action('message', { to: b.id, text: 'One note', kind: 'message' })
  await flush()
  const m = p.messages[0]
  assert.equal(m.state, 'sent')
  assert.ok(m.failed)
  client.rpc = rpc
  await action('resolve', { id: p.issues[0].id, answer: 'Resume' })
  await flush()
  assert.equal(m.state, 'received')
  assert.equal(p.messages.length, 1)
  assert.equal(client.count('turn/start'), 1)
})

test('an unanswered peer question reaches the inbox instead of using an unrelated result', async (t) => {
  const { client, a, b, p, action, assign } = await fixture(t)
  const task = await assign(a)
  await assign(b, 'Other work')
  client.tool(a, 'relay_send', { kind: 'question', to: b.name, text: 'Which endpoint?' })
  await flush()
  client.event(b, 'item/completed', { item: { type: 'agentMessage', text: 'Other work done.', id: id() } })
  client.finish(b)
  client.finish(a)
  assert.equal(p.messages[0].state, 'received')
  assert.equal(p.issues[0].message, p.messages[0].id)
  assert.equal(task.status, 'waiting')
  await action('resolve', { id: p.issues[0].id, answer: '/login' })
  await flush()
  assert.equal(task.status, 'working')
  assert.equal(a.run.task, task.id)
  assert.equal(p.messages[1].result, '/login')
  assert.equal(p.notes[0].decision, true)
})

test('a result can be sent back to its owner before dependents are released', async (t) => {
  const { a, b, action, client, p, assign } = await fixture(t)
  const first = await assign(a, 'Define the contract', { review: true })
  const next = await assign(b, 'Use the contract', { deps: [first.id] })
  const complete = (text) => {
    client.event(a, 'item/completed', { item: { type: 'agentMessage', text, id: id() } })
    client.finish(a)
  }
  complete('v1')
  assert.equal(first.status, 'blocked')
  const review = p.issues[0]
  assert.equal(review.result, 'v1')
  assert.equal(next.status, 'waiting')
  await action('resolve', { id: review.id, revise: true, answer: 'Use version 2' })
  await flush()
  assert.equal(first.status, 'working')
  assert.match(JSON.stringify(client.calls.filter((x) => x.method === 'turn/start').at(-1)), /Use version 2/)
  complete('v2')
  assert.equal(p.issues[0].result, 'v2')
  assert.equal(next.status, 'waiting')
  await action('resolve', { id: p.issues[0].id, answer: 'Accept result' })
  await flush()
  assert.equal(first.status, 'completed')
  assert.equal(next.status, 'working')
  assert.equal(client.count('turn/start'), 3)
})

test('a paused queue holds new tasks and deliveries, even after a dependency is cancelled', async (t) => {
  const { a, b, client, action, p, assign } = await fixture(t)
  await action('pause', { paused: true })
  const pre = await assign(a, 'API')
  const work = await assign(b, 'UI', { deps: [pre.id] })
  await action('cancel', { id: pre.id })
  await action('message', { to: a.id, kind: 'message', text: 'A status update' })
  assert.equal(client.count('turn/start'), 0)
  assert.equal(p.messages[0].state, 'sent')
  await action('pause', { paused: false })
  await flush()
  assert.equal(p.messages[0].state, 'received')
  assert.equal(work.status, 'waiting')
  assert.equal(p.issues[0].kind, 'dependency')
  await action('resolve', {
    id: p.issues[0].id,
    answer: 'Skip cancelled prerequisites',
    expectedAssignmentVersion: assignmentVersion(work),
    cancelledPrerequisites: [pre.id],
  })
  await flush()
  assert.equal(work.status, 'working')
  assert.equal(client.count('turn/start'), 2)
})

test('handoff stays linked to the completed task when its sender moves on', async (t) => {
  const { a, b, client, action, p, assign } = await fixture(t)
  const first = await assign(a, 'Map existing routes')
  client.finish(a)
  await assign(a, 'Document another endpoint')
  const key = await action('message', {
    from: a.id,
    to: b.id,
    task: first.id,
    kind: 'handoff',
    text: 'API ready',
    files: 'routes.js',
    remaining: 'Confirm the payload shape',
  })
  await flush()
  assert.equal(p.messages[0].id, key)
  assert.equal(p.messages[0].task, first.id)
  assert.equal(p.messages[0].state, 'received')
  assert.match(
    JSON.stringify(client.calls.filter((x) => x.method === 'turn/start').at(-1)),
    /Confirm the payload shape/,
  )
  assert.equal(client.tool(b, 'relay_ack', { id: key, result: 'Confirmed' }).success, true)
  assert.equal(p.messages[0].state, 'acted')
  await assert.rejects(
    action('message', { from: b.id, to: a.id, task: first.id, kind: 'handoff', text: 'Invalid attribution' }),
  )
})

test('repository isolation keeps a sibling project out of agent context and delivery', async (t) => {
  const { a, client, action, c, assign } = await fixture(t)
  const other = makeProject('Other', '/unrelated', 'main')
  other.brief.goals = 'Confidential sibling context'
  c.projects.push(other)
  const remote = await c.action({
    type: 'worker',
    project: other.id,
    key: id(),
    name: 'Elsewhere',
    role: 'Reviewer',
  })
  await assign(a, 'Build a report')
  assert.doesNotMatch(JSON.stringify(client.calls), /Confidential sibling context/)
  assert.doesNotMatch(JSON.stringify(client.tool(a, 'relay_team', {})), /Elsewhere/)
  await assert.rejects(action('message', { to: remote, kind: 'message', text: 'Misdirected' }))
  assert.equal(
    client.tool(a, 'relay_send', { to: 'Elsewhere', kind: 'message', text: 'Misdirected' }).success,
    false,
  )
  assert.equal(other.messages.length, 0)
})

test('model, effort and private instructions apply per worker and can revert to project settings', async (t) => {
  const { p, client, action, a, b, assign } = await fixture(t)
  client.accountDefault = 'primary'
  client.models = [
    { id: 'primary', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
    { id: 'specialist', efforts: ['low', 'medium'], defaultEffort: 'medium' },
  ]
  await action('limits', { workerLimit: 4, model: 'primary', effort: 'high', defaultReview: true })
  await action('editWorker', {
    id: a.id,
    role: a.role,
    name: a.name,
    skin: a.skin,
    lead: true,
    model: 'specialist',
    effort: 'low',
    instructions: 'Check schema compatibility first.',
  })
  const t1 = await assign(a)
  const t2 = await assign(b, 'Other goal', { review: false })
  const turns = () => client.calls.filter((x) => x.method === 'turn/start').map((x) => x.params)
  assert.equal(t1.review, true)
  assert.equal(t2.review, false)
  assert.equal(turns()[0].model, 'specialist')
  assert.equal(turns()[0].effort, 'low')
  assert.match(groupText(turns()[0].additionalContext), /Check schema compatibility/)
  assert.equal(turns()[1].model, 'primary')
  assert.equal(turns()[1].effort, 'high')
  const otherContext = groupText(turns()[1].additionalContext)
  assert.ok(otherContext)
  assert.doesNotMatch(otherContext, /Check schema compatibility/)
  client.finish(a)
  assert.equal(t1.status, 'blocked')
  await action('resolve', { id: p.issues[0].id, answer: 'Accept result' })
  await action('editWorker', {
    id: a.id,
    role: a.role,
    name: a.name,
    skin: a.skin,
    lead: true,
    model: '',
    effort: '',
    instructions: '',
  })
  await action('chat', { worker: a.id, text: 'Follow up' })
  await flush()
  assert.equal(turns().at(-1).model, 'primary')
  assert.equal(turns().at(-1).effort, 'high')
  const resetContext = groupText(turns().at(-1).additionalContext)
  assert.ok(resetContext)
  assert.doesNotMatch(resetContext, /Check schema compatibility/)
  assert.equal(p.tasks.at(-1).review, true)
  await assert.rejects(action('limits', { workerLimit: 3, model: 'missing' }))
  await assert.rejects(action('worker', { name: 'X', role: 'Review', model: 'specialist', effort: 'high' }))
})

async function sameQuestion(t) {
  const ctx = await fixture(t)
  const { client, p, a, b, assign } = ctx
  const title = 'Which API version?'
  for (const worker of [a, b]) {
    await assign(worker, 'Build ' + worker.name)
    client.tool(worker, 'relay_decide', { question: title, reason: 'Route ' + worker.name })
  }
  const ids = p.issues.map((i) => i.id)
  const batch = { ids, title, answer: 'Ship v2', key: id() }
  return { ...ctx, batch }
}

test('one reviewed answer resolves the exact requests once with a single sourced decision', async (t) => {
  const { p, client, action, batch, db } = await sameQuestion(t)
  const result = await action('resolveGroup', batch)
  assert.deepEqual(result, { resolved: batch.ids, remaining: [] })
  assert.deepEqual(await action('resolveGroup', batch), result)
  assert.equal(client.answers.length, 2)
  assert.deepEqual(
    client.answers.map((a) => a.key),
    p.issues.map((i) => i.request),
  )
  const saved = db.load().find((pr) => pr.id === p.id)
  assert.equal(saved.notes.length, 1)
  assert.deepEqual(
    saved.notes[0].sources.map((s) => s.issue),
    batch.ids,
  )
  assert.ok(saved.tasks.every((t) => t.status === 'working'))
  for (const s of saved.notes[0].sources)
    assert.equal(
      saved.workers.find((w) => w.id === s.worker).chat.find((c) => c.id === s.source).text,
      batch.answer,
    )
})

test('a stale, permission, peer or mixed selection cannot trigger any reply', async (t) => {
  const { p, client, action, batch } = await sameQuestion(t)
  const issue = p.issues[1]
  for (const change of [
    { title: 'Other question' },
    { closed: 'done' },
    { kind: 'permission' },
    { method: 'item/tool/requestUserInput' },
    { permissions: {} },
    { peerQuestion: true },
    { message: 'm' },
    { questions: [] },
    { worker: 'unknown' },
  ]) {
    p.issues[1] = { ...issue, ...change }
    await assert.rejects(action('resolveGroup', batch), /changed/)
  }
  p.issues[1] = issue
  await assert.rejects(action('resolveGroup', { ...batch, ids: [issue.id, issue.id] }))
  await assert.rejects(action('resolveGroup', { ...batch, answer: ' ' }))
  assert.deepEqual(client.answers, [])
  assert.equal(p.notes.length, 0)
})

test('a dropped second reply records only the first success and never resends it', async (t) => {
  const { p, client, action, batch } = await sameQuestion(t)
  const send = client.answer.bind(client)
  client.answer = (key, data) => {
    if (client.answers.length) throw new Error('Offline')
    send(key, data)
  }
  const result = await action('resolveGroup', batch)
  assert.deepEqual(result.resolved, [batch.ids[0]])
  assert.deepEqual(result.remaining, [batch.ids[1]])
  assert.ok(result.error)
  assert.equal(p.issues[1].closed, undefined)
  assert.equal(p.notes[0].sources.length, 1)
  assert.deepEqual(await action('resolveGroup', batch), result)
  await assert.rejects(action('resolveGroup', { ...batch, key: id() }))
  assert.equal(client.answers.length, 1)
})

test('concurrent requests in different projects never share a transport result', async (t) => {
  const { c, p } = await fixture(t)
  const q = makeProject('Other', temporaryRepository(t), 'main')
  c.projects.push(q)
  const key = id()
  const [created, paused] = await Promise.all([
    c.action({ type: 'worker', project: p.id, key, name: 'QA', role: 'Test' }),
    c.action({ type: 'pause', project: q.id, key, paused: true }),
  ])
  assert.equal(p.workers.at(-1).id, created)
  assert.notEqual(created, paused)
  assert.equal(q.paused, true)
})

test('workspace reads use their own adapters and do not write request history', async (t) => {
  const { p, action, client } = await fixture(t)
  const calls = JSON.stringify(p.calls)
  const events = p.events.length
  await assert.rejects(action('githubList', { state: 'open' }), /Use a GitHub\.com origin/)
  assert.equal(client.calls.length, 0)
  await action('readQuota')
  assert.equal(client.count('account/rateLimits/read'), 1)
  assert.deepEqual((await action('listFiles')).files, [])
  assert.equal(JSON.stringify(p.calls), calls)
  assert.equal(p.events.length, events)
})

for (const outcome of ['completed', 'failed']) {
  test('a late interrupt response never reassigns a turn that already ' + outcome, async (t) => {
    const { a, b, assign, action, client } = await fixture(t)
    const task = await assign(a, 'Deliver the report')
    const blocked = Promise.withResolvers()
    const rpc = client.rpc.bind(client)
    client.rpc = (method, args) => (method === 'turn/interrupt' ? blocked.promise : rpc(method, args))
    client.event(a, 'item/completed', { item: { type: 'agentMessage', id: id(), text: 'Sent the report' } })
    const pending = action('reassign', { id: task.id, worker: b.id })
    client.finish(a, outcome)
    await flush()
    blocked.reject(new Error('Already ended'))
    await assert.rejects(pending, /ended before/)
    assert.equal(client.count('turn/start'), 1)
    assert.equal(task.worker, a.id)
    assert.equal(task.status, outcome)
    if (outcome === 'completed') assert.equal(task.result, 'Sent the report')
    assert.deepEqual(
      task.attempts.map((a) => a.status),
      [outcome],
    )
  })
}

test('reused project-local identifiers never cross file approval boundaries', async (t) => {
  const { c, p, a, assign, client } = await fixture(t)
  const q = makeProject('Other', temporaryRepository(t), 'main')
  c.projects.push(q)
  await c.action({ project: q.id, type: 'worker', key: a.id, name: 'Different owner', role: 'Writer' })
  const b = q.workers[0]
  await assign(a)
  await c.action({ project: q.id, type: 'task', key: id(), worker: b.id, title: 'Other work' })
  await flush()
  function patch(worker, diff) {
    client.event(worker, 'item/started', {
      item: { type: 'fileChange', id: 'patch', changes: [{ path: 'index.js', diff }] },
    })
  }
  patch(a, 'ALPHA')
  patch(b, 'BETA')
  client.request(a, 'item/fileChange/requestApproval', { itemId: 'patch' })
  assert.match(p.issues[0].reason, /ALPHA/)
  assert.doesNotMatch(p.issues[0].reason, /BETA/)
  client.request(b, 'item/fileChange/requestApproval', { itemId: 'patch' })
  assert.match(q.issues[0].reason, /BETA/)
  assert.doesNotMatch(q.issues[0].reason, /ALPHA/)
})

test('lead replacement checks the approved predecessor before and after a delayed import', async (t) => {
  const { client, p, a, b, action } = await fixture(t)
  const gate = Promise.withResolvers()
  const original = client.rpc.bind(client)
  client.rpc = (method, params) => (method === 'thread/read' ? gate.promise : original(method, params))
  const pending = action('worker', {
    name: 'Incoming',
    role: 'Lead',
    lead: true,
    expectedLeadId: a.id,
    importId: 'imported',
  })
  await action('editWorker', { id: b.id, name: b.name, role: b.role, lead: true, expectedLeadId: a.id })
  gate.resolve({ thread: { id: 'imported', cwd: p.cwd } })
  await assert.rejects(pending, /lead changed/)
  for (const expectedLeadId of [a.id, null]) {
    await assert.rejects(
      action('worker', { name: 'Late', role: 'Lead', lead: true, expectedLeadId }),
      /lead changed/,
    )
    await assert.rejects(
      action('editWorker', { id: a.id, name: a.name, role: a.role, lead: true, expectedLeadId }),
      /lead changed/,
    )
  }
  assert.deepEqual(
    p.workers.filter((w) => w.lead).map((w) => w.id),
    [b.id],
  )
  assert.equal(p.workers.length, 2)
  const next = await action('worker', { name: 'New lead', role: 'Lead', lead: true, expectedLeadId: b.id })
  assert.deepEqual(
    p.workers.filter((w) => w.lead).map((w) => w.id),
    [next],
  )
})

for (const together of [false, true]) {
  test(
    'a profile change after review cannot redirect ' +
      (together ? 'a grouped answer' : 'an individual answer'),
    async (t) => {
      const { c, p, a, b, batch, action, client } = await sameQuestion(t)
      const reviewed = () => c.snapshot().projects.find((row) => row.id === p.id).issues
      const selected = () => batch.ids.map((id) => reviewed().find((row) => row.id === id))
      const request = () => {
        const questions = selected()
        const item = questions.find((row) => row.worker === a.id)
        return together
          ? { ...batch, expectedAnswerVersions: questions.map((row) => row.answerVersion).sort() }
          : { key: batch.key, id: item.id, answer: batch.answer, expectedAnswerVersion: item.answerVersion }
      }
      const type = together ? 'resolveGroup' : 'resolve'
      const before = request()
      await action('editWorker', { id: a.id, name: a.name, skin: a.skin, role: 'New owner', lead: true })
      await assert.rejects(action(type, before), /changed/)
      assert.equal(client.answers.length, 0)
      assert.equal(p.notes.length, 0)
      assert.ok(p.issues.every((i) => !i.closed))
      const updated = request()
      assert.notDeepEqual(before, updated)
      // Routine chat activity from another worker should not invalidate approval.
      client.event(b, 'item/completed', { item: { type: 'agentMessage', id: id(), text: 'Still reviewing' } })
      await action(type, updated)
      await action(type, updated)
      assert.equal(client.answers.length, together ? 2 : 1)
      assert.equal(p.notes.length, 1)
    },
  )
}
