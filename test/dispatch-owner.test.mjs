import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const worker = (id, codex) => ({ id, codex, name: codex, role: 'Engineer', chat: [] })
const task = (worker) => ({ id: id(), worker, title: 'Build ' + worker, deps: [], status: 'queued', at: 1 })
const message = (to) => ({
  id: id(),
  from: 'sender',
  to,
  kind: 'message',
  text: 'Review this change',
  state: 'sent',
  at: 2,
})

function fixture(t, seed) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Queues', '/fixture', 'main')
  p.workers = [worker('recipient', 'first'), worker('sender', 'sender')]
  seed(p)
  db.save(p)
  const calls = []
  function restart() {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, { threadId }) => {
      if (method.startsWith('turn/')) calls.push([method, threadId])
      return { turn: { id: id() } }
    }
    const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async () => {}
    const ready = async () => {
      client.emit('ready')
      await flush()
    }
    return { c, p: c.projects[0], ready }
  }
  return { db, calls, restart }
}

test('a duplicate recipient survives restart without consuming peer work or a scarce slot', async (t) => {
  const pending = message('recipient')
  const { db, calls, restart } = fixture(t, (p) => {
    p.workers.splice(1, 0, worker('recipient', 'second'))
    p.messages = [pending]
    p.tasks = [task('sender')]
  })
  db.saveCapacity('single', 1, 1)
  const first = restart()
  await first.ready()
  assert.deepEqual(calls, [['turn/start', 'sender']])
  assert.deepEqual(first.c.snapshot().projects[0].usage.waits, [])
  const sender = first.p.workers.at(-1)
  await first.c.finish(first.p, sender, { id: sender.run.turn, status: 'completed' })
  await flush()
  const next = restart()
  await next.ready()
  assert.deepEqual(calls, [['turn/start', 'sender']])
  assert.deepEqual(next.p.messages, [pending])
  assert.deepEqual(next.p.issues, [])
  assert.ok(next.p.workers.slice(0, 2).every((w) => !w.run && !w.chat.length))
  // Simulate restoring the verified worker binding from a corrected workspace.
  next.p.workers.splice(1, 1)
  next.c.save(next.p)
  const restored = restart()
  await restored.ready()
  await restored.ready()
  assert.deepEqual(calls, [
    ['turn/start', 'sender'],
    ['turn/start', 'first'],
  ])
  assert.equal(restored.p.messages[0].state, 'received')
  assert.equal(restored.p.messages[0].attempt, restored.p.workers[0].run.key)
  assert.equal(db.history(restored.p).filter((e) => e.ref === pending.id).length, 1)
})

test('an archived duplicate still prevents an assignment consuming its deferred context', async (t) => {
  const queued = task('recipient')
  const deferred = { ...message('recipient'), defer: true }
  const { calls, restart } = fixture(t, (p) => {
    p.workers.push({ ...worker('recipient', 'archived'), archived: true })
    p.tasks = [queued]
    p.messages = [deferred, { ...message('sender'), from: undefined, createdByUser: true }]
  })
  const { ready, p } = restart()
  await ready()
  assert.deepEqual(calls, [['turn/start', 'sender']])
  assert.equal(p.messages[1].state, 'received')
  assert.deepEqual(p.messages[0], deferred)
  assert.deepEqual(p.tasks[0], queued)
})

test('a conflicting worker introduced during bind releases the reservation before submission', async (t) => {
  const pending = message('recipient')
  const { calls, restart } = fixture(t, (p) => {
    p.messages = [pending]
  })
  const { c, p, ready } = restart()
  const gate = Promise.withResolvers()
  c.bind = () => gate.promise
  await ready()
  assert.ok(p.workers[0].run)
  p.workers.push(worker('recipient', 'other'))
  gate.resolve()
  await flush()
  assert.deepEqual(calls, [])
  assert.deepEqual(p.messages, [pending])
  assert.ok(p.workers.every((w) => !w.run))
  assert.deepEqual(p.issues, [])
})

