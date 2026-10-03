import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { messageReceipt } from '../server/message-receipt.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { workSignals } from '../src/overview/waits.mjs'

function fixture(t, extraWorkers = []) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Questions', '/fixture', 'main')
  seed.workers = [
    { id: 'A', name: 'Ada', role: 'Client', chat: [] },
    { id: 'B', name: 'Ben', role: 'API', chat: [], accountId: 'work' },
    ...extraWorkers,
  ]
  db.save(seed)
  const starts = []
  const accepted = Promise.withResolvers()
  function client(account, online) {
    return Object.assign(new EventEmitter(), {
      online,
      signedIn: true,
      async rpc(method, params) {
        // Native thread IDs deliberately collide on the two accounts.
        if (method === 'thread/start') return { thread: { id: 'shared' } }
        if (method === 'thread/name/set') return {}
        starts.push({ account, method, text: params.input[0].text })
        if (account === 'work') await accepted.promise
        return { turn: { id: id() } }
      },
    })
  }
  function boot(workOnline, defaultOnline = true) {
    const a = client('default', defaultOnline)
    const b = client('work', workOnline)
    const pool = new CodexPool([
      { id: 'default', name: 'Default', client: a },
      { id: 'work', name: 'Studio', client: b },
    ])
    const c = new Coordinator(db, pool, undefined, { observeCheckout: () => ({ dirty: false }) })
    // Skip only filesystem setup. Use the pool to qualify real thread bindings.
    c.bind = async (_, w) => {
      w.codex ??= (await c.transport(w).rpc('thread/start', {})).thread.id
    }
    if (defaultOnline) a.emit('ready')
    else if (workOnline) b.emit('ready')
    return { c, a, b, p: c.projects[0] }
  }
  return { boot, starts, accepted }
}

test('an offline peer question survives restart, then one linked answer resumes the original task', async (t) => {
  const { boot, starts, accepted } = fixture(t)
  let { c, b, p } = boot(true)
  const signals = () => {
    const s = c.snapshot()
    return workSignals(s.projects, Date.now(), s)
  }
  const task = await c.action({ project: p.id, type: 'task', key: id(), worker: 'A', title: 'Build client' })
  await flush()
  b.online = false
  b.emit('offline', 'Disconnected')
  const question = { to: 'B', kind: 'question', text: 'Which endpoint?' }
  const { message } = c.agent(p, p.workers[0], 'relay_send', question)
  const receipt = () => messageReceipt(p, p.workers[0], { id: message })
  await c.finish(p, p.workers[0], { id: p.workers[0].run.turn, status: 'completed' })
  await flush()
  function pending() {
    assert.equal(p.tasks[0].status, 'waiting')
    assert.equal(p.messages.length, 1)
    assert.equal(p.messages[0].task, task)
    assert.equal(p.messages[0].attempt, undefined)
    assert.equal(receipt().state, 'sent')
    assert.equal(p.messages[0].receivedAt, undefined)
    assert.equal(p.messages[0].actedAt, undefined)
    assert.deepEqual(starts, [{ account: 'default', method: 'turn/start', text: 'Build client' }])
    const rows = signals()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].worker, 'B')
    assert.equal(rows[0].label, 'Account offline')
    assert.match(rows[0].detail, /Studio.*work/)
    assert.deepEqual(rows[0].panel, { kind: 'message', id: message })
    assert.deepEqual(rows[0].secondary.panel, { kind: 'settings', tab: 'account' })
    assert.equal(rows[0].compare, undefined)
  }
  pending()
  ;({ c, b, p } = boot(false))
  await flush()
  pending()

  b.online = true
  b.emit('ready')
  await flush()
  assert.equal(starts.length, 2)
  assert.ok(starts[1].text.includes(message) && starts[1].text.includes(question.text))
  assert.equal(receipt().state, 'sent')
  assert.equal(p.messages[0].receivedAt, undefined)
  accepted.resolve()
  await flush()
  const [sender, recipient] = p.workers
  assert.equal(p.messages[0].attempt, recipient.run.key)
  assert.equal(receipt().state, 'received')
  assert.ok(receipt().receivedAt)
  assert.equal(p.messages[0].actedAt, undefined)
  assert.equal(p.tasks[0].status, 'waiting')
  const waiting = signals()
  assert.equal(waiting.length, 1)
  assert.equal(waiting[0].label, 'Waiting for reply')
  assert.deepEqual(waiting[0].panel, { kind: 'task', id: task })
  assert.deepEqual(waiting[0].secondary.panel, { kind: 'message', id: message })

  const text = 'Use /profile'
  const { message: replyId } = c.agent(p, recipient, 'relay_send', {
    kind: 'message',
    to: 'A',
    replyTo: message,
    text,
  })
  await c.finish(p, recipient, { id: recipient.run.turn, status: 'completed' })
  await flush()
  assert.equal(receipt().state, 'acted')
  assert.ok(receipt().actedAt)
  const [reply] = p.messages
  assert.deepEqual(
    [reply.id, reply.from, reply.to, reply.replyTo, reply.resume, reply.state],
    [replyId, 'B', 'A', message, task, 'received'],
  )
  assert.equal(sender.run.task, task)
  assert.equal(reply.attempt, sender.run.key)
  assert.ok(starts[2].text.includes(replyId))
  assert.equal(starts[2].text.split(text).length - 1, 1)
  c.agent(p, sender, 'relay_ack', { id: replyId, result: 'Integrated' })
  await c.finish(p, sender, { id: sender.run.turn, status: 'completed' })
  await flush()
  ;({ c, p } = boot(true))
  await flush()
  assert.deepEqual(
    starts.map(({ account, method }) => [account, method]),
    [
      ['default', 'turn/start'],
      ['work', 'turn/start'],
      ['default', 'turn/start'],
    ],
  )
  assert.deepEqual(
    p.messages.map((m) => [m.id, m.state]),
    [
      [replyId, 'acted'],
      [message, 'acted'],
    ],
  )
  assert.equal(p.tasks[0].status, 'completed')
  assert.equal(p.tasks[0].attempts.length, 2)
  assert.deepEqual(signals(), [])
})

