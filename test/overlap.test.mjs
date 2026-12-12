import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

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
  await act('resolve', { id: p.issues[0].id, answer: 'Skip cancelled prerequisites' })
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
