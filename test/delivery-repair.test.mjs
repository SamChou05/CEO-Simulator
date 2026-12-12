import { questionSource } from '../server/message-source.mjs'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Delivery', '/fixture', 'main')
  project.workers = ['A', 'B', 'C'].map((name) => ({ name, id: name, codex: name, chat: [] }))
  db.save(project)
  const starts = []
  let c, p
  const restart = async () => {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      if (method !== 'turn/start') return {}
      starts.push(params.threadId)
      return { turn: { id: id() } }
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {}
    p = c.projects[0]
    client.emit('ready')
    await flush()
  }
  const act = async (type, args) => {
    const result = await c.action({ type, project: p.id, key: id(), ...args })
    await flush()
    return result
  }
  const worker = (name) => p.workers.find((w) => w.id === name)
  const message = (key) => p.messages.find((m) => m.id === key)
  const assign = (review = false) => act('task', { worker: 'A', title: 'Build endpoint', review })
  const ask = () =>
    act('message', {
      from: 'A',
      to: 'B',
      kind: 'question',
      text: 'Which API?',
      expectedSource: questionSource(p, 'A'),
    })
  const resolve = (issue, answer) => act('resolve', { id: issue.id, answer })
  const finish = async (name, status = 'completed', output = '') => {
    const w = worker(name)
    w.run.output = output
    await c.finish(p, w, { id: w.run.turn, status })
    await flush()
  }
  const issues = () => c.snapshot().projects[0].issues.filter((i) => !i.closed)
  return {
    db,
    act,
    worker,
    message,
    assign,
    ask,
    resolve,
    finish,
    issues,
    restart,
    starts,
    get p() {
      return p
    },
    get c() {
      return c
    },
  }
}

for (const acceptFirst of [true, false]) {
  test(
    'a manual question during result review routes its own reply ' +
      (acceptFirst ? 'after' : 'before') +
      ' acceptance',
    async (t) => {
      const f = fixture(t)
      await f.restart()
      await f.assign(true)
      await f.finish('A')
      const [review] = f.issues()
      const q = await f.ask()
      assert.equal(f.message(q).task, undefined)
      if (acceptFirst) await f.resolve(review, 'Accept result')
      await f.finish('B', 'completed', 'Use v2')
      const [reply] = f.p.messages
      assert.equal(reply.replyTo, q)
      assert.equal(reply.resume, undefined)
      if (!acceptFirst) {
        assert.equal(reply.state, 'sent')
        await f.resolve(review, 'Accept result')
      }
      assert.equal(f.worker('A').run.delivery, reply.id)
      assert.equal(f.worker('A').run.task, undefined)
      assert.equal(reply.state, 'received')
      await f.finish('A')
      await f.restart()
      assert.deepEqual(f.starts, ['A', 'B', 'A'])
      assert.equal(f.p.tasks[0].status, 'completed')
      assert.equal(f.p.tasks[0].attempts.length, 1)
      await f.act('archive', { id: 'A' })
    },
  )
}

for (const dismissed of [true, false]) {
  test(
    'dismissing a prior recipient failure preserves the new owner’s check ' +
      (dismissed ? 'after retirement' : 'with a legacy question'),
    async (t) => {
      const f = fixture(t)
      await f.restart()
      const task = await f.assign()
      const { message: q } = f.c.agent(f.p, f.worker('A'), 'relay_send', {
        to: 'B',
        kind: 'question',
        text: 'Which API?',
      })
      await flush()
      await f.finish('A')
      await f.finish('B', 'failed')
      const [failure] = f.issues()
      assert.equal(failure.message, q)
      await f.act('editTask', { id: task, title: 'New scope', worker: 'C', requireCheck: true })
      assert.ok(f.message(q).dismissed)
      if (!dismissed) delete f.message(q).dismissed
      f.db.save(f.p)
      await f.restart()
      await f.resolve(failure, 'Dismiss')
      assert.equal(f.p.tasks[0].worker, 'C')
      assert.equal(f.p.tasks[0].status, 'waiting')
      assert.equal(f.issues()[0].kind, 'check')
      assert.deepEqual(f.starts, ['A', 'B'])
    },
  )
}

test('a manual question during final checkout stays bound until the owning turn finishes', async (t) => {
  const f = fixture(t)
  await f.restart()
  const task = await f.assign()
  const after = Promise.withResolvers()
  const observe = f.c.observeCheckout
  f.c.observeCheckout = () => after.promise
  const ending = f.finish('A')
  f.c.observeCheckout = observe
  const q = await f.ask()
  assert.equal(f.message(q).task, task)
  await f.finish('B', 'completed', 'Use v2')
  assert.equal(f.p.messages[0].resume, task)
  assert.deepEqual(f.starts, ['A', 'B'])
  after.resolve({ branch: 'main', dirty: false })
  await ending
  assert.equal(f.worker('A').run.task, task)
  assert.equal(f.worker('A').run.delivery, f.p.messages[0].id)
  assert.deepEqual(f.starts, ['A', 'B', 'A'])
})