test('automatic steering waits for an unambiguous recipient even on an existing turn', async (t) => {
  const { calls, restart } = fixture(t, (p) => {
    p.tasks = [task('recipient')]
  })
  const { p, ready } = restart()
  await ready()
  const run = p.workers[0].run
  const pending = message('recipient')
  p.workers.unshift({ ...worker('recipient', 'other'), queuePaused: true })
  p.messages.push({ ...pending })
  await ready()
  assert.deepEqual(calls, [['turn/start', 'first']])
  assert.deepEqual(p.messages, [pending])
  p.workers.shift()
  await ready()
  await ready()
  assert.deepEqual(calls, [
    ['turn/start', 'first'],
    ['turn/steer', 'first'],
  ])
  assert.equal(p.messages[0].attempt, run.key)
  assert.equal(p.messages[0].state, 'received')
})

for (const conflict of ['duplicate', 'archived', 'archiving', 'missing']) {
  test('automatic answers stay local and the queue advances · ' + conflict + ' sender ID', async (t) => {
    const question = { ...message('recipient'), kind: 'question' }
    const next = task('recipient')
    const { calls, db, restart } = fixture(t, (p) => {
      if (conflict === 'duplicate') p.workers.push(worker('sender', 'other'))
      if (conflict === 'archived') p.workers[1].archived = true
      p.messages = [question]
    })
    const { c, p, ready } = restart()
    await ready()
    const [recipient, sender] = p.workers
    assert.equal(recipient.run.delivery, question.id)
    if (conflict === 'archiving') c.archiving.add(sender)
    if (conflict === 'missing') sender.id = 'namesake'
    p.tasks.push(next)
    const turnId = recipient.run.turn
    const item = { type: 'agentMessage', id: id(), phase: 'final_answer', text: 'Private answer' }
    c.onEvent({ method: 'item/completed', params: { threadId: recipient.codex, turnId, item } })
    assert.equal(recipient.run.output, item.text)
    await c.finish(p, recipient, { id: turnId, status: 'completed' })
    await flush()

    assert.equal(recipient.run?.task, next.id)
    assert.deepEqual(calls, [
      ['turn/start', 'first'],
      ['turn/start', 'first'],
    ])
    const [saved] = db.load()
    assert.equal(saved.messages.length, 1)
    assert.equal(saved.messages[0].state, 'received')
    assert.equal(saved.messages[0].result, undefined)
    assert.ok(saved.workers[0].chat.some((row) => row.text === item.text))
    assert.ok(saved.workers.slice(1).every((w) => !w.chat.length))
    assert.equal(
      saved.issues.filter((i) => i.peerQuestion && !i.closed && i.message === question.id).length,
      1,
    )
  })
}

test('a paused asker still gets one queued answer by exact ID ahead of a namesake', async (t) => {
  const question = { ...message('recipient'), kind: 'question' }
  const { calls, restart } = fixture(t, (p) => {
    p.workers[1].queuePaused = true
    p.workers.splice(1, 0, { ...worker('namesake', 'other'), name: 'sender' })
    p.messages = [question]
  })
  const { c, p, ready } = restart()
  await ready()
  const [recipient, , asker] = p.workers
  recipient.run.output = 'Answer'
  await c.finish(p, recipient, { id: recipient.run.turn, status: 'completed' })
  await flush()
  assert.equal(p.messages.length, 2)
  const [reply, original] = p.messages
  assert.equal(original.state, 'acted')
  assert.equal(reply.replyTo, question.id)
  assert.equal(reply.to, asker.id)
  assert.equal(reply.state, 'sent')
  assert.deepEqual(p.issues, [])
  assert.deepEqual(calls, [['turn/start', 'first']])
  asker.queuePaused = false
  await ready()
  assert.deepEqual(calls, [
    ['turn/start', 'first'],
    ['turn/start', 'sender'],
  ])
})
