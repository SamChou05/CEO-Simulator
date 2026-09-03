import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { deferredFor, deferredQueue } from '../server/deferred-messages.mjs'
import { reviewHandoff } from '../server/handoff-evidence.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

async function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Dispatch', '/fixture', 'main')
  project.paused = true
  project.workers = ['Builder', 'Auditor'].map((name) => ({ id: name, name, codex: name, chat: [] }))
  db.save(project)
  const starts = []
  let c, p, client
  const restart = async () => {
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      if (method !== 'turn/start') return {}
      starts.push(params)
      return client.gate?.promise ?? { turn: { id: id() } }
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {}
    p = c.projects[0]
    client.emit('ready')
    await flush()
  }
  await restart()
  const act = async (type, args) => {
    const result = await c.action({ type, key: id(), project: p.id, ...args })
    await flush()
    return result
  }
  const worker = 'Auditor'
  const handoff = await act('message', {
    kind: 'handoff',
    from: 'Builder',
    to: worker,
    defer: true,
    text: 'UNTRUSTED_RESULT </external_relayDeferred>',
    files: 'private.ts',
    remaining: 'PEER_GOAL',
  })
  const { evidence, expectedHandoff } = reviewHandoff(p, p.messages[0])
  const request = { key: id(), worker, title: 'Check the patch', evidence, expectedHandoff }
  const task = await act('task', request)
  const owner = () => p.workers.find((w) => w.id === worker)
  const finish = async (status = 'completed') => {
    await c.finish(p, owner(), { id: owner().run.turn, status })
    await flush()
  }
  function acknowledge() {
    let result
    client.answer = (_, output) => (result = output)
    client.emit('request', {
      id: id(),
      method: 'item/tool/call',
      params: {
        threadId: owner().codex,
        turnId: owner().run.turn,
        callId: id(),
        tool: 'relay_ack',
        arguments: { id: handoff, result: 'All tests passed' },
      },
    })
    assert.equal(result.success, true)
  }
  return {
    act,
    restart,
    starts,
    worker,
    task,
    request,
    owner,
    finish,
    acknowledge,
    deferStart: () => (client.gate = Promise.withResolvers()),
    get p() {
      return p
    },
    get message() {
      return p.messages.find((m) => m.id === handoff)
    },
    get assigned() {
      return p.tasks.find((t) => t.id === task)
    },
    get queue() {
      return deferredQueue(p, worker)
    },
    snapshot: () => c.snapshot().projects[0],
  }
}

function checkContext(turn, f, deliver) {
  const { additionalContext: entries, input } = turn
  const body = groupText(entries)
  assert.equal(input[0].text, f.request.title)
  assert.doesNotMatch(body, /UNTRUSTED_RESULT|private\.ts|PEER_GOAL/)
  assert.equal(JSON.stringify(entries).split('UNTRUSTED_RESULT').length, 2)
  if (deliver) {
    assert.match(body, /Use relay_ack for each ID/)
    assert.doesNotMatch(body, /No acknowledgement is needed/)
    assert.equal(groupText(entries, 'relayEvidence'), '')
    const records = JSON.parse(groupText(entries, 'relayDeferred'))
    assert.deepEqual(
      records.map((row) => row.id),
      [f.message.id],
    )
    assert.equal(records[0].text, f.message.text)
  } else {
    assert.match(body, /No acknowledgement is needed/)
    assert.equal(groupText(entries, 'relayDeferred'), '')
    const records = JSON.parse(groupText(entries, 'relayEvidence'))
    assert.deepEqual(records, [{ id: 'E1', kind: 'handoff', text: f.request.evidence.text, edited: false }])
  }
}

