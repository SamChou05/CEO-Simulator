import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { questionSource } from '../server/message-source.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function fixture(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = makeProject('Harbor', '/fixture', 'main')
  project.paused = true
  project.workers = ['Bolt', 'Bea'].map((name) => ({ id: name, name, role: 'Developer', chat: [] }))
  store.save(project)
  const relay = new Coordinator(store, new EventEmitter())
  const p = relay.projects[0]
  const sender = p.workers[0]
  const start = (task) => {
    for (const t of p.tasks) t.status = 'completed'
    p.tasks.push({ id: task, worker: sender.id, title: task, deps: [], status: 'working', at: Date.now() })
    sender.run = { key: id(), task, turn: id() }
    relay.save(p)
  }
  const source = () => questionSource(relay.snapshot().projects[0], sender.id)
  const ask = (expectedSource, key = id()) =>
    relay.action({
      project: p.id,
      type: 'message',
      key,
      from: sender.id,
      to: 'Bea',
      kind: 'question',
      text: 'Can a login link be reused?',
      expectedSource,
    })
  return { p, store, source, ask, start, sender, relay }
}

test('a stale peer question never links to the next task or spends delivery capacity', async (t) => {
  const { p, store, source, ask, start, sender } = fixture(t)
  const idle = source()
  assert.deepEqual(idle, { project: p.id, worker: 'Bolt', task: null, run: null, turn: null })
  start('sign-in')
  const original = source()
  assert.equal(original.task, 'sign-in')
  const key = id()
  start('archive')
  const before = structuredClone(p)
  for (const stale of [
    idle,
    original,
    undefined,
    null,
    {},
    { ...source(), worker: 'Bea' },
    { ...source(), project: 'Atlas' },
    { ...source(), task: 'sign-in' },
    { ...source(), turn: original.turn },
    { ...source(), run: original.run },
  ]) {
    await assert.rejects(ask(stale, key), /sender.s assignment or turn changed/)
    assert.deepEqual(p, before)
  }
  assert.deepEqual(store.load()[0].messages, [])
  assert.deepEqual(store.history(p), [])
  // A run that has started but does not yet have a turn ID cannot be
  // mistaken for idle, nor for a reviewed question on its eventual turn.
  delete sender.run.turn
  const pending = source()
  assert.equal(pending.task, null)
  await assert.rejects(ask(idle, key), /assignment or turn changed/)
  sender.run.turn = id()
  await assert.rejects(ask(pending, key), /assignment or turn changed/)
  assert.equal(await ask(source(), key), key)
  assert.equal(p.messages.length, 1)
  assert.equal(p.messages[0].task, 'archive')
  assert.equal(p.messages[0].usageRoot, 'task:archive')
})

test('an accepted question can be retried after a turn change and coordinator restart', async (t) => {
  const { p, store, source, ask, start, relay } = fixture(t)
  start('sign-in')
  const captured = source()
  const key = id()
  const result = await Promise.all([ask(captured, key), ask(captured, key)])
  assert.deepEqual(result, [key, key])
  start('archive')
  assert.equal(await ask(captured, key), key)
  const reopened = new Coordinator(store, relay.client)
  assert.equal(
    await reopened.action({
      project: p.id,
      type: 'message',
      key,
      from: 'Bolt',
      to: 'Bea',
      kind: 'question',
      text: 'Can a login link be reused?',
      expectedSource: captured,
    }),
    key,
  )
  const messages = reopened.projects[0].messages
  assert.equal(messages.length, 1)
  assert.equal(messages[0].task, 'sign-in')
  assert.equal(messages[0].usageRoot, 'task:sign-in')
})

test('idle questions stay unassigned and a demo still checks the active task', async (t) => {
  const { p, ask, source, start, sender } = fixture(t)
  await ask(source())
  assert.equal(p.messages[0].task, undefined)
  p.demo = true
  start('sign-in')
  delete sender.run
  const demo = source()
  assert.equal(demo.task, 'sign-in')
  start('archive')
  delete sender.run
  await assert.rejects(ask(demo), /assignment or turn changed/)
  assert.equal(p.messages.length, 1)
})
