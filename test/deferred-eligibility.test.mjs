import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { checkDeferred, deferredFor, deferredQueue, dismissDeferred } from '../server/deferred-messages.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

const finding = (id, fields) => ({
  id,
  to: 'B',
  from: 'A',
  text: 'x',
  at: 1,
  defer: true,
  state: 'sent',
  kind: 'message',
  ...fields,
})

test('invalid IDs stay held and cannot select a record for dismissal', () => {
  const invalid = [undefined, null, false, 123, {}, '', ' ', 'two words', 'a\0b', 'a\x7f', 'x'.repeat(257)]
  for (const key of invalid) {
    const row = finding(key)
    const p = { messages: [row] }
    assert.deepEqual(deferredFor(p, 'B'), [])
    assert.deepEqual(deferredQueue(p, 'B').held, [row])
    assert.throws(() => dismissDeferred(p, key), /invalid deferred message ID/)
    assert.equal(row.dismissed, undefined)
  }
  const valid = finding('x'.repeat(256))
  const p = { messages: [valid] }
  assert.deepEqual(deferredFor(p, 'B'), [valid])
  assert.equal(dismissDeferred(p, valid.id), valid)
})

test('a duplicate anywhere in the project holds both copies in either order', () => {
  const row = finding('same')
  for (const other of [
    finding('same'),
    finding('same', { to: 'C' }),
    finding('same', { to: 'C', state: 'acted', defer: false }),
    finding('same', { dismissed: true }),
  ]) {
    for (const messages of [
      [row, other],
      [other, row],
    ]) {
      const p = { messages }
      assert.deepEqual(deferredFor(p, 'B'), [])
      assert.deepEqual(deferredFor(p, 'C'), [])
      assert.throws(() => dismissDeferred(p, row.id), /Duplicate message ID/)
      assert.equal(row.dismissed, undefined)
    }
  }
})

test('ambiguous rows consume capacity but withdrawals without dismissal do not', () => {
  const withdrawn = finding('gone', { withdrawnAt: 0, text: '💡' })
  const held = [finding('same'), finding('same')]
  const messages = [withdrawn, ...held, ...Array.from({ length: 5 }, (_, i) => finding('row' + i))]
  const p = { messages }
  const queue = deferredQueue(p, 'B')
  assert.deepEqual(queue.held, held)
  assert.equal(queue.ready.length, 5)
  assert.equal(queue.bytes, 7)
  assert.throws(() => dismissDeferred(p, 'gone'), /no longer waiting/)
  const next = finding('next')
  checkDeferred(p, 'B', next)
  messages.unshift(next)
  assert.throws(
    () => checkDeferred(p, 'B', finding('extra')),
    /8 deferred messages.*duplicate IDs are on hold/,
  )
})

test('dispatch from SQLite attaches only unique pending findings, once, in original send order', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Eligibility', '/fixture', 'main')
  project.workers = ['A', 'B', 'C'].map((name) => ({ id: name, name, codex: name, chat: [] }))
  project.messages = [
    finding('new'),
    finding('collision', { text: 'AMBIGUOUS' }),
    finding('withdrawn', { withdrawnAt: 42, text: 'WITHDRAWN' }),
    finding(undefined, { text: 'NO_ID' }),
    finding('old'),
    finding('collision', { to: 'C', state: 'received', defer: false }),
  ]
  db.save(project)
  const starts = []
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.rpc = async (method, args) => {
    if (method !== 'turn/start') return {}
    starts.push(args)
    return { turn: { id: id() } }
  }
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async () => {}
  const [p] = c.projects
  client.emit('ready')
  const act = (type, fields) => c.action({ project: p.id, key: id(), type, ...fields })
  await assert.rejects(
    act('message', { key: 'bad key', kind: 'message', to: 'B', text: 'Hello', defer: true }),
    /Invalid deferred message ID/,
  )
  await assert.rejects(act('dismissDeferred', { id: 'collision' }), /Duplicate message ID/)
  for (const title of ['First', 'Second']) await act('task', { worker: 'B', title })
  await flush()
  const worker = p.workers[1]
  await c.finish(p, worker, { id: worker.run.turn, status: 'completed' })
  await flush()
  assert.equal(starts.length, 2)
  const first = JSON.parse(groupText(starts[0].additionalContext, 'relayDeferred'))
  assert.deepEqual(
    first.map((m) => m.id),
    ['old', 'new'],
  )
  assert.equal(groupText(starts[1].additionalContext, 'relayDeferred'), '')
  assert.doesNotMatch(JSON.stringify(starts), /AMBIGUOUS|WITHDRAWN|NO_ID/)
  const [saved] = db.load()
  assert.deepEqual(
    saved.tasks.map((t) => t.attempts[0].deferred),
    [['old', 'new'], undefined],
  )
  assert.deepEqual(
    saved.messages.filter((m) => m.attempt).map((m) => m.id),
    ['new', 'old'],
  )
})
