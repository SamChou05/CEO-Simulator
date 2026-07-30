import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { questionSource } from '../server/message-source.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const clean = { branch: 'main', dirty: false }

function fixture(t, reverse = false) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Reservations', '/fixture', 'main')
  p.workers = ['A', 'B'].map((name) => ({ id: name, name, codex: name, chat: [] }))
  if (reverse) p.workers.reverse()
  db.save(p)
  const starts = []
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.rpc = async (method, params) => {
    if (method === 'turn/steer') return client.steer?.promise
    if (method === 'turn/interrupt') return client.stop?.promise
    if (method !== 'turn/start') return {}
    starts.push(params.threadId)
    return client.start?.promise ?? { turn: { id: id() } }
  }
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => client.observe?.promise ?? clean,
  })
  c.bind = async (_, w) => (w.id === 'B' ? client.bind?.promise : undefined)
  const view = () => c.snapshot().projects[0]
  const run = (worker) => view().workers.find((w) => w.id === worker).run
  const act = async (type, params) => {
    const value = await c.action({ type, project: p.id, key: id(), ...params })
    await flush()
    return value
  }
  const assign = (worker) => act('task', { worker, title: 'Build ' + worker })
  const finish = async (threadId, status = 'completed') => {
    client.emit('event', {
      method: 'turn/completed',
      params: { threadId, turn: { id: run(threadId).turn, status } },
    })
    await flush()
  }
  const ask = () =>
    act('message', {
      from: 'A',
      to: 'B',
      kind: 'question',
      text: 'Which endpoint?',
      expectedSource: questionSource(view(), 'A'),
    })
  const cancel = () => act('cancel', { id: run('A').task, expectedTurnId: run('A').turn })
  const closeSender = () => client.emit('event', { method: 'thread/closed', params: { threadId: 'A' } })
  const restored = () => new Coordinator(db, new EventEmitter()).snapshot().projects[0]
  return { client, starts, view, run, act, assign, finish, ask, cancel, closeSender, restored }
}

for (const delivery of [false, true])
  test(
    'an earlier steer fails during ' +
      (delivery ? 'message binding' : 'assignment checkout') +
      ' and the review holds dispatch',
    async (t) => {
      const f = fixture(t)
      await f.assign('B')
      const steer = (f.client.steer = Promise.withResolvers())
      const previous = await f.act('message', { to: 'B', kind: 'message', text: 'Review the contract' })
      const next = delivery
        ? await f.act('message', { to: 'B', kind: 'handoff', text: 'Later handoff' })
        : await f.assign('B')
      const binding = (f.client.bind = Promise.withResolvers())
      await f.finish('B')
      assert.equal(delivery ? f.run('B').delivery : f.run('B').task, next)
      if (!delivery) {
        f.client.observe = Promise.withResolvers()
        binding.resolve()
        await flush()
      }
      steer.reject(new Error('Unconfirmed steering'))
      await flush()
      const [review] = f.view().issues
      assert.equal(review.kind, 'delivery')
      assert.equal(review.message, previous)
      if (delivery) binding.resolve()
      else f.client.observe.resolve(clean)
      await flush()
      assert.deepEqual(f.starts, ['B'])
      assert.ok(!f.run('B'))
      assert.equal(f.view().usage.workers[1].turns, 1)
      const record = (delivery ? f.view().messages : f.view().tasks).find((r) => r.id === next)
      assert.equal(delivery ? record.state : record.status, delivery ? 'sent' : 'queued')
      assert.ok(!record.attempt && !record.attempts?.length)
      await f.act('resolve', { id: review.id, answer: 'Dismiss' })
      assert.deepEqual(f.starts, ['B', 'B'])
      assert.equal(delivery ? f.run('B').delivery : f.run('B').task, next)
    },
  )