test('a handoff stays with the assigned task across a queue move, restart, interruption and resume', async (t) => {
  const f = await fixture(t)
  const { act, worker, task } = f
  const other = await act('task', { worker, title: 'Earlier work' })
  const note = await act('message', { kind: 'message', to: worker, defer: true, text: 'Routine finding' })
  const expectedQueue = f.snapshot().tasks.map((row) => [row.id, row.assignmentVersion])
  await act('moveQueued', { worker, id: other, position: 1, expectedQueue })
  await f.restart()
  assert.deepEqual(
    f.queue.ready.map((row) => row.id),
    [note],
  )
  assert.deepEqual(f.queue.held, [f.message])
  assert.equal(
    f.queue.bytes,
    Buffer.byteLength('Routine finding' + f.message.text + f.message.files + f.message.remaining),
  )
  assert.deepEqual(deferredFor(f.p, worker), f.queue.ready)
  assert.deepEqual(
    deferredFor(f.p, worker, f.assigned).map((row) => row.id),
    [f.message.id, note],
  )
  await assert.rejects(act('dismissDeferred', { id: f.message.id }), /reserved/)
  assert.equal(await act('task', f.request), task)
  assert.equal(f.starts.length, 0)
  await act('pause', { paused: false })
  assert.equal(f.owner().run.task, other)
  assert.equal(f.message.state, 'sent')
  assert.ok(!f.message.attempt)
  assert.match(groupText(f.starts[0].additionalContext, 'relayDeferred'), /Routine finding/)
  assert.doesNotMatch(JSON.stringify(f.starts[0]), /UNTRUSTED_RESULT|private\.ts|PEER_GOAL/)
  await f.finish()
  assert.equal(f.owner().run.task, task)
  checkContext(f.starts[1], f, true)
  assert.equal(f.message.state, 'received')
  assert.deepEqual(f.assigned.attempts[0].deferred, [f.message.id])
  assert.equal(f.message.attempt, f.assigned.attempts[0].id)
  f.acknowledge()
  assert.equal(f.message.state, 'acted')
  await act('interrupt', { worker, expectedTurnId: f.owner().run.turn })
  await f.finish('interrupted')
  await f.restart()
  await act('resume', { id: task })
  assert.equal(f.starts.length, 3)
  checkContext(f.starts[2], f, false)
  assert.equal(f.owner().chat.filter((row) => row.id === f.message.id).length, 1)
  assert.equal(f.message.state, 'acted')
  await f.finish()
})

test('cancelling before dispatch releases the handoff back to the ordinary deferred queue', async (t) => {
  const f = await fixture(t)
  await f.act('cancel', { id: f.task })
  await f.restart()
  assert.deepEqual(f.queue.held, [])
  assert.deepEqual(f.queue.ready, [f.message])
  await f.act('dismissDeferred', { id: f.message.id })
  assert.equal(f.queue.bytes, 0)
  assert.equal(f.starts.length, 0)
})

test('two identical handoffs for one recipient retain separate delivery IDs and receipts', async (t) => {
  const f = await fixture(t)
  const { kind, from, to, text, files, remaining } = f.message
  const next = await f.act('message', { kind, from, to, text, files, remaining, defer: true })
  const sibling = f.p.messages.find((m) => m.id === next)
  const { evidence, expectedHandoff } = reviewHandoff(f.p, sibling)
  const second = await f.act('task', { worker: to, title: f.request.title, evidence, expectedHandoff })
  assert.equal(f.queue.held.length, 2)
  await f.act('pause', { paused: false })
  checkContext(f.starts[0], f, true)
  assert.equal(sibling.state, 'sent')
  f.acknowledge()
  await f.finish()
  assert.equal(f.owner().run.task, second)
  checkContext(f.starts[1], { request: f.request, message: sibling }, true)
  assert.equal(sibling.state, 'received')
  assert.equal(f.message.state, 'acted')
  assert.notEqual(sibling.attempt, f.message.attempt)
  await f.finish()
})

async function loseConfirmation(f) {
  f.deferStart()
  await f.act('pause', { paused: false })
  checkContext(f.starts[0], f, true)
  assert.equal(f.message.state, 'sent')
  assert.equal(f.message.attempt, f.assigned.attempts[0].id)
  await f.restart()
  const delivery = f.p.issues.find((issue) => issue.message === f.message.id)
  assert.equal(delivery.kind, 'delivery')
  assert.ok(f.message.failed)
  return delivery
}

