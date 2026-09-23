import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { canOmitOverlap } from '../server/overlap-report.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

function fixture(t, saved) {
  const store = saved || new Store(':memory:')
  if (!saved) {
    t.after(() => store.close())
    const project = makeProject('Fixture', '/shared', 'main')
    project.workers = ['App', 'API', 'Design'].map((name) => ({
      id: name,
      name,
      codex: name,
      chat: [],
    }))
    store.save(project)
  }
  const client = new EventEmitter()
  const starts = []
  client.online = client.signedIn = true
  client.rpc = async (method, params) => {
    if (method === 'turn/start') {
      starts.push(params)
      return { turn: { id: id() } }
    }
    if (method === 'turn/steer') return client.steer
    return {}
  }
  const c = new Coordinator(store, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  // The fixture's thread IDs are already bound. No Git or model connection is needed.
  c.bind = async () => {}
  const [p] = c.projects
  const [app, api, design] = p.workers
  const act = (type, data) => c.action({ type, project: p.id, key: id(), ...data })
  async function assign(worker, files, review = false) {
    const key = await act('task', { worker: worker.id, title: worker.name + ' work', files, review })
    await flush()
    return p.tasks.find((t) => t.id === key)
  }
  async function ask() {
    c.post(p, { to: design.id, text: 'Which field?', kind: 'question' }, app.id)
    await flush()
    await c.finish(p, app, { status: 'completed' })
    return p.messages[0]
  }
  async function pump() {
    c.pump(p)
    c.pump(p)
    await flush()
  }
  const runs = () => starts.filter((s) => s.threadId === app.id)
  return { c, p, app, api, design, client, act, assign, ask, pump, runs, store, starts }
}

for (const decision of ['Wait', 'Proceed', 'Cancel']) {
  test('peer answer rechecks shared file ownership before resuming: ' + decision, async (t) => {
    const { c, p, app, api, act, assign, ask, pump, runs } = fixture(t)
    const task = await assign(app, 'src/api')
    const question = await ask()
    assert.equal(task.status, 'waiting')
    const other = await assign(api, 'src/api/name.ts', true)
    assert.equal(other.status, 'working')
    await act('ack', { id: question.id, result: 'displayName' })
    await pump()
    const reply = p.messages[0]
    assert.equal(task.status, 'blocked')
    assert.equal(reply.state, 'sent')
    assert.equal(runs().length, 1)
    assert.equal(p.issues.length, 1)
    const [issue] = p.issues
    assert.equal(issue.kind, 'overlap')
    assert.equal(issue.task, task.id)
    assert.equal(issue.other, other.id)
    if (decision === 'Cancel') {
      await act('cancel', { id: task.id })
      await pump()
      assert.equal(task.status, 'cancelled')
      assert.equal(reply.dismissed, true)
      assert.equal(question.result, 'displayName')
      assert.equal(runs().length, 1)
      return
    }
    await act('resolve', { id: issue.id, answer: decision })
    await pump()
    if (decision === 'Wait') {
      assert.deepEqual(task.deps, [other.id])
      assert.equal(task.status, 'waiting')
      assert.equal(reply.state, 'sent')
      assert.equal(runs().length, 1)
      await c.finish(p, api, { status: 'completed' })
      assert.equal(other.status, 'blocked')
      assert.equal(reply.state, 'sent')
      await act('resolve', { id: p.issues[0].id, answer: 'Accept result' })
      await pump()
    }
    assert.equal(task.status, 'working')
    assert.equal(app.run.task, task.id)
    assert.equal(app.run.delivery, reply.id)
    assert.equal(reply.state, 'received')
    assert.match(runs()[1].input[0].text, /displayName/)
    await c.finish(p, app, { status: 'completed' })
    await pump()
    assert.equal(task.status, 'completed')
    assert.equal(runs().length, 2)
  })
}

test('a question accepted after the recipient finishes reaches the inbox exactly once', async (t) => {
  const { c, p, app, design, client, act, assign, ask, pump, runs } = fixture(t)
  await assign(app)
  await assign(design)
  const deferred = Promise.withResolvers()
  client.steer = deferred.promise
  const question = await ask()
  assert.equal(question.state, 'sent')
  await c.finish(p, design, { status: 'completed' })
  deferred.resolve()
  await pump()
  assert.equal(question.state, 'received')
  assert.equal(p.issues.length, 1)
  assert.equal(p.issues[0].message, question.id)
  assert.equal(p.issues[0].peerQuestion, true)
  await act('resolve', { id: p.issues[0].id, answer: 'displayName' })
  await pump()
  assert.equal(question.state, 'acted')
  assert.equal(app.run.task, p.tasks[0].id)
  assert.equal(runs().length, 2)
})

for (const answer of ['resolve', 'reject']) {
  test('late steering ' + answer + ' cannot revive a cancelled question', async (t) => {
    const { p, app, design, client, act, assign, ask, pump } = fixture(t)
    const task = await assign(app)
    await assign(design)
    const deferred = Promise.withResolvers()
    client.steer = deferred.promise
    const question = await ask()
    await act('cancel', { id: task.id })
    deferred[answer](new Error('Late steering failure'))
    await pump()
    assert.equal(question.dismissed, true)
    assert.equal(question.state, 'sent')
    assert.equal(task.status, 'cancelled')
    assert.equal(p.issues.length, 0)
    assert.ok(!design.chat.some((m) => m.id === question.id))
  })
}

async function unconfirmed(t) {
  const f = fixture(t)
  await f.assign(f.app)
  await f.assign(f.design)
  const deferred = Promise.withResolvers()
  f.client.steer = deferred.promise
  const question = await f.ask()
  await f.c.finish(f.p, f.design, { status: 'completed' })
  assert.equal(question.state, 'sent')
  assert.ok(question.attempt)
  assert.equal(f.p.issues.length, 0)
  return { ...f, deferred, question }
}

for (const answer of ['Resume', 'Dismiss']) {
  test('a restart after recipient completion preserves one delivery decision: ' + answer, async (t) => {
    const { store, question } = await unconfirmed(t)
    const first = fixture(t, store)
    first.client.emit('ready')
    await first.pump()
    assert.equal(first.starts.length, 0)
    assert.equal(first.p.issues.length, 1)
    const [issue] = first.p.issues
    assert.equal(issue.kind, 'delivery')
    assert.equal(issue.worker, first.design.id)
    assert.equal(issue.message, question.id)
    assert.equal(first.p.messages[0].failed, true)

    const next = fixture(t, store)
    next.client.emit('ready')
    await next.pump()
    const [message] = next.p.messages
    const [task] = next.p.tasks
    assert.equal(next.starts.length, 0)
    assert.equal(task.status, 'waiting')
    assert.deepEqual(next.p.issues, [issue])
    await next.act('resolve', { id: issue.id, answer })
    await next.pump()
    if (answer === 'Dismiss') {
      assert.equal(message.dismissed, true)
      assert.equal(task.status, 'interrupted')
      assert.equal(next.starts.length, 0)
    } else {
      assert.equal(message.state, 'received')
      assert.notEqual(message.attempt, question.attempt)
      assert.equal(next.design.run.delivery, question.id)
      assert.equal(next.starts.length, 1)
      next.design.run.output = 'displayName'
      await next.c.finish(next.p, next.design, { status: 'completed' })
      await next.pump()
      assert.equal(message.state, 'acted')
      assert.equal(next.app.run.task, task.id)
      assert.equal(next.starts.length, 2)
    }
  })
}

test('a late acknowledgement after disconnect cannot bypass delivery review', async (t) => {
  const { client, p, question, deferred, pump, starts } = await unconfirmed(t)
  client.online = false
  client.emit('offline', 'Disconnected')
  deferred.resolve()
  await flush()
  client.online = true
  client.emit('ready')
  await pump()
  assert.equal(question.state, 'sent')
  assert.equal(question.failed, true)
  assert.equal(p.issues.length, 1)
  assert.equal(p.issues[0].kind, 'delivery')
  assert.equal(starts.length, 2)
})

test('recovery ignores dismissed attempts and keeps unsent work in the normal queue', async (t) => {
  const f = await unconfirmed(t)
  await f.act('cancel', { id: f.p.tasks[0].id })
  assert.equal(f.question.dismissed, true)
  await f.act('pause', { paused: true })
  const queued = await f.act('message', { to: f.design.id, kind: 'message', text: 'Check the API' })
  const next = fixture(t, f.store)
  assert.equal(next.p.issues.length, 0)
  await next.act('pause', { paused: false })
  await next.pump()
  assert.equal(next.starts.length, 1)
  assert.equal(next.design.run.delivery, queued)
  assert.equal(next.p.messages.find((m) => m.id === f.question.id).dismissed, true)
})

test('a cancelled overlap prerequisite keeps the reply parked until the user decides', async (t) => {
  const { c, p, app, api, act, assign, ask, pump, runs } = fixture(t)
  const task = await assign(app, 'src')
  const question = await ask()
  const other = await assign(api, 'src/code.ts')
  await act('ack', { id: question.id, result: 'value' })
  await act('resolve', { id: p.issues[0].id, answer: 'Wait' })
  await act('cancel', { id: other.id })
  await c.finish(p, api, { status: 'interrupted' })
  assert.equal(p.issues[0].kind, 'dependency')
  assert.equal(p.messages[0].state, 'sent')
  assert.equal(runs().length, 1)
  await act('resolve', {
    id: p.issues[0].id,
    answer: 'Skip cancelled prerequisites',
    expectedAssignmentVersion: assignmentVersion(task),
    cancelledPrerequisites: [other.id],
  })
  await pump()
  assert.equal(app.run.task, task.id)
  assert.equal(app.run.delivery, p.messages[0].id)
  assert.equal(runs().length, 2)
})

async function verificationFixture(t, whileChecking) {
  const f = fixture(t)
  const { c, p, app, api, design, act, assign } = f
  const prerequisite = await assign(design)
  await c.finish(p, design, { status: 'completed' })
  await act('pause', { paused: true })
  const deps = [prerequisite.id]
  await act('task', { worker: app.id, title: 'Needs code', files: 'src', deps, codeDeps: deps })
  const other = await assign(api, 'src/api.ts')
  p.paused = false
  c.pump(p)
  assert.equal(app.run.checking, true)
  assert.equal(other.status, 'queued')
  assert.ok(!api.run)
  whileChecking?.(f)
  return { ...f, other }
}

test('checkout verification reserves scope until a failed code check releases it', async (t) => {
  const { p, app, other } = await verificationFixture(t)
  await flush()
  assert.ok(p.tasks.find((x) => x.worker === app.id).waitReason)
  assert.equal(other.status, 'working')
  assert.equal(p.issues.length, 0)
})

test('binding failure releases reserved files without automatically retrying the failed task', async (t) => {
  const { c, p, app, api, assign, other } = await verificationFixture(t, (f) => {
    f.c.fail(f.p, f.app, 'Could not bind thread')
  })
  await flush()
  assert.equal(other.status, 'working')
  assert.equal(p.issues.length, 1)
  assert.equal(app.run, null)
  await c.finish(p, api, { status: 'completed' })

  // A second attempt requires an explicit user action. Fail it before checkout
  // observation returns and verify that only the other worker can start.
  p.paused = true
  const next = await assign(api, 'src/api.ts')
  p.paused = false
  c.resolve(p, p.issues[0], { answer: 'Resume' })
  assert.equal(app.run.checking, true)
  assert.equal(next.status, 'queued')
  c.fail(p, app, 'Could not bind thread')
  await flush()
  assert.equal(next.status, 'working')
  assert.equal(app.run, null)
  assert.equal(p.issues.length, 2)
  assert.equal(p.issues.filter((i) => !i.closed).length, 1)
})

function leadFixture(t) {
  const f = fixture(t)
  const { app, api, c, p } = f
  app.lead = true
  const delegate = (files = 'src/api.ts', options = {}) => {
    const { task } = c.agent(p, app, 'relay_delegate', {
      to: api.name,
      goal: 'Implement API',
      files,
      ...options,
    })
    return p.tasks.find((x) => x.id === task)
  }
  const waitFor = (t) => c.snapshot().projects[0].tasks.find((x) => x.id === t.id).delegatedWait
  return { ...f, delegate, waitFor }
}

const blocker = (task) => ({ task: task.id, worker: task.worker })

test('a live lead retains its files across an approval and releases them before child review', async (t) => {
  const { c, p, app, api, assign, delegate, client, act, starts, pump, waitFor } = leadFixture(t)
  const lead = await assign(app, './src/')
  p.defaultReview = true
  const child = delegate()
  await pump()
  assert.equal(child.status, 'queued')
  assert.deepEqual(child.deps, [])
  assert.equal(child.attempts, undefined)
  assert.equal(p.usage.roots['task:' + lead.id].total, 1)
  client.answer = () => {}
  await c.onRequest({
    id: id(),
    method: 'item/commandExecution/requestApproval',
    params: { threadId: app.id, turnId: app.run.turn, command: 'lint' },
  })
  await pump()
  assert.equal(lead.status, 'blocked')
  assert.equal(child.status, 'queued')
  assert.deepEqual(waitFor(child), blocker(lead))
  await act('resolve', { id: p.issues[0].id, answer: 'Decline' })
  await pump()
  assert.equal(lead.status, 'working')
  assert.equal(starts.length, 1)

  await c.finish(p, app, { status: 'completed' })
  await flush()
  assert.deepEqual(lead.deps, [child.id])
  assert.equal(lead.status, 'waiting')
  assert.equal(api.run.task, child.id)
  assert.equal(waitFor(child), undefined)
  await c.finish(p, api, { status: 'completed' })
  assert.equal(child.status, 'blocked')
  assert.equal(lead.status, 'waiting')
  assert.equal(waitFor(lead), undefined)
  await act('resolve', { id: p.issues[0].id, answer: 'Accept result' })
  await pump()
  assert.deepEqual(
    starts.map((s) => s.threadId),
    [app.id, api.id, app.id],
  )
  assert.ok(!p.issues.some((i) => i.kind === 'overlap'))
})

test('demo delegates wait for the lead to finish, then release its automatic review', async (t) => {
  const { c, p, app, api, act, assign, starts, pump, waitFor } = leadFixture(t)
  p.demo = true
  const lead = await assign(app, 'src/api.ts')
  const child = await act('task', { worker: api.id, title: 'API', parent: lead.id, files: 'src' })
  c.ask(p, app, { kind: 'question', title: 'Which fields?' })
  await pump()
  assert.deepEqual(waitFor(p.tasks[1]), blocker(lead))
  assert.equal(p.tasks[1].status, 'queued')
  await act('resolve', { id: p.issues[0].id, answer: 'Use display name' })
  assert.equal(p.tasks[1].status, 'queued')
  assert.equal(p.usage.roots['task:' + lead.id].total, 1)
  await act('complete', { id: lead.id })
  assert.equal(p.tasks[1].status, 'working')
  assert.equal(lead.status, 'waiting')
  await act('complete', { id: child })
  assert.equal(lead.status, 'working')
  assert.equal(p.usage.roots['task:' + lead.id].total, 3)
  assert.ok(p.issues.every((i) => i.closed))
  assert.deepEqual(starts, [])
})

test('disjoint files and separate checkouts still run during the lead turn', async (t) => {
  const { p, app, design, assign, delegate, act, pump, starts } = leadFixture(t)
  const lead = await assign(app, 'src')
  const child = delegate('src-docs/api.md')
  design.cwd = '/isolated'
  await act('task', { worker: design.id, title: 'Design', parent: lead.id, files: 'src/api.ts' })
  await pump()
  assert.equal(child.status, 'working')
  assert.equal(starts.length, 3)
  assert.deepEqual(p.issues, [])
})

for (const end of ['cancel', 'interrupt', 'failed']) {
  test('overlapping child starts once after confirmed lead release: ' + end, async (t) => {
    const { p, c, app, api, assign, delegate, act, pump, starts, waitFor } = leadFixture(t)
    const lead = await assign(app, 'src')
    const child = delegate()
    if (end === 'cancel') await act('cancel', { id: lead.id })
    if (end === 'interrupt') await act('interrupt', { worker: app.id })
    await pump()
    assert.deepEqual(waitFor(child), blocker(lead))
    assert.equal(starts.length, 1)
    await c.finish(p, app, { status: end === 'failed' ? 'failed' : 'interrupted' })
    await flush() // A failed turn must wake the queue without another user action.
    assert.equal(api.run?.task, child.id)
    assert.equal(waitFor(child), undefined)
    assert.equal(starts.length, 2)
  })
}

test('peer reply to a waiting lead stays unclaimed until its overlapping child releases', async (t) => {
  const { p, c, app, api, design, assign, delegate, act, ask, pump, runs, waitFor } = leadFixture(t)
  // Opting into overlap with Design cannot waive future conflicts with API.
  await assign(design, 'src/design.ts')
  const lead = await assign(app, 'src')
  await act('resolve', { id: p.issues[0].id, answer: 'Proceed' })
  await flush()
  await c.finish(p, design, { status: 'completed' })
  assert.equal(lead.allowOverlap, true)
  const child = delegate()
  const question = await ask()
  await flush()
  assert.equal(lead.status, 'waiting')
  assert.equal(api.run.task, child.id)
  await act('ack', { id: question.id, result: 'displayName' })
  await pump()
  const reply = p.messages[0]
  assert.equal(reply.resume, lead.id)
  assert.equal(reply.state, 'sent')
  assert.equal(reply.attempt, undefined)
  assert.equal(lead.status, 'queued')
  assert.deepEqual(waitFor(lead), blocker(child))
  assert.ok(p.issues.every((i) => i.closed))
  // A later question keeps its place behind the earlier reply. The child
  // yields, the lead resumes once, and the question reaches the live turn.
  c.agent(p, api, 'relay_send', { kind: 'question', to: app.id, text: 'What format?' })
  const followUp = p.messages[0]
  assert.equal(followUp.state, 'sent')
  await c.finish(p, api, { status: 'completed' })
  await flush()
  assert.equal(app.run?.delivery, reply.id)
  assert.equal(runs().length, 2)
  assert.equal(reply.state, 'received')
  assert.equal(followUp.state, 'received')
  await act('ack', { id: followUp.id, result: 'JSON' })
  await pump()
  assert.deepEqual(waitFor(child), blocker(lead))
  await c.finish(p, app, { status: 'completed' })
  await flush()
  assert.equal(api.run.task, child.id)
  assert.equal(api.run.delivery, p.messages[0].id)
  assert.deepEqual(child.deps, [])
  assert.deepEqual(lead.deps, [child.id])
})

test('an explicit decision on an existing lead and child conflict still applies to that pair', async (t) => {
  const { p, c, app, assign, delegate, act, pump } = leadFixture(t)
  const lead = await assign(app, 'src')
  const child = delegate()
  await act('interrupt', { worker: app.id })
  await c.finish(p, app, { status: 'interrupted' })
  await flush()
  // Older workspaces could already have an overlap prompt on the lead's resume.
  lead.status = 'blocked'
  const issue = {
    id: id(),
    worker: app.id,
    task: lead.id,
    other: child.id,
    kind: 'overlap',
    title: 'Overlapping file ownership',
  }
  p.issues.unshift(issue)
  await act('resolve', { id: issue.id, answer: 'Proceed' })
  await pump()
  assert.equal(app.run.task, lead.id)
  assert.equal(child.status, 'working')
})

test('cancelling a queued child preserves the report without launching its turn', async (t) => {
  const { p, c, app, api, assign, delegate, act, starts } = leadFixture(t)
  const lead = await assign(app, 'src')
  const child = delegate()
  await act('cancel', { id: child.id, worker: api.id, queuedOnly: true })
  await c.finish(p, app, { status: 'completed' })
  await flush()
  assert.deepEqual(lead.deps, [child.id])
  assert.equal(child.status, 'cancelled')
  assert.deepEqual(
    starts.map((s) => s.threadId),
    [app.id, app.id],
  )
})

function editApiFile(c, app) {
  c.onEvent({
    method: 'item/started',
    params: {
      threadId: app.id,
      turnId: app.run.turn,
      item: { type: 'fileChange', id: id(), changes: [{ path: '/shared/src/api.ts', diff: '+x' }] },
    },
  })
}

test('file expansion during binding requeues the child without a stray warning turn', async (t) => {
  const { p, c, app, api, assign, delegate, starts } = leadFixture(t)
  const lead = await assign(app, 'docs')
  const binding = Promise.withResolvers()
  c.bind = () => binding.promise
  const child = delegate()
  assert.equal(api.run.task, child.id)
  editApiFile(c, app)
  binding.resolve()
  await flush()
  assert.equal(child.status, 'queued')
  assert.equal(child.attempts, undefined)
  assert.equal(starts.length, 1)
  assert.deepEqual(p.messages, [])
  assert.equal(p.usage.roots['task:' + lead.id].total, 1)
  await c.finish(p, app, { status: 'completed' })
  await flush()
  assert.equal(api.run.task, child.id)
  assert.equal(starts.length, 2)
})

test('file expansion after both starts still warns the live turns', async (t) => {
  const { c, p, app, api, assign, delegate, starts, pump } = leadFixture(t)
  const lead = await assign(app, 'docs')
  delegate()
  await flush()
  editApiFile(c, app)
  await pump()
  assert.equal(lead.warned, true)
  assert.equal(p.messages[0].to, api.id)
  assert.equal(p.messages[0].state, 'received')
  assert.equal(starts.length, 2)
})

test('releasing a parent does not waive its inherited cap or the child code gate', async (t) => {
  const { p, c, app, design, assign, delegate, act, starts, waitFor } = leadFixture(t)
  const prerequisite = await assign(design, 'schema.ts')
  await c.finish(p, design, { status: 'completed' })
  await act('usageLimits', { concurrent: 1, turns: 1, peer: 0 })
  const lead = await assign(app, 'docs')
  const child = delegate('src/api.ts', { after: prerequisite.id, requireCode: true })
  const renewal = { root: 'task:' + lead.id, total: 1 }
  assert.equal(c.snapshot().projects[0].usage.waits[0].kind, 'turns')
  editApiFile(c, app)
  assert.deepEqual(waitFor(child), blocker(lead))
  assert.deepEqual(c.snapshot().projects[0].usage.waits, [])
  assert.ok(!c.snapshot().projects[0].issues.some((i) => i.kind === 'budget'))
  await assert.rejects(act('usageRenew', renewal), /budget has changed/)
  await c.finish(p, app, { status: 'completed' })
  const [hold] = c.snapshot().projects[0].usage.waits
  assert.equal(hold.kind, 'turns')
  assert.equal(hold.task, child.id)
  assert.equal(waitFor(child), undefined)
  await act('usageRenew', renewal)
  await flush()
  assert.equal(child.status, 'waiting')
  assert.ok(child.waitReason)
  assert.equal(child.attempts, undefined)
  assert.equal(starts.length, 2)
  assert.equal(p.usage.roots['task:' + lead.id].total, 1)
})

test('a file hold never blocks a standalone question to the delegate or back to its lead', async (t) => {
  const { c, p, app, api, assign, delegate, waitFor, pump } = leadFixture(t)
  const lead = await assign(app, 'src')
  const child = delegate()
  async function askPeer(sender, assignment, recipient) {
    c.agent(p, sender, 'relay_send', { kind: 'question', to: recipient.id, text: 'Which type?' })
    await pump()
    const question = p.messages[0]
    assert.equal(recipient.run.delivery, question.id)
    assert.equal(recipient.run.task, undefined)
    assert.equal(waitFor(child), undefined)
    await c.finish(p, sender, { status: 'completed' })
    recipient.run.output = 'string'
    await c.finish(p, recipient, { status: 'completed' })
    await pump()
    assert.equal(sender.run.task, assignment.id)
    assert.equal(sender.run.delivery, p.messages[0].id)
    assert.equal(question.state, 'acted')
  }
  await askPeer(app, lead, api)
  assert.deepEqual(waitFor(child), blocker(lead))
  await c.finish(p, app, { status: 'completed' })
  await flush()
  assert.deepEqual(lead.deps, [child.id])
  await askPeer(api, child, app)
  await c.finish(p, api, { status: 'completed' })
  await flush()
  assert.equal(app.run.task, lead.id)
  assert.deepEqual(child.deps, [])
  assert.deepEqual(p.issues, [])
})

test('only the runnable queue head reports a wait, and projection never writes it to the task or store', async (t) => {
  const { c, p, app, api, design, assign, delegate, act, waitFor, store, client } = leadFixture(t)
  const lead = await assign(app, 'src')
  const first = delegate()
  const second = delegate('src/docs', { goal: 'Docs' })
  assert.deepEqual(waitFor(first), blocker(lead))
  assert.equal(waitFor(second), undefined)
  await act('prioritize', { id: second.id, worker: api.id })
  assert.equal(waitFor(first), undefined)
  assert.deepEqual(waitFor(second), blocker(lead))
  await act('pause', { paused: true })
  assert.equal(waitFor(second), undefined)
  await act('pause', { paused: false })
  client.signedIn = false
  assert.equal(waitFor(second), undefined)
  client.signedIn = true
  assert.deepEqual(waitFor(second), blocker(lead))
  design.cwd = '/isolated'
  await act('reassign', { id: second.id, worker: design.id })
  await flush()
  assert.equal(design.run.task, second.id)
  assert.equal(waitFor(second), undefined)
  assert.deepEqual(waitFor(first), blocker(lead))
  assert.ok(p.tasks.every((x) => !('delegatedWait' in x)))
  assert.ok(store.load()[0].tasks.every((x) => !('delegatedWait' in x)))
  assert.equal(c.snapshot().projects[0].issues.length, 0)
})

test('restart releases an interrupted lead, and explicit resume waits for a running delegate', async (t) => {
  const { app, assign, delegate, store } = leadFixture(t)
  const lead = await assign(app, 'src')
  const child = delegate()
  const next = fixture(t, store)
  await next.pump()
  assert.equal(next.api.run.task, child.id)
  assert.equal(next.p.tasks[0].status, 'interrupted')
  assert.deepEqual(
    next.p.issues.map((i) => i.kind),
    ['interrupted'],
  )
  await next.act('resume', { id: lead.id })
  await next.pump()
  assert.deepEqual(next.c.snapshot().projects[0].tasks[0].delegatedWait, blocker(child))
  assert.equal(next.starts.length, 1)
  await next.c.finish(next.p, next.api, { status: 'completed' })
  await flush()
  assert.equal(next.app.run.task, lead.id)
  assert.equal(next.starts.length, 2)
})

function specialistTool(f, sender, args, tool = 'relay_send') {
  let result
  f.client.answer = (_, response) => (result = response)
  f.client.emit('request', {
    id: id(),
    method: 'item/tool/call',
    params: { threadId: sender.codex, turnId: sender.run.turn, tool, arguments: args, callId: id() },
  })
  assert.equal(result?.success, true, result?.contentItems?.[0]?.text)
  return JSON.parse(result.contentItems[0].text)
}

function specialistItem(f, item, started = false) {
  f.client.emit('event', {
    method: started ? 'item/started' : 'item/completed',
    params: { threadId: f.api.codex, turnId: f.api.run.turn, item },
  })
}

async function specialistQuestion(f, owner, text) {
  const { message } = specialistTool(f, owner, { kind: 'question', to: f.api.id, text })
  await flush()
  return f.p.messages.find((m) => m.id === message)
}

const color = () => ({ type: 'agentMessage', id: id(), phase: 'final_answer', text: 'The icon is red.' })
const openQuestions = (p) => p.issues.filter((i) => i.peerQuestion && !i.closed)

for (const mode of ['two senders', 'same sender', 'pending steer', 'explicit reply']) {
  test(
    'a specialist receiving two questions cannot answer the wrong assignment with final prose: ' + mode,
    async (t) => {
      const f = leadFixture(t)
      const { p, app, api, design, assign, c, delegate, waitFor, act } = f
      const same = mode === 'same sender'
      if (!same) await assign(design, 'docs')
      const lead = await assign(app, 'src')
      const child = delegate()
      assert.deepEqual(waitFor(child), blocker(lead))
      const first = await specialistQuestion(f, app, 'What type should profileId use?')
      assert.equal(api.run.delivery, first.id)
      const pending = mode === 'pending steer' && Promise.withResolvers()
      if (pending) f.client.steer = pending.promise
      const second = await specialistQuestion(f, same ? app : design, 'Is the icon red or blue?')
      assert.equal(first.state, 'received')
      assert.equal(second.state, pending ? 'sent' : 'received')
      assert.equal(second.attempt, first.attempt)
      await c.finish(p, app, { status: 'completed' })
      if (!same) await c.finish(p, design, { status: 'completed' })
      const explicit = mode === 'explicit reply'
      if (explicit)
        specialistTool(f, api, { kind: 'message', to: design.id, text: 'Red', replyTo: second.id })
      const output = color()
      specialistItem(f, output)
      await c.finish(p, api, { status: 'completed' })
      if (pending) pending.resolve()
      await flush()
      assert.equal(first.state, 'received')
      assert.equal(first.result, undefined)
      assert.equal(second.state, explicit ? 'acted' : 'received')
      assert.equal(second.result, explicit ? 'Red' : undefined)
      assert.equal(openQuestions(p).length, explicit ? 1 : 2)
      assert.equal(p.messages.filter((m) => m.replyTo).length, explicit ? 1 : 0)
      assert.ok(api.chat.some((row) => row.id === output.id && row.text === output.text))
      assert.equal(api.run.task, child.id)
      for (const issue of openQuestions(p)) {
        await act('resolve', { id: issue.id, answer: issue.message === first.id ? 'string' : 'Red' })
      }
      await flush()
      assert.equal(first.result, 'string')
      assert.equal(second.result, 'Red')
      assert.deepEqual(waitFor(lead), blocker(child))
      await c.finish(p, api, { status: 'completed' })
      await flush()
      assert.equal(app.run.task, lead.id)
      assert.equal(lead.attempts.length, 2)
      assert.equal(child.attempts.length, 1)
      assert.equal(openQuestions(p).length, 0)
      assert.equal(p.messages.filter((m) => m.replyTo).length, 2)
    },
  )
}

for (const mode of ['chat', 'handoff', 'external input', 'commentary', 'stop']) {
  test('standalone question requires an explicit reply after ' + mode, async (t) => {
    const f = leadFixture(t)
    const { p, c, app, api, assign, act, delegate } = f
    await assign(app, 'src')
    const child = delegate()
    const question = await specialistQuestion(f, app, 'What type should profileId use?')
    if (mode === 'chat') await act('chat', { worker: api.id, text: 'Check colors instead.' })
    if (mode === 'handoff') specialistTool(f, app, { kind: 'handoff', to: api.id, text: 'Review icons.' })
    if (mode === 'external input')
      specialistItem(f, { type: 'userMessage', id: id(), content: [{ type: 'text', text: 'Check colors.' }] })
    if (mode === 'stop') await act('interrupt', { worker: api.id, expectedTurnId: api.run.turn })
    await flush()
    specialistItem(f, { ...color(), phase: mode === 'commentary' ? 'commentary' : 'final_answer' })
    await c.finish(p, api, { status: 'completed' })
    await flush()
    assert.equal(question.state, 'received')
    assert.deepEqual(
      openQuestions(p).map((i) => i.message),
      [question.id],
    )
    assert.equal(child.status, 'queued')
    assert.equal(
      p.messages.some((m) => m.replyTo),
      false,
    )
  })
}

for (const reverse of [false, true]) {
  test(
    'one question still resumes exactly once through shared-file holds and budget renewal, reverse=' +
      reverse,
    async (t) => {
      const f = leadFixture(t)
      const { p, c, app, api, assign, delegate, act, starts } = f
      if (reverse) p.workers.reverse()
      await act('usageLimits', { concurrent: 1, turns: 2, peer: 0 })
      const lead = await assign(app, 'src')
      const child = delegate()
      const question = await specialistQuestion(f, app, 'What type should profileId use?')
      await c.finish(p, app, { status: 'completed' })
      await flush()
      assert.equal(api.run.delivery, question.id)
      const initial = {
        type: 'userMessage',
        id: id(),
        content: starts.at(-1).input,
        clientId: reverse ? null : api.run.key,
      }
      specialistItem(f, initial, true)
      specialistItem(f, initial)
      specialistItem(f, { type: 'agentMessage', id: id(), phase: 'commentary', text: 'Checking' })
      specialistItem(f, {
        type: 'agentMessage',
        id: id(),
        phase: reverse ? null : 'final_answer',
        text: 'string',
      })
      await c.finish(p, api, { status: 'completed' })
      await flush()
      assert.equal(question.result, 'string')
      assert.equal(question.state, 'acted')
      assert.equal(p.messages.length, 2)
      assert.equal(openQuestions(p).length, 0)
      assert.equal(starts.length, 2)
      const root = 'task:' + lead.id
      await act('usageRenew', { root, total: 2 })
      await flush()
      const first = reverse ? api : app
      const second = reverse ? app : api
      assert.equal(first.run.task, reverse ? child.id : lead.id)
      assert.ok(!second.run)
      await c.finish(p, first, { status: 'completed' })
      await flush()
      assert.equal(second.run.task, reverse ? lead.id : child.id)
      assert.equal(p.messages[0].state, 'received')
      assert.equal(lead.attempts.length, 2)
      assert.equal(child.attempts.length, 1)
    },
  )
}

test('a direct question accepts simple final prose and preserves explicit acknowledgements after steering', async (t) => {
  const f = leadFixture(t)
  const { p, c, api, act } = f
  for (const explicit of [false, true]) {
    await act('message', { kind: 'question', to: api.id, text: 'Which type?' })
    await flush()
    const [question] = p.messages
    if (explicit) {
      await act('chat', { worker: api.id, text: 'Also review the icon color.' })
      specialistTool(f, api, { id: question.id, result: 'string' }, 'relay_ack')
    }
    specialistItem(f, { ...color(), text: explicit ? 'The icon is red.' : 'string' })
    await c.finish(p, api, { status: 'completed' })
    await flush()
    assert.equal(question.state, 'acted')
    assert.equal(question.result, 'string')
    assert.equal(p.issues.length, 0)
  }
})

for (const answer of ['Proceed', 'Wait']) {
  test('overlap response does not change file ownership when SQLite rejects ' + answer, async (t) => {
    const { app, api, p, act, assign, pump, runs, store } = fixture(t)
    const first = await assign(api, 'src')
    const task = await assign(app, 'src/index.ts')
    const issue = p.issues.find((i) => i.kind === 'overlap')
    const action = { id: issue.id, answer, key: id() }
    store.db.exec(
      "CREATE TEMP TRIGGER reject BEFORE INSERT ON history BEGIN SELECT RAISE(ABORT,'rejected'); END",
    )
    await assert.rejects(act('resolve', action), /rejected/)
    store.db.exec('DROP TRIGGER reject')
    await pump()
    assert.equal(issue.closed, undefined)
    assert.ok(!task.allowOverlap)
    assert.equal(task.status, 'blocked')
    assert.deepEqual(task.deps, [])
    assert.equal(runs().length, 0)
    await act('resolve', action)
    await act('resolve', action)
    await pump()
    assert.equal(issue.closed, answer)
    assert.deepEqual(task.deps, answer === 'Wait' ? [first.id] : [])
    assert.equal(runs().length, answer === 'Proceed' ? 1 : 0)
  })
}

async function reviewedConflict(t) {
  const f = fixture(t)
  const { c, p, app, api, design, act, assign, pump } = f
  async function report(output) {
    const source = await assign(design)
    design.run.output = output
    await c.finish(p, design, { status: 'completed' })
    return source.id
  }
  const first = await report('PRIVATE_R1')
  const dormant = await report('PRIVATE_DORMANT')
  const deps = [first, dormant]
  const key = await act('task', { worker: app.id, title: 'Review', deps, files: 'src' })
  await pump()
  await c.finish(p, app, { status: 'failed' })
  const task = p.tasks.find((row) => row.id === key)
  const other = await assign(design, 'src/api', true)
  await act('pause', { paused: true })
  await act('reassign', {
    id: key,
    worker: api.id,
    expectedWorker: app.id,
    expectedStatus: 'failed',
    expectedTurnId: null,
    expectedAssignmentVersion: assignmentVersion(task),
    expectedOwner: c.snapshot().projects[0].workers.find((w) => w.id === api.id).missionVersion,
    moveNote: {
      attempt: task.attempts.at(-1).id,
      remaining: 'Check links',
      skipDeferred: true,
      omitResults: deps,
    },
  })
  await act('editTask', { id: key, worker: api.id, title: task.title, files: task.files, deps: [first] })
  await act('pause', { paused: false })
  await pump()
  const [issue] = p.issues
  assert.equal(issue.kind, 'overlap')
  assert.equal(issue.other, other.id)
  const request = {
    key: id(),
    id: issue.id,
    answer: 'Wait without excerpt',
    expectedOther: other.id,
    expectedAssignmentVersion: assignmentVersion(task),
  }
  return { ...f, task, issue, other, request, first, dormant }
}

test('reviewed overlap waits for acceptance without sending either excluded report on the first attempt', async (t) => {
  const { c, p, api, design, starts, act, pump, task, issue, other, request, first, dormant } =
    await reviewedConflict(t)
  const prior = structuredClone(task.moveNote)
  assert.equal(canOmitOverlap(p, issue, task), true)
  await act('resolve', request)
  await act('resolve', request)
  await assert.rejects(act('resolve', { ...request, answer: 'Wait' }), /different action/)
  assert.equal(issue.closed, request.answer)
  assert.deepEqual(task.deps, [first, other.id])
  assert.deepEqual(task.moveNote, { ...prior, omitResults: [first, dormant, other.id] })
  assert.equal(task.status, 'waiting')
  design.run.output = 'PRIVATE_R2'
  await c.finish(p, design, { status: 'completed' })
  await pump()
  const turns = () => starts.filter((s) => s.threadId === api.id)
  assert.equal(turns().length, 0)
  assert.equal(other.status, 'blocked')
  assert.equal(task.status, 'waiting')
  await act('resolve', { id: p.issues[0].id, answer: 'Accept result' })
  await pump()
  assert.equal(turns().length, 1)
  const [turn] = turns()
  assert.equal(groupText(turn.additionalContext, 'relayResults'), '')
  assert.doesNotMatch(JSON.stringify(turn), /PRIVATE_/)
  const body = groupText(turn.additionalContext)
  const sources = JSON.parse(body.match(/Prerequisite sources: (.+)/)[1])
  assert.deepEqual(
    sources.map(({ id, task }) => [id, task]),
    [
      ['R1', first],
      ['R2', other.id],
    ],
  )
  assert.match(turn.input[0].text, /Check links[\s\S]*2 prerequisite results omitted/)
  assert.equal(task.moveNote, undefined)
  assert.deepEqual(task.attempts.at(-1).moveNote, { ...prior, omitResults: [first, other.id] })
  await c.finish(p, api, { status: 'failed' })
  await act('resume', { id: task.id })
  await pump()
  assert.equal(turns().length, 2)
  assert.deepEqual(
    JSON.parse(groupText(turns()[1].additionalContext, 'relayResults')).map(({ id, text }) => [id, text]),
    [
      ['R1', 'PRIVATE_R1'],
      ['R2', 'PRIVATE_R2'],
    ],
  )
})

test('overlap exclusion requires the exact current move and conflict', async (t) => {
  const { p, act, task, issue, other, request, first, store } = await reviewedConflict(t)
  const before = structuredClone(task.moveNote)
  for (const fields of [
    { expectedOther: undefined },
    { expectedOther: first },
    { expectedAssignmentVersion: undefined },
    { expectedAssignmentVersion: 'old' },
  ])
    await assert.rejects(act('resolve', { ...request, ...fields }), /changed/)
  t.mock.method(
    store,
    'save',
    () => {
      throw new Error('Receipt write failed')
    },
    { times: 1 },
  )
  await assert.rejects(act('resolve', request), /Receipt write failed/)
  assert.ok(!issue.closed)
  assert.deepEqual(task.deps, [first])
  assert.deepEqual(task.moveNote, before)
  for (const change of [
    { moveNote: undefined },
    { attempts: [...task.attempts, ...task.attempts] },
    { status: 'working' },
    { status: 'completed' },
    { planOnly: true },
    { moveNote: { ...before, worker: 'App' } },
    { attempts: [] },
    { deps: [first, other.id] },
    { moveNote: { ...before, omitResults: [other.id] } },
  ]) {
    const copy = { ...task, ...change }
    assert.equal(
      canOmitOverlap({ ...p, tasks: p.tasks.map((row) => (row === task ? copy : row)) }, issue, copy),
      false,
    )
  }
  await act('resolve', request)
  assert.equal(task.status, 'waiting')
})

test('an excluded overlap is still a mandatory prerequisite when cancelled', async (t) => {
  const { c, p, act, task, other, request, design } = await reviewedConflict(t)
  await act('resolve', request)
  await act('cancel', { id: other.id })
  await c.finish(p, design, { status: 'interrupted' })
  assert.equal(p.issues[0].kind, 'dependency')
  assert.equal(p.issues[0].task, task.id)
  assert.ok(task.deps.includes(other.id))
  assert.equal(task.status, 'waiting')
})

test('a normal file conflict cannot create a handoff note through resolve', async (t) => {
  const { p, app, api, assign, act } = fixture(t)
  const other = await assign(app, 'src')
  const task = await assign(api, 'src/api')
  const [issue] = p.issues
  assert.equal(issue.kind, 'overlap')
  await assert.rejects(
    act('resolve', {
      id: issue.id,
      answer: 'Wait without excerpt',
      expectedAssignmentVersion: assignmentVersion(task),
      expectedOther: other.id,
    }),
    /file conflict or handoff changed/,
  )
  assert.ok(!issue.closed)
  assert.equal(task.moveNote, undefined)
  assert.deepEqual(task.deps, [])
  await act('resolve', { id: issue.id, answer: 'Wait' })
  assert.deepEqual(task.deps, [other.id])
})
