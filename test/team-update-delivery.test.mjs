import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

const text = '  <relayBody>Update Ω 🧭</relayBody>\nFollow up.\t'
const deferred = (turn) => JSON.parse(groupText(turn.additionalContext, 'relayDeferred') || '[]')

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Updates', '/fixture', 'main')
  const roster = ['Web', 'API', 'QA'].map((name) => ({ id: name, name, role: name + ' owner' }))
  project.workers = roster.map((w) => ({ ...w, codex: w.id, chat: [] }))
  db.save(project)
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  const starts = [],
    steers = []
  client.rpc = async (method, args) => {
    if (method === 'turn/steer') steers.push(args)
    if (method !== 'turn/start') return {}
    starts.push(args)
    return client.start?.promise ?? { turn: { id: id() } }
  }
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => client.bind?.promise
  const p = c.projects[0]
  const act = async (type, data) => {
    const result = await c.action({ type, project: p.id, key: id(), ...data })
    await flush()
    return result
  }
  const assign = (worker) => act('task', { worker, title: 'Check ' + worker })
  const finish = async (w) => {
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  return { c, p, db, client, roster, act, assign, finish, starts, steers }
}

test('an update waits for each next assignment without steering, waking or charging its recipients', async (t) => {
  const { c, p, roster, act, assign, finish, starts, steers } = fixture(t)
  const [web] = p.workers
  await assign('Web')
  await act('pauseWorker', { worker: 'API', paused: true, expectedRevision: 0 })
  const older = await act('message', { to: 'Web', kind: 'message', text: 'Earlier', defer: true })
  const before = structuredClone(p.usage)
  const pump = t.mock.method(c, 'pump')
  const first = await act('sendUpdate', { recipients: roster, text })
  assert.equal(pump.mock.callCount(), 0)
  assert.deepEqual(
    starts.map((s) => s.threadId),
    ['Web'],
  )
  assert.deepEqual(steers, [])
  assert.deepEqual(p.usage, before)
  const [active, paused, idle] = roster.map((w) => p.messages.find((m) => m.to === w.id && m.id !== older))
  assert.equal(first, active.id)
  assert.ok(active.updateId)
  assert.equal(new Set([active.id, paused.id, idle.id]).size, 3)
  for (const m of [active, paused, idle]) {
    assert.equal(m.updateId, active.updateId)
    assert.equal(m.usageRoot, 'message:' + m.id)
    assert.equal(m.text, text)
    assert.equal(m.state, 'sent')
    assert.equal(m.attempt, undefined)
  }

  await act('dismissDeferred', { id: idle.id })
  await assign('QA')
  assert.deepEqual(deferred(starts.at(-1)), [])
  assert.equal(idle.dismissed, true)
  await assign('API')
  assert.equal(starts.length, 2)
  await finish(web)
  const task = await assign('Web')
  const turn = starts.at(-1)
  assert.equal(turn.input[0].text, 'Check Web')
  assert.doesNotMatch(groupText(turn.additionalContext), /Update Ω/)
  assert.deepEqual(
    deferred(turn).map((m) => [m.id, m.text]),
    [
      [older, 'Earlier'],
      [active.id, text],
    ],
  )
  const attempt = p.tasks.find((x) => x.id === task).attempts[0]
  assert.deepEqual(attempt.deferred, [older, active.id])
  assert.equal(active.state, 'received')
  assert.equal(paused.state, 'sent')
  await act('pauseWorker', { worker: 'API', paused: false, expectedRevision: 1 })
  assert.deepEqual(deferred(starts.at(-1)), [{ id: paused.id, kind: 'message', from: 'You', text }])
  assert.equal(paused.state, 'received')
  assert.deepEqual(
    starts.map((s) => s.threadId),
    ['Web', 'QA', 'Web', 'API'],
  )
  assert.equal(Object.keys(p.usage.roots).length, 4)
  for (const task of p.tasks)
    assert.deepEqual(p.usage.roots['task:' + task.id], { turns: 1, peer: 0, total: 1 })
})

test('an update can join a binding assignment but never one already submitted', async (t) => {
  const { p, db, client, roster, act, assign, finish, starts, steers } = fixture(t)
  const bind = (client.bind = Promise.withResolvers())
  const reply = (client.start = Promise.withResolvers())
  await assign('Web')
  const first = await act('sendUpdate', { recipients: roster, text })
  assert.deepEqual(starts, [])
  bind.resolve()
  await flush()
  assert.deepEqual(
    deferred(starts[0]).map((m) => m.id),
    [first],
  )
  assert.ok(db.load()[0].messages.find((m) => m.id === first).attempt)
  await assert.rejects(act('dismissDeferred', { id: first }), /no longer/)
  const second = await act('sendUpdate', { recipients: roster, text: 'Later' })
  reply.resolve({ turn: { id: id() } })
  delete client.start
  await flush()
  assert.equal(p.messages.find((m) => m.id === second).state, 'sent')
  await finish(p.workers[0])
  await assign('Web')
  assert.deepEqual(
    deferred(starts[1]).map((m) => m.id),
    [second],
  )
  assert.equal(starts.length, 2)
  assert.deepEqual(steers, [])
})
