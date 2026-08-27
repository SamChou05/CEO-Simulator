import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject, id } from '../server/store.mjs'

async function fixture(t, slots = 1) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Review stops', '/fixture', 'main')
  project.workers = ['A', 'B', 'C'].map((name) => ({ name, id: name, codex: name, chat: [] }))
  db.save(project)
  const starts = [],
    steers = []
  let c, client
  const restart = async () => {
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      if (method === 'turn/start') {
        starts.push(params.threadId)
        return { turn: { id: id() } }
      }
      if (method === 'turn/steer') steers.push(params.threadId)
      if (method === 'turn/interrupt') return client.stop?.promise
      return {}
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {}
    client.emit('ready')
    await flush()
  }
  await restart()
  const view = () => c.snapshot().projects[0]
  const turn = (worker) => view().workers.find((w) => w.id === worker).run.turn
  const act = async (type, params) => {
    const result = await c.action({ project: project.id, type, key: id(), ...params })
    await flush()
    return result
  }
  const limit = (concurrent) =>
    act('usageLimits', {
      concurrent,
      turns: 0,
      peer: 0,
      expectedRevision: c.snapshot().projects[0].usage.limitRevision,
    })
  await limit(slots)
  const task = await act('chat', { worker: 'A', text: 'Build API' })
  const original = turn('A')
  const ask = async (to) => {
    let response
    client.answer = (_, result) => (response = result)
    client.emit('request', {
      id: id(),
      method: 'item/tool/call',
      params: {
        threadId: 'A',
        turnId: original,
        tool: 'relay_send',
        callId: id(),
        arguments: { to, kind: 'question', text: 'Which contract?' },
      },
    })
    await flush()
    assert.equal(response.success, true)
    return JSON.parse(response.contentItems[0].text).message
  }
  const stop = (type) =>
    act(type, { id: task, worker: type === 'reassign' ? 'C' : 'A', expectedTurnId: original })
  const finish = async (threadId, turnId = turn(threadId), text) => {
    if (text)
      client.emit('event', {
        method: 'item/completed',
        params: { threadId, turnId, item: { id: id(), type: 'agentMessage', phase: 'final_answer', text } },
      })
    client.emit('event', {
      method: 'turn/completed',
      params: { threadId, turn: { id: turnId, status: 'completed' } },
    })
    await flush()
  }
  return {
    act,
    ask,
    view,
    stop,
    limit,
    original,
    task,
    restart,
    finish,
    starts,
    steers,
    get client() {
      return client
    },
  }
}

test('reconnect does not dispatch a queued question after cancellation, even through a busy recipient', async (t) => {
  const f = await fixture(t)
  const question = await f.ask('B')
  await f.stop('cancel')
  f.client.online = false
  f.client.emit('offline', 'Disconnected')
  f.client.online = true
  f.client.emit('ready')
  await flush()
  assert.deepEqual(f.starts, ['A'])
  await f.restart()
  const [i] = f.view().issues
  assert.equal(i.kind, 'interrupted')
  assert.match(i.reason, /cancellation.*Resume.*Dismiss/)
  assert.deepEqual(i.stop.questions, [question])
  assert.equal(f.view().usage.roots[0].total, 1)
  assert.equal(f.view().tasks[0].status, 'interrupted')
  assert.match(f.view().tasks[0].attempts[0].reason, /cancellation/)
  const unrelated = await f.act('task', { worker: 'B', title: 'Unrelated task' })
  assert.equal(f.view().workers[1].run.task, unrelated)
  await f.finish('A', f.original, 'stale final answer')
  await f.act('resolve', { id: i.id, answer: 'Dismiss' })
  assert.equal(f.view().messages[0].dismissed, true)
  assert.match(f.view().messages[0].dismissReason, /before.*delivered/)
  assert.deepEqual(f.steers, [])
  await f.finish('B')
  await f.restart()
  assert.equal(f.view().tasks[0].status, 'interrupted')
  assert.deepEqual(f.starts, ['A', 'B'])
  await f.act('chat', { worker: 'A', text: 'Different work' })
  assert.deepEqual(f.starts, ['A', 'B', 'A'])
})

