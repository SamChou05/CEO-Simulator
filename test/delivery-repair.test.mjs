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

async function failHistoryWrite(f, type, request, when = '1') {
  f.db.db.exec(`CREATE TEMP TRIGGER fail BEFORE INSERT ON history WHEN ${when}
    BEGIN SELECT RAISE(ABORT,'write unavailable'); END`)
  try {
    return await f.act(type, request)
  } finally {
    f.db.db.exec('DROP TRIGGER fail')
  }
}

test('a rejected delivery dismissal leaves the question and its waiting sender intact for retry', async (t) => {
  const f = fixture(t)
  await f.restart()
  await f.assign()
  const question = await f.ask()
  await f.finish('A')
  await f.finish('B', 'failed')
  const [issue] = f.issues()
  assert.equal(issue.message, question)
  assert.equal(f.p.tasks[0].status, 'waiting')
  const request = { id: issue.id, answer: 'Dismiss', key: id() }
  const history = f.db.history(f.p)
  // Reject the decision after any earlier sender-interruption event in this action.
  await assert.rejects(
    failHistoryWrite(f, 'resolve', request, "json_extract(new.event, '$.kind') = 'decision'"),
    /write unavailable/,
  )
  for (const p of [f.db.load()[0], f.p]) {
    assert.equal(p.tasks[0].status, 'waiting')
    assert.equal(p.tasks[0].attempts[0].dismissedQuestion, undefined)
    assert.ok(!p.messages[0].dismissed)
    assert.ok(!p.issues[0].closed)
    assert.ok(!p.calls['action:' + request.key])
  }
  assert.deepEqual(f.db.history(f.p), history)
  await f.act('resolve', request)
  await f.restart()
  await f.act('resolve', request)
  assert.equal(f.message(question).dismissed, true)
  assert.equal(f.p.tasks[0].status, 'interrupted')
  assert.equal(f.db.history(f.p).filter((e) => e.kind === 'decision' && e.ref === issue.id).length, 1)
  assert.deepEqual(f.starts, ['A', 'B'])
})

test('a rejected Inbox reply cannot answer a peer question or restart its sender', async (t) => {
  const f = fixture(t)
  await f.restart()
  await f.assign()
  const question = await f.ask()
  await f.finish('A')
  await f.finish('B')
  const issue = f.p.issues.find((i) => i.peerQuestion && i.message === question)
  assert.equal(f.p.tasks[0].status, 'waiting')
  const request = { id: issue.id, key: id(), answer: 'Use the v2 endpoint' }
  const before = f.db.load()
  await assert.rejects(failHistoryWrite(f, 'resolve', request), /write unavailable/)
  assert.deepEqual(f.db.load(), before)
  // No external request accepted this answer. A later pump must keep waiting.
  f.c.client.emit('ready')
  await flush()
  assert.deepEqual(f.starts, ['A', 'B'])
  assert.equal(f.message(question).state, 'received')
  assert.ok(!f.p.issues.find((i) => i.id === issue.id).closed)
  await f.act('resolve', request)
  await f.act('resolve', request)
  assert.deepEqual(f.starts, ['A', 'B', 'A'])
  assert.equal(f.p.messages.filter((m) => m.replyTo === question).length, 1)
  assert.equal(f.p.notes.filter((n) => n.issue === issue.id).length, 1)
})

test('a failed grouped decision cannot commit an answer reported as remaining', async (t) => {
  const f = fixture(t)
  await f.restart()
  const title = 'Use the new API?'
  for (const worker of ['A', 'B']) {
    await f.act('task', { worker, title: 'Check API' })
    f.c.agent(f.p, f.worker(worker), 'relay_decide', { question: title, reason: 'Choose an API' })
    await f.finish(worker)
  }
  const ids = f.issues().map((issue) => issue.id)
  assert.equal(ids.length, 2)
  const group = { key: id(), ids, title, answer: 'Use v2' }
  const result = await failHistoryWrite(f, 'resolveGroup', group)
  assert.deepEqual(result.resolved, [])
  assert.deepEqual(result.remaining, ids)
  await f.restart()
  assert.deepEqual(f.starts, ['A', 'B'])
  assert.equal(f.p.notes.length, 0)
  assert.deepEqual(
    f.issues().map((issue) => issue.id),
    ids,
  )
  await f.act('resolveGroup', { ...group, key: id() })
  assert.equal(f.p.notes.length, 1)
  assert.deepEqual(f.starts.slice(2).sort(), ['A', 'B'])
})

