import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject, id } from '../server/store.mjs'

// Real action routing, scheduling, receipts and persistence. Synthetic
// checkout and transport let us pause on either side of turn/start.
function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Worker queues', '/fixture', 'main')
  p.workers = ['A', 'B', 'C'].map((key) => ({
    id: key,
    name: 'Agent ' + key,
    codex: key,
    chat: [],
    archived: key === 'C',
  }))
  db.save(p)
  const starts = [],
    steers = []
  let client, c
  const restart = async () => {
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      if (method === 'turn/steer') steers.push(params)
      if (method === 'thread/archive') return client.archive?.promise
      if (method !== 'turn/start') return {}
      starts.push(params.threadId)
      return client.start?.promise ?? { turn: { id: id() } }
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async (_, w) => (w.id === 'A' ? client.bind?.promise : undefined)
    client.emit('ready')
    await flush()
  }
  const act = async (type, params) => {
    const result = await c.action({ type, key: id(), project: p.id, ...params })
    await flush()
    return result
  }
  const view = () => c.snapshot().projects[0]
  const worker = (key = 'A') => view().workers.find((w) => w.id === key)
  const state = () => [worker().queuePaused ?? false, worker().queueRevision ?? 0]
  const pause = (paused) => act('pauseWorker', { worker: 'A', paused, expectedRevision: state()[1] })
  const assign = (worker) => act('task', { worker, title: 'Build ' + worker })
  const limits = (concurrent, turns = 0) => act('usageLimits', { concurrent, turns, peer: 0 })
  const send = async (from, to, kind = 'message') => {
    let response
    client.answer = (_, result) => (response = result)
    client.emit('request', {
      method: 'item/tool/call',
      id: id(),
      params: {
        threadId: from,
        turnId: worker(from).run.turn,
        tool: 'relay_send',
        callId: id(),
        arguments: { to, kind, text: 'Review the latest draft' },
      },
    })
    await flush()
    assert.equal(response.success, true)
    return JSON.parse(response.contentItems[0].text).message
  }
  const finish = async (threadId, status = 'completed', text) => {
    const turnId = worker(threadId).run.turn
    if (text)
      client.emit('event', {
        method: 'item/completed',
        params: { threadId, turnId, item: { type: 'agentMessage', id: id(), phase: 'final_answer', text } },
      })
    client.emit('event', { method: 'turn/completed', params: { threadId, turn: { id: turnId, status } } })
    await flush()
  }
  return {
    starts,
    steers,
    act,
    assign,
    limits,
    send,
    finish,
    pause,
    worker,
    state,
    view,
    restart,
    get client() {
      return client
    },
  }
}

test('pauseWorker validates the exact active ID, boolean and reviewed revision before changing a queue', async (t) => {
  const f = fixture(t)
  await f.restart()
  const request = { worker: 'A', paused: true, expectedRevision: 0 }
  assert.deepEqual(f.state(), [false, 0])
  const before = f.view().events.length
  await f.pause(false)
  for (const invalid of [
    { worker: 'Agent A' },
    { worker: 'C' },
    { worker: 'missing' },
    { paused: 1 },
    { paused: undefined },
    { expectedRevision: undefined },
    { expectedRevision: '0' },
    { expectedRevision: null },
    { expectedRevision: -1 },
  ])
    await assert.rejects(f.act('pauseWorker', { ...request, ...invalid }))
  assert.equal(f.view().events.length, before)
  assert.deepEqual(f.state(), [false, 0])
  const archive = (f.client.archive = Promise.withResolvers())
  const pending = f.act('archive', { id: 'A' })
  await assert.rejects(f.act('pauseWorker', request))
  archive.resolve()
  await pending
  await assert.rejects(f.act('pauseWorker', request))
  assert.deepEqual(f.state(), [false, 0])
})

test('duplicate requests, stale controls and replay after restart cannot reverse a later choice', async (t) => {
  const f = fixture(t)
  await f.restart()
  const pause = { key: id(), worker: 'A', paused: true, expectedRevision: 0 }
  await Promise.all([f.act('pauseWorker', pause), f.act('pauseWorker', pause)])
  assert.deepEqual(f.state(), [true, 1])
  const events = f.view().events.length
  await f.pause(true)
  assert.equal(f.view().events.length, events)
  assert.deepEqual(f.state(), [true, 1])
  await f.pause(false)
  await f.restart()
  assert.deepEqual(f.state(), [false, 2])
  await f.act('pauseWorker', pause)
  for (const paused of [true, false])
    await assert.rejects(f.act('pauseWorker', { worker: 'A', paused, expectedRevision: 0 }))
  assert.deepEqual(f.state(), [false, 2])
})

test('pausing an agent and pausing the project are independent across restarts', async (t) => {
  const f = fixture(t)
  await f.restart()
  await f.pause(true)
  const assignment = await f.assign('A')
  await f.assign('B')
  await f.finish('B')
  await f.restart()
  assert.deepEqual(f.state(), [true, 1])
  assert.deepEqual(f.starts, ['B'])
  assert.equal(f.view().tasks[0].status, 'queued')
  await f.act('pause', { paused: true })
  await f.pause(false)
  assert.deepEqual(f.starts, ['B'])
  await f.pause(true)
  await f.act('pause', { paused: false })
  assert.deepEqual(f.starts, ['B'])
  await f.pause(false)
  assert.deepEqual(f.starts, ['B', 'A'])
  assert.equal(f.worker().run.task, assignment)
})

