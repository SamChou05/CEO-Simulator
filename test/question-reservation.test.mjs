import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

async function fixture(t, submitted = false) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Questions', '/fixture', 'main')
  project.workers = ['A', 'B'].map((name) => ({ id: name, name, codex: name, chat: [] }))
  db.save(project)
  const starts = []
  const pending = Promise.withResolvers()
  let connecting = !submitted
  function boot() {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      if (method !== 'turn/start') return {}
      starts.push(params.threadId)
      return submitted && starts.length === 2 ? pending.promise : { turn: { id: id() } }
    }
    const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async (_, w) => {
      if (connecting && w.id === 'B') {
        connecting = false
        await pending.promise
      }
    }
    client.emit('ready')
    return c
  }
  let c = boot()
  const act = async (type, data) => {
    const result = await c.action({ type, project: project.id, key: id(), ...data })
    await flush()
    return result
  }
  await act('usageLimits', { concurrent: 2, turns: 2, peer: 1 })
  const source = await act('task', { worker: 'A', title: 'Ask B' })
  const root = 'task:' + source
  const [p] = c.projects
  const { message } = c.agent(p, p.workers[0], 'relay_send', { kind: 'question', to: 'B', text: 'Ready?' })
  await flush()
  return { db, c, pending, starts, source, message, root, p, act, restart: () => (c = boot()) }
}

test('thread closure releases a held question before a late bind rejection and leaves the next run alone', async (t) => {
  const { c, p, act, starts, pending, source, root, message, db } = await fixture(t)
  const [, b] = p.workers
  assert.ok(b.run.reservingQuestion)
  const other = await act('task', { worker: 'B', title: 'Unrelated' })
  await act('interrupt', { id: source, worker: 'A' })
  c.client.emit('event', { method: 'thread/closed', params: { threadId: 'B' } })
  await flush()
  assert.equal(b.run?.task, other)
  pending.reject(new Error('Late rejection from closed thread'))
  await flush()
  const [saved] = db.load()
  assert.deepEqual(starts, ['A', 'B'])
  assert.equal(saved.workers[1].run.task, other)
  assert.equal(saved.messages[0].id, message)
  assert.equal(saved.messages[0].attempt, undefined)
  assert.equal(saved.messages[0].attempts, undefined)
  assert.ok(!saved.issues.some((i) => i.message === message))
  assert.equal(saved.usage.roots[root].total, 1)
  assert.equal(saved.usage.roots['task:' + other].total, 1)
})

test('rejected interrupt releases the held question exactly once after a failed bind', async (t) => {
  const { c, p, act, starts, pending, source, root, message } = await fixture(t)
  const stop = Promise.withResolvers()
  const rpc = c.client.rpc
  c.client.rpc = (method, args) => (method === 'turn/interrupt' ? stop.promise : rpc(method, args))
  const interrupt = act('interrupt', { id: source, worker: 'A' })
  await flush()
  pending.reject(new Error('Question thread unavailable'))
  await flush()
  assert.deepEqual(starts, ['A'])
  assert.equal(p.messages[0].attempt, undefined)
  assert.equal(p.messages[0].attempts, undefined)
  assert.deepEqual(p.issues, [])
  stop.reject(new Error('Interrupt rejected'))
  await assert.rejects(interrupt, /Interrupt rejected/)
  await flush()
  assert.deepEqual(starts, ['A', 'B'])
  assert.equal(p.workers[1].run.delivery, message)
  assert.equal(p.messages[0].state, 'received')
  assert.deepEqual(p.usage.roots[root], { turns: 2, peer: 1, total: 2 })
})

test('a failed bind with no stop keeps the ordinary recipient decision', async (t) => {
  const { p, act, starts, pending, root, message } = await fixture(t)
  pending.reject(new Error('Question thread unavailable'))
  await flush()
  const issue = p.issues.find((i) => !i.closed && i.message === message)
  assert.equal(issue?.kind, 'failed')
  assert.equal(p.messages[0].failed, true)
  assert.deepEqual(starts, ['A'])
  assert.equal(p.usage.roots[root].total, 1)
  await act('resolve', { id: issue.id, answer: 'Resume' })
  assert.deepEqual(starts, ['A', 'B'])
  assert.equal(p.messages[0].state, 'received')
})

for (const stop of ['cancelled', 'unconfirmed']) {
  test('lost question acknowledgement keeps the submitted charge with sender stop ' + stop, async (t) => {
    const { db, c, p, pending, starts, source, message, root, act, restart } = await fixture(t, true)
    assert.deepEqual(starts, ['A', 'B'])
    assert.deepEqual(db.load()[0].usage.roots[root], { total: 2, turns: 2, peer: 1 })
    await act('cancel', { id: source })
    if (stop === 'cancelled') {
      const [a] = p.workers
      await c.finish(p, a, { id: a.run.turn, status: 'interrupted' })
      assert.equal(p.messages[0].dismissed, true)
    } else c.client.emit('event', { method: 'thread/closed', params: { threadId: 'A' } })
    pending.reject(new Error('Lost turn/start acknowledgement'))
    await flush()
    // A confirmed cancellation can dismiss a question whose submission is
    // uncertain. Its recipient still has a charged attempt to close and retain.
    const [recorded] = db.load()
    assert.equal(recorded.usage.workers['worker:B'].startedAt, undefined)
    assert.equal(recorded.messages[0].attempts[0].status, 'failed')
    const recovered = restart()
    const [saved] = recovered.projects
    const sender = saved.issues.find((i) => !i.closed && i.worker === 'A')
    const recipient = saved.issues.find((i) => !i.closed && i.message === message)
    assert.equal(recipient.worker, 'B')
    if (stop === 'cancelled') {
      await act('resolve', { id: recipient.id, answer: 'Resume' })
      assert.equal(saved.messages[0].dismissed, true)
      assert.deepEqual(starts, ['A', 'B'])
      assert.equal(saved.usage.roots[root].total, 2)
      return
    }
    assert.deepEqual(sender.stop.questions, [])
    assert.equal(saved.messages[0].failed, true)
    await act('resolve', { id: sender.id, answer: 'Dismiss' })
    await act('resolve', { id: recipient.id, answer: 'Resume' })
    assert.deepEqual(starts, ['A', 'B'])
    const wait = recovered.snapshot().projects[0].usage.waits[0]
    assert.deepEqual([wait.kind, wait.root, wait.message], ['turns', root, message])
    const renew = { root, total: 2, key: id() }
    await act('usageRenew', renew)
    await act('usageRenew', renew)
    assert.deepEqual(starts, ['A', 'B', 'B'])
    assert.equal(saved.messages[0].state, 'received')
    assert.deepEqual(saved.usage.roots[root], { total: 3, turns: 1, peer: 1 })
  })
}