for (const state of ['completed', 'cancelled', 'missing', 'reassigned']) {
  test('restart retires a stranded reply once when the original task is ' + state, async (t) => {
    const f = fixture(t)
    await f.restart()
    const task = await f.assign(true)
    await f.finish('A')
    const q = await f.ask()
    f.message(q).task = task
    await f.finish('B', 'completed', 'Use v2')
    const [reply] = f.p.messages
    reply.resume = task
    assert.equal(reply.state, 'sent')
    f.p.issues[0].closed = 'Accept result'
    const original = f.p.tasks[0]
    if (state === 'missing') f.p.tasks = []
    else if (state === 'reassigned') Object.assign(original, { worker: 'C', status: 'interrupted' })
    else original.status = state
    f.db.save(f.p)
    await f.restart()
    await f.restart()
    const saved = f.message(reply.id)
    assert.equal(saved.state, 'sent')
    assert.ok(saved.dismissed)
    assert.ok(saved.dismissReason)
    assert.equal(saved.text, 'Use v2')
    assert.equal(f.message(q).result, 'Use v2')
    assert.deepEqual(f.issues(), [])
    assert.deepEqual(f.starts, ['A', 'B'])
    assert.equal(
      f.db.history(f.p).filter((e) => e.ref === saved.id && e.detail === saved.dismissReason).length,
      1,
    )
    await f.act('archive', { id: 'A' })
  })
}

for (const acceptFirst of [false, true]) {
  test(
    'a legacy question answered ' +
      (acceptFirst ? 'after' : 'before') +
      ' review acceptance stays visible without a new turn',
    async (t) => {
      const f = fixture(t)
      await f.restart()
      const task = await f.assign(true)
      await f.finish('A')
      const [review] = f.issues()
      const q = await f.ask()
      f.message(q).task = task
      if (acceptFirst) await f.resolve(review, 'Accept result')
      await f.finish('B', 'completed', 'Use v2')
      if (!acceptFirst) await f.resolve(review, 'Accept result')
      const [reply] = f.p.messages
      assert.equal(reply.state, 'sent')
      assert.equal(reply.replyTo, q)
      assert.equal(reply.resume, task)
      assert.equal(reply.text, 'Use v2')
      assert.ok(reply.dismissed)
      assert.match(reply.dismissReason, /completed/)
      assert.equal(f.message(q).result, 'Use v2')
      assert.deepEqual(f.starts, ['A', 'B'])
      await f.act('archive', { id: 'A' })
    },
  )
}

test('restart retires an invalid legacy delivery prompt without deleting an unrelated review', async (t) => {
  const f = fixture(t)
  await f.restart()
  await f.assign(true)
  await f.finish('A')
  const [review] = f.issues()
  f.p.messages.push({
    id: 'old',
    replyTo: 'prior',
    from: 'A',
    to: 'B',
    resume: 'missing',
    state: 'sent',
    attempt: 'old-attempt',
    failed: true,
    kind: 'message',
    text: 'Keep answer',
  })
  f.p.issues.push({ id: 'stale', worker: 'B', kind: 'delivery', message: 'old', title: 'Confirm delivery' })
  f.db.save(f.p)
  await f.restart()
  assert.deepEqual(
    f.issues().map((i) => i.id),
    [review.id],
  )
  assert.equal(f.message('old').dismissed, true)
  assert.equal(f.message('old').failed, false)
  assert.equal(f.message('old').attempt, 'old-attempt')
  assert.match(f.message('old').dismissReason, /Delivery was not confirmed/)
  await assert.rejects(f.resolve({ id: 'stale' }, 'Resume'), /already resolved/)
  await f.act('archive', { id: 'B' })
  assert.deepEqual(f.starts, ['A'])
})

test('dismissing a live unanswered failure still interrupts the waiting original sender', async (t) => {
  const f = fixture(t)
  await f.restart()
  await f.assign()
  const q = await f.ask()
  await f.finish('A')
  await f.finish('B', 'failed')
  await f.resolve(f.issues()[0], 'Dismiss')
  assert.equal(f.message(q).dismissed, true)
  assert.equal(f.p.tasks[0].status, 'interrupted')
  await f.restart()
  assert.deepEqual(f.starts, ['A', 'B'])
})