test('an active paused worker accepts direct steering but holds a peer steer and next assignment', async (t) => {
  const f = fixture(t)
  await f.restart()
  await f.assign('A')
  await f.assign('B')
  const turn = f.worker().run.turn
  await f.pause(true)
  const message = await f.send('B', 'A')
  const next = await f.assign('A')
  await f.act('chat', { worker: 'A', text: 'Focus on docs', expectedTurnId: turn })
  assert.deepEqual(
    f.steers.map((s) => s.input[0].text),
    ['Focus on docs'],
  )
  assert.equal(f.view().messages[0].state, 'sent')
  assert.ok(!f.view().messages[0].attempt)
  await f.pause(false)
  assert.equal(f.steers.length, 2)
  assert.equal(f.steers[1].expectedTurnId, turn)
  assert.equal(f.worker().run.turn, turn)
  assert.equal(f.view().messages.find((m) => m.id === message).state, 'received')
  await f.pause(true)
  await f.finish('A')
  assert.equal(f.view().tasks[0].status, 'completed')
  assert.deepEqual(f.starts, ['A', 'B'])
  await f.pause(false)
  assert.equal(f.worker().run.task, next)
  assert.deepEqual(f.starts, ['A', 'B', 'A'])
  assert.equal(f.steers.length, 2)
})

test('an assignment-bound answer waits through restart and resumes the original task once', async (t) => {
  const f = fixture(t)
  await f.restart()
  const task = await f.assign('A')
  const question = await f.send('A', 'B', 'question')
  await f.finish('A')
  await f.pause(true)
  await f.finish('B', 'completed', 'Use v2')
  await f.restart()
  const [reply] = f.view().messages
  assert.equal(reply.replyTo, question)
  assert.equal(reply.resume, task)
  assert.equal(reply.state, 'sent')
  assert.deepEqual(f.starts, ['A', 'B'])
  await f.pause(false)
  await f.pause(false)
  assert.equal(f.worker().run.task, task)
  assert.equal(f.worker().run.delivery, reply.id)
  assert.equal(f.view().messages[0].state, 'received')
  assert.deepEqual(f.starts, ['A', 'B', 'A'])
})

for (const delivery of [false, true])
  test(
    'pause during binding releases a ' + (delivery ? 'message' : 'task') + ' reservation without charging',
    async (t) => {
      const f = fixture(t)
      await f.restart()
      await f.limits(1)
      const gate = (f.client.bind = Promise.withResolvers())
      const record = delivery
        ? await f.act('message', { from: 'B', to: 'A', kind: 'handoff', text: 'Review' })
        : await f.assign('A')
      assert.ok(f.worker().run)
      await f.assign('B')
      assert.deepEqual(f.starts, [])
      await f.pause(true)
      gate.resolve()
      await flush()
      assert.deepEqual(f.starts, ['B'])
      assert.ok(!f.worker().run)
      const pending = (delivery ? f.view().messages : f.view().tasks).find((x) => x.id === record)
      assert.equal(delivery ? pending.state : pending.status, delivery ? 'sent' : 'queued')
      assert.ok(!pending.attempt && !pending.attempts?.length)
      assert.equal(f.view().usage.workers[0].turns, 0)
      assert.deepEqual(f.view().issues, [])
      await f.pause(false)
      assert.deepEqual(f.starts, ['B'])
      await f.finish('B')
      assert.deepEqual(f.starts, ['B', 'A'])
      assert.equal(delivery ? f.worker().run.delivery : f.worker().run.task, record)
    },
  )

test('pause after submission retains a charged pending start without replay', async (t) => {
  const f = fixture(t)
  await f.restart()
  const gate = (f.client.start = Promise.withResolvers())
  await f.assign('A')
  assert.deepEqual(f.starts, ['A'])
  await f.pause(true)
  gate.resolve({ turn: { id: 'submitted' } })
  await flush()
  assert.equal(f.worker().run.turn, 'submitted')
  await f.finish('A')
  await f.pause(false)
  assert.deepEqual(f.starts, ['A'])
  assert.equal(f.view().usage.workers[0].turns, 1)
  assert.equal(f.view().tasks[0].status, 'completed')
})

for (const kind of ['capacity', 'turns'])
  test('a paused worker hides a stale ' + kind + ' hold until eligible again', async (t) => {
    const f = fixture(t)
    await f.restart()
    if (kind === 'capacity') {
      await f.limits(1)
      await f.assign('B')
      await f.assign('A')
    } else {
      await f.limits(0, 1)
      const task = await f.assign('A')
      await f.finish('A', 'failed')
      await f.act('resume', { id: task })
    }
    const waits = () =>
      f
        .view()
        .usage.waits.filter((w) => w.worker === 'A')
        .map((w) => w.kind)
    assert.deepEqual(waits(), [kind])
    await f.pause(true)
    assert.deepEqual(waits(), [])
    assert.ok(!f.view().issues.some((i) => !i.closed && i.worker === 'A' && i.kind === 'budget'))
    await f.pause(false)
    assert.deepEqual(waits(), [kind])
    assert.equal(f.starts.length, 1)
  })