for (const action of ['interrupt', 'reassign'])
  test('restart preserves ' + action + ' and releases one question only on explicit Resume', async (t) => {
    const f = await fixture(t)
    const question = await f.ask('B')
    await f.stop(action)
    await f.restart()
    await f.restart()
    const [i] = f.view().issues
    assert.deepEqual(f.starts, ['A'])
    assert.equal(i.stop.kind, action)
    assert.equal(f.view().tasks[0].worker, 'A')
    if (action === 'reassign') {
      assert.equal(i.stop.move, 'C')
      assert.match(i.reason, /reassignment to C/)
    }
    const [type, request] =
      action === 'interrupt'
        ? ['resume', { id: f.task, key: id() }]
        : ['resolve', { id: i.id, answer: 'Resume', key: id() }]
    await f.act(type, request)
    await f.act(type, request)
    assert.equal(f.view().tasks[0].status, 'waiting')
    assert.deepEqual(f.starts, ['A', 'B'])
    await f.finish('B', undefined, 'Use v2')
    assert.equal(f.view().messages[0].replyTo, question)
    assert.equal(f.view().messages[0].resume, f.task)
    assert.equal(f.view().messages[0].state, 'received')
    assert.deepEqual(f.starts, ['A', 'B', 'A'])
  })

test('a received question keeps its separate recipient recovery and a late answer waits for the sender', async (t) => {
  const f = await fixture(t, 2)
  const received = await f.ask('C')
  const queued = await f.ask('B')
  await f.stop('cancel')
  await f.restart()
  const source = f.view().issues.find((i) => i.worker === 'A')
  const peer = f.view().issues.find((i) => i.worker === 'C')
  assert.deepEqual(source.stop.questions, [queued])
  assert.equal(peer.message, received)
  await f.act('resolve', { id: source.id, answer: 'Dismiss' })
  assert.deepEqual(f.starts, ['A', 'C'])
  await f.act('resolve', { id: peer.id, answer: 'Resume' })
  await f.finish('C', undefined, 'Use v2')
  assert.equal(f.view().messages[0].replyTo, received)
  assert.equal(f.view().messages[0].state, 'sent')
  await f.restart()
  assert.deepEqual(f.starts, ['A', 'C', 'C'])
  await f.act('resume', { id: f.task })
  assert.deepEqual(f.starts, ['A', 'C', 'C', 'A'])
  assert.equal(f.view().messages[0].state, 'received')
})

for (const winner of ['completed', 'rejected'])
  test(
    'capacity opening during a pending stop waits for ' + winner + ' before releasing the question',
    async (t) => {
      const f = await fixture(t)
      await f.ask('B')
      const gate = (f.client.stop = Promise.withResolvers())
      const stopping = f.stop('cancel')
      await f.limit(2)
      assert.deepEqual(f.starts, ['A'])
      if (winner === 'completed') {
        gate.resolve()
        await stopping
        await f.finish('A')
      } else {
        gate.reject(new Error('Denied'))
        await assert.rejects(stopping, /Denied/)
        await flush()
      }
      assert.deepEqual(f.starts, ['A', 'B'])
      assert.equal(f.view().issues.length, 0)
    },
  )

test('interrupted question turns retain the request and stale final prose cannot answer a retry', async (t) => {
  const f = await fixture(t, 2)
  const question = await f.ask('B')
  await f.finish('A')
  const stale = f.view().workers[1].run.turn
  await f.act('interrupt', { worker: 'B', expectedTurnId: stale })
  await f.restart()
  const [review] = f.view().issues
  assert.equal(review.message, question)
  assert.equal(review.stop.kind, 'interrupt')
  assert.deepEqual(review.stop.questions, [])
  assert.deepEqual(f.starts, ['A', 'B'])
  await f.act('resolve', { id: review.id, answer: 'Resume' })
  await f.finish('B', stale, 'An outdated answer')
  assert.equal(f.view().messages.length, 1)
  assert.equal(f.view().tasks[0].status, 'waiting')
  await f.finish('B', undefined, 'Current answer')
  assert.equal(f.view().messages[0].text, 'Current answer')
  assert.deepEqual(f.starts, ['A', 'B', 'B', 'A'])
})