test('an answer queued for an offline asker survives restart and resumes its exact task once', async (t) => {
  const { boot, starts, accepted } = fixture(t, [{ id: 'C', name: 'Ben', role: 'Docs', chat: [] }])
  accepted.resolve()
  let { c, a, p } = boot(true)
  const signals = () => {
    const s = c.snapshot()
    return workSignals(s.projects, Date.now(), s)
  }
  const task = await c.action({ project: p.id, type: 'task', key: id(), worker: 'A', title: 'Build client' })
  await flush()
  const [asker, responder] = p.workers
  const { message: question } = c.agent(p, asker, 'relay_send', {
    to: 'B',
    kind: 'question',
    text: 'Which endpoint?',
  })
  await c.finish(p, asker, { id: asker.run.turn, status: 'completed' })
  await flush()
  assert.equal(messageReceipt(p, asker, { id: question }).state, 'received')
  assert.equal(p.tasks[0].status, 'waiting')
  a.online = false
  a.emit('offline', 'Disconnected')
  const text = 'Use /profile/v2'
  const { message: replyId } = c.agent(p, responder, 'relay_send', {
    kind: 'message',
    to: 'A',
    replyTo: question,
    text,
  })
  await c.finish(p, responder, { id: responder.run.turn, status: 'completed' })
  await flush()

  function queued() {
    assert.equal(starts.length, 2)
    assert.equal(p.tasks[0].status, 'queued')
    assert.equal(p.tasks[0].attempts.length, 1)
    assert.equal(p.messages.length, 2)
    assert.equal(messageReceipt(p, p.workers[0], { id: question }).state, 'acted')
    const [reply] = p.messages
    assert.deepEqual(
      [reply.id, reply.from, reply.to, reply.replyTo, reply.resume, reply.text, reply.state],
      [replyId, 'B', 'A', question, task, text, 'sent'],
    )
    assert.equal(reply.attempt, undefined)
    assert.equal(reply.receivedAt, undefined)
    const rows = signals()
    assert.equal(rows.length, 1)
    const [wait] = rows
    assert.equal(wait.worker, 'A')
    assert.equal(wait.label, 'Account offline')
    assert.deepEqual(wait.panel, { kind: 'task', id: task })
    assert.deepEqual(wait.secondary, {
      label: 'Connection settings',
      panel: { kind: 'settings', tab: 'account' },
    })
    assert.equal(wait.compare, undefined)
    return wait.reply
  }
  const before = queued()
  ;({ c, a, p } = boot(true, false))
  await flush()
  const after = queued()
  a.online = true
  a.emit('ready')
  await flush()
  const [recipient] = p.workers
  assert.equal(recipient.run.task, task)
  assert.equal(recipient.run.delivery, replyId)
  assert.equal(p.messages[0].attempt, recipient.run.key)
  assert.equal(messageReceipt(p, p.workers[1], { id: replyId }).state, 'received')
  assert.deepEqual(signals(), [])
  assert.ok(starts[2].text.includes(replyId))
  assert.equal(starts[2].text.split(text).length - 1, 1)
  c.agent(p, recipient, 'relay_ack', { id: replyId, result: 'Integrated' })
  await c.finish(p, recipient, { id: recipient.run.turn, status: 'completed' })
  await flush()
  ;({ c, p } = boot(true))
  await flush()
  assert.deepEqual(
    starts.map(({ account, method }) => [account, method]),
    [
      ['default', 'turn/start'],
      ['work', 'turn/start'],
      ['default', 'turn/start'],
    ],
  )
  assert.equal(p.tasks[0].status, 'completed')
  assert.equal(p.tasks[0].attempts.length, 2)
  assert.equal(messageReceipt(p, p.workers[1], { id: replyId }).state, 'acted')
  assert.deepEqual(signals(), [])
  const expected = { id: replyId, question, sender: 'Ben (B)', byUser: false }
  assert.deepEqual({ before, after }, { before: expected, after: expected })
})