test('a rejected cancellation of a waiting task cannot retire another worker’s delivery blocker', async (t) => {
  const f = fixture(t)
  await f.restart()
  const task = await f.assign()
  await f.act('task', { worker: 'B', title: 'Current work' })
  const rpc = f.c.client.rpc
  f.c.client.rpc = async (method, args) => {
    if (method === 'turn/steer') throw new Error('Recipient unavailable')
    return rpc(method, args)
  }
  const question = await f.ask()
  await f.finish('A')
  await f.finish('B')
  const [issue] = f.issues()
  assert.equal(issue.kind, 'delivery')
  assert.equal(issue.worker, 'B')
  assert.equal(issue.message, question)
  assert.equal(f.p.tasks[0].status, 'waiting')
  assert.ok(!f.worker('A').run && !f.worker('B').run)
  await f.act('task', { worker: 'B', title: 'Unrelated work' })
  assert.deepEqual(f.starts, ['A', 'B'])
  const request = { key: id(), id: task }
  const before = f.db.load()
  await assert.rejects(failHistoryWrite(f, 'cancel', request), /write unavailable/)
  assert.deepEqual(f.db.load(), before)
  f.c.client.emit('ready')
  await flush()
  assert.deepEqual(f.starts, ['A', 'B'])
  assert.ok(!f.message(question).dismissed)
  assert.equal(f.issues()[0].id, issue.id)
  await f.act('cancel', request)
  await f.act('cancel', request)
  assert.deepEqual(f.starts, ['A', 'B', 'B'])
})

function refuseHistory(db) {
  db.db.exec(
    "CREATE TEMP TRIGGER reject_manual BEFORE INSERT ON history BEGIN SELECT RAISE(ABORT,'history unavailable'); END",
  )
  return () => db.db.exec('DROP TRIGGER reject_manual')
}

for (const kind of ['message', 'handoff', 'question']) {
  test('a rejected manual ' + kind + ' cannot reach a recipient on a later pump', async (t) => {
    const f = fixture(t)
    await f.restart()
    const key = id()
    const action = {
      key,
      kind,
      from: 'A',
      to: 'B',
      text: 'Review this change',
      files: 'src/api.ts',
      remaining: 'Verify the contract',
      ...(kind === 'question' && { expectedSource: questionSource(f.p, 'A') }),
    }
    const restore = refuseHistory(f.db)
    await assert.rejects(f.act('message', action), /history unavailable/)
    restore()
    f.c.pump(f.p)
    await flush()
    assert.deepEqual(f.starts, [])
    assert.equal(f.message(key), undefined)
    assert.equal(f.p.calls['action:' + key], undefined)
    assert.equal(await f.act('message', action), key)
    assert.equal(await f.act('message', action), key)
    await assert.rejects(f.act('message', { ...action, to: 'C' }), /request key/)
    assert.deepEqual(f.starts, ['B'])
    await f.restart()
    assert.equal(await f.act('message', action), key)
    await assert.rejects(f.act('message', { ...action, text: 'Changed' }), /request key/)
    assert.deepEqual(f.starts, ['B'])
    assert.equal(f.p.messages.length, 1)
  })
}

for (const question of [false, true]) {
  test(
    'manual ' + (question ? 'reply' : 'acknowledgment') + ' commits the source and receipt together',
    async (t) => {
      const f = fixture(t)
      await f.restart()
      if (question) await f.assign()
      const original = question
        ? await f.ask()
        : await f.act('message', { kind: 'handoff', from: 'A', to: 'B', text: 'Ready' })
      if (question) await f.finish('A')
      const message = f.message(original)
      const action = { id: original, key: id(), result: 'Use v2' }
      const before = [...f.starts]
      const restore = refuseHistory(f.db)
      await assert.rejects(f.act('ack', action), /history unavailable/)
      restore()
      f.c.pump(f.p)
      await flush()
      assert.deepEqual(f.starts, before)
      assert.equal(message.state, 'received')
      assert.equal(message.actedByUser, undefined)
      assert.equal(f.p.messages.length, 1)
      assert.equal(f.db.load()[0].messages[0].state, 'received')
      const key = question ? action.key : original
      assert.equal(await f.act('ack', action), key)
      assert.equal(message.state, 'acted')
      assert.equal(message.actedByUser, true)
      assert.equal(await f.act('ack', action), key)
      assert.equal(f.p.messages.length, question ? 2 : 1)
      assert.deepEqual(f.starts, question ? [...before, 'A'] : before)
      await assert.rejects(f.act('ack', { ...action, result: 'Changed' }), /request key/)
      await f.restart()
      assert.equal(await f.act('ack', action), key)
    },
  )
}

test('a rejected deferred dismissal never silently discards an assignment reference', async (t) => {
  const f = fixture(t)
  await f.restart()
  const key = await f.act('message', {
    kind: 'message',
    from: 'A',
    to: 'B',
    text: 'Cost analysis',
    defer: true,
  })
  const restore = refuseHistory(f.db)
  const action = { id: key, key: id() }
  await assert.rejects(f.act('dismissDeferred', action), /history unavailable/)
  restore()
  assert.ok(!f.message(key).dismissed)
  assert.equal(await f.act('dismissDeferred', action), key)
  assert.equal(await f.act('dismissDeferred', action), key)
  assert.ok(f.message(key).dismissed)
})
