import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

const owner = (task, attempt) => ({
  task,
  attempt: attempt.id,
  turn: attempt.turn,
  accountId: attempt.accountId ?? 'default',
})

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lookup-owner-'))
  const file = join(dir, 'db.sqlite')
  const db = new Store(file)
  t.after(() => {
    if (db.db.isOpen) db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const seed = makeProject('Tests', dir, 'main')
  seed.workers = ['A', 'B'].map((id) => ({ id, name: id, chat: [], codex: id }))
  seed.notes.push({ id: 'note', text: 'Shipping deadline', at: 1, decision: true })
  db.save(seed)
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  const answers = []
  client.answer = (_, reply) => answers.push(reply)
  client.send = (packet) => answers.push(packet.error)
  client.rpc = async (method) => (method === 'turn/start' ? { turn: { id: id() } } : {})
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  const [p] = c.projects
  const act = async (type, args) => {
    const key = await c.action({ type, project: p.id, key: id(), ...args })
    await flush()
    return key
  }
  const finish = async (w, status = 'completed') => {
    await c.finish(p, w, { id: w.run.turn, status })
    await flush()
  }
  const lookup = (w, turnId = w.run.turn) =>
    client.emit('request', {
      id: id(),
      method: 'item/tool/call',
      params: {
        threadId: w.codex,
        turnId,
        callId: id(),
        tool: 'relay_lookup',
        arguments: { query: 'SHIPPING' },
      },
    })
  const events = () =>
    db
      .history(p)
      .filter((e) => e.kind === 'lookup')
      .reverse()
  const assign = () => act('task', { worker: 'A', title: 'Pack order' })
  return { db, file, p, c, client, answers, act, finish, lookup, events, assign }
}

test('a buffered lookup, retry and reassignment retain their own task attempts on disk', async (t) => {
  const { db, file, p, client, answers, act, finish, lookup, events, assign } = fixture(t)
  const [a, b] = p.workers
  const rpc = client.rpc
  client.rpc = async (...args) => {
    const response = await rpc(...args)
    if (response.turn) {
      lookup(a, response.turn.id)
      assert.equal(answers.length, 0)
      client.rpc = rpc
    }
    return response
  }
  const task = await assign()
  const first = a.run.turn
  assert.equal(answers[0].success, true)
  await finish(a, 'failed')
  await act('resume', { id: task })
  lookup(a, first)
  assert.match(answers[1].message, /active turn/)
  lookup(a)
  await finish(a, 'interrupted')
  await act('reassign', { id: task, worker: b.id })
  lookup(b)
  await finish(b)
  assert.equal(p.tasks[0].worker, b.id)
  const reads = events()
  assert.equal(reads.length, 3)
  assert.deepEqual(
    reads.map((e) => [e.worker, e.lookupOwner]),
    p.tasks[0].attempts.map((attempt) => [attempt.worker, owner(task, attempt)]),
  )
  assert.ok(reads.every((e) => e.ref === 'note' && e.lookup.project === p.id))
  assert.doesNotMatch(JSON.stringify([reads, db.load()]), /SHIPPING/)
  assert.deepEqual(answers[2], answers[0])
  assert.deepEqual(answers[3], answers[0])
  db.close()
  const reopened = new Store(file)
  try {
    const [saved] = reopened.load()
    assert.deepEqual(saved.events.filter((e) => e.kind === 'lookup').reverse(), reads)
    assert.deepEqual(
      reopened
        .history(saved)
        .filter((e) => e.kind === 'lookup')
        .reverse(),
      reads,
    )
  } finally {
    reopened.close()
  }
})

test('a standalone question has no task attribution and a resumed task gets its own attempt', async (t) => {
  const { p, c, finish, lookup, events, assign } = fixture(t)
  const [a, b] = p.workers
  const task = await assign()
  const { message } = c.agent(p, a, 'relay_send', { to: b.id, kind: 'question', text: 'When?' })
  await finish(a)
  assert.equal(p.messages[0].task, task)
  assert.equal(b.run.delivery, message)
  lookup(b)
  c.agent(p, b, 'relay_send', { to: a.id, kind: 'message', replyTo: message, text: 'Tomorrow' })
  await finish(b)
  assert.ok(a.run.delivery)
  lookup(a)
  const [standalone, resumed] = events()
  assert.equal(standalone.worker, b.id)
  assert.ok(!Object.hasOwn(standalone, 'lookupOwner'))
  assert.deepEqual(resumed.lookupOwner, owner(task, p.tasks[0].attempts[1]))
})

test('missing, stale and conflicting identities omit attribution without losing the receipt', async (t) => {
  const { p, client, lookup, events, assign } = fixture(t)
  const [a, b] = p.workers
  await assign()
  const [task] = p.tasks
  const [attempt] = task.attempts
  function unlinked() {
    const n = events().length
    lookup(a)
    const reads = events()
    assert.equal(reads.length, n + 1)
    assert.ok(!Object.hasOwn(reads.at(-1), 'lookupOwner'))
    assert.equal(reads.at(-1).lookup.entries[0].id, 'note')
  }
  p.workers.push({ ...b, codex: a.codex, id: 'duplicate-thread' })
  unlinked()
  p.workers.pop()
  p.workers.push({ ...a, codex: 'duplicate-id' })
  unlinked()
  p.workers.pop()
  p.tasks.push({ ...task, attempts: [] })
  unlinked()
  p.tasks.pop()
  p.messages.push({ id: 'other', attempts: [{ ...attempt, turn: 'different' }] })
  unlinked()
  p.messages.pop()
  task.attempts.unshift({ ...attempt, id: 'older', worker: b.id })
  unlinked()
  b.accountId = 'other'
  unlinked()
  task.attempts[0].accountId = b.accountId
  lookup(a)
  assert.deepEqual(events().at(-1).lookupOwner, owner(task.id, attempt))
  task.attempts.shift()
  // A binding inconsistent with the transport is rejected before the tool runs.
  const count = events().length
  a.accountId = attempt.accountId = 'mismatched'
  lookup(a)
  await flush()
  assert.equal(events().length, count)
  delete a.accountId
  delete attempt.accountId
  for (const change of [
    { turn: 'stale' },
    { worker: b.id },
    { id: 'wrong' },
    { accountId: 'other' },
    { status: 'completed' },
  ]) {
    task.attempts[0] = { ...attempt, ...change }
    unlinked()
  }
  task.attempts[0] = attempt
  client.answer = () => {
    a.run = { ...a.run }
  }
  unlinked()
})