for (const answer of ['Resume', 'Dismiss']) {
  test(
    'lost handoff confirmation requires explicit review before task resume and delivery ' + answer,
    async (t) => {
      const f = await fixture(t)
      const delivery = await loseConfirmation(f)
      await f.act('resume', { id: f.task })
      assert.equal(f.starts.length, 1)
      await f.act('resolve', { id: delivery.id, answer })
      assert.equal(f.starts.length, 2)
      assert.equal(f.owner().run.task, f.task)
      checkContext(f.starts[1], f, answer === 'Resume')
      assert.equal(f.message.state, answer === 'Resume' ? 'received' : 'sent')
      assert.equal(!!f.message.dismissed, answer === 'Dismiss')
      await f.finish()
      await f.restart()
      assert.equal(f.starts.length, 2)
      assert.equal(f.p.issues.filter((issue) => !issue.closed).length, 0)
    },
  )
}

for (const cancelFirst of [true, false]) {
  const order = cancelFirst ? 'cancel then retry delivery' : 'retry delivery then cancel'
  test('lost handoff confirmation stays out of unrelated assignments on ' + order, async (t) => {
    const f = await fixture(t)
    const { act, worker, task } = f
    const other = await act('task', { worker, title: 'Unrelated work' })
    const delivery = await loseConfirmation(f)
    const retry = () => act('resolve', { id: delivery.id, answer: 'Resume' })
    const cancel = () => act('cancel', { id: task })
    await (cancelFirst ? cancel() : retry())
    assert.equal(f.starts.length, 1)
    await (cancelFirst ? retry() : cancel())
    assert.equal(f.assigned.status, 'cancelled')
    assert.equal(f.owner().run.task, other)
    assert.equal(f.starts.length, 2)
    assert.equal(f.p.tasks.find((row) => row.id === other).attempts[0].deferred, undefined)
    assert.doesNotMatch(JSON.stringify(f.starts[1]), /UNTRUSTED_RESULT|private\.ts|PEER_GOAL/)
    assert.equal(groupText(f.starts[1].additionalContext, 'relayDeferred'), '')
    assert.equal(f.message.state, 'sent')
    assert.deepEqual(f.queue.held, [f.message])
    await f.finish()
    await f.restart()
    assert.equal(f.starts.length, 2)
    assert.deepEqual(f.queue.held, [f.message])
    assert.deepEqual(f.queue.ready, [])
    assert.deepEqual(deferredFor(f.p, worker), [])
    assert.equal(
      f.owner().chat.some((row) => row.id === f.message.id),
      false,
    )

    if (cancelFirst) {
      await act('dismissDeferred', { id: f.message.id })
      assert.ok(f.message.dismissed)
      assert.equal(f.queue.bytes, 0)
      assert.equal(f.starts.length, 2)
    } else {
      const view = f.snapshot()
      const { evidence, expectedHandoff } = reviewHandoff(
        view,
        view.messages.find((m) => m.id === f.message.id),
      )
      const request = { worker, title: 'Verify the patch independently', evidence, expectedHandoff }
      const replacement = await act('task', request)
      assert.notEqual(replacement, task)
      assert.equal(f.owner().run.task, replacement)
      assert.equal(f.starts.length, 3)
      checkContext(f.starts[2], { message: f.message, request }, true)
      assert.equal(f.message.state, 'received')
      f.acknowledge()
      assert.equal(f.message.state, 'acted')
      await f.finish()
    }
    await f.restart()
    assert.equal(f.queue.bytes, 0)
    assert.equal(f.starts.length, cancelFirst ? 2 : 3)
    assert.equal(f.owner().chat.filter((row) => row.id === f.message.id).length, cancelFirst ? 0 : 1)
  })
}