for (const outcome of ['confirmed', 'rejected', 'disconnected'])
  test('a reserved question waits for its sender’s stop to be resolved — ' + outcome, async (t) => {
    const f = fixture(t)
    await f.assign('A')
    const binding = (f.client.bind = Promise.withResolvers())
    const question = await f.ask()
    assert.equal(f.run('B').delivery, question)
    if (outcome === 'rejected') f.client.stop = Promise.withResolvers()
    const stopping = f.cancel()
    if (outcome === 'rejected') await flush()
    else await stopping
    if (outcome === 'disconnected') f.closeSender()
    binding.resolve()
    await flush()
    assert.deepEqual(f.starts, ['A'])
    assert.ok(!f.run('B'))
    assert.ok(!f.view().messages[0].attempt)
    assert.equal(f.view().usage.workers[1].turns, 0)
    if (outcome === 'rejected') {
      f.client.stop.reject(new Error('Rejected'))
      await assert.rejects(stopping, /Rejected/)
      await flush()
      assert.deepEqual(f.starts, ['A', 'B'])
      assert.equal(f.view().messages[0].state, 'received')
      return
    }
    if (outcome === 'disconnected') {
      const [review] = f.view().issues
      assert.deepEqual(review.stop.questions, [question])
      await f.act('resolve', { id: review.id, answer: 'Dismiss' })
    } else await f.finish('A', 'interrupted')
    assert.deepEqual(f.starts, ['A'])
    assert.equal(f.view().messages[0].dismissed, true)
  })

test('a question already submitted to Codex keeps its charge and receipt', async (t) => {
  const f = fixture(t)
  await f.assign('A')
  const pending = (f.client.start = Promise.withResolvers())
  await f.ask()
  assert.deepEqual(f.starts, ['A', 'B'])
  await f.cancel()
  f.closeSender()
  const [review] = f.view().issues
  assert.deepEqual(review.stop.questions, [])
  await f.act('resolve', { id: review.id, answer: 'Dismiss' })
  pending.resolve({ turn: { id: 'in-flight' } })
  await flush()
  assert.equal(f.view().messages[0].state, 'received')
  assert.equal(f.view().usage.workers[1].turns, 1)
  assert.deepEqual(f.starts, ['A', 'B'])
})

for (const reverse of [false, true])
  test(
    'full disconnect leaves one question decision on the sender, recipient first = ' + reverse,
    async (t) => {
      const f = fixture(t, reverse)
      await f.assign('A')
      const binding = (f.client.bind = Promise.withResolvers())
      const question = await f.ask()
      await f.cancel()
      f.client.online = false
      f.client.emit('offline', 'Disconnected during binding')
      binding.resolve()
      await flush()
      f.client.online = true
      f.client.emit('ready')
      const open = f.view().issues.filter((i) => !i.closed)
      assert.equal(open.length, 1)
      assert.equal(open[0].worker, 'A')
      assert.deepEqual(open[0].stop.questions, [question])
      await f.act('resolve', { id: open[0].id, answer: reverse ? 'Resume' : 'Dismiss' })
      if (reverse) {
        assert.deepEqual(f.starts, ['A', 'B'])
        assert.equal(f.view().messages[0].state, 'received')
      } else {
        assert.deepEqual(f.starts, ['A'])
        assert.equal(f.view().messages[0].dismissed, true)
      }
    },
  )

for (const submitted of [false, true])
  test(
    'restart distinguishes a stopped sender’s ' + (submitted ? 'submitted' : 'reserved') + ' question',
    async (t) => {
      const f = fixture(t)
      await f.assign('A')
      if (submitted) f.client.start = Promise.withResolvers()
      else f.client.bind = Promise.withResolvers()
      const question = await f.ask()
      await f.cancel()
      const restored = f.restored()
      const sender = restored.issues.find((i) => i.worker === 'A' && !i.closed)
      const recipient = restored.issues.find((i) => i.worker === 'B' && !i.closed)
      assert.deepEqual(sender.stop.questions, submitted ? [] : [question])
      if (submitted) assert.equal(recipient.message, question)
      else assert.equal(recipient, undefined)
      assert.equal(restored.usage.workers[1].turns, submitted ? 1 : 0)
    },
  )
