import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { requestDigest } from '../server/request-digest.mjs'
import { messagePairs } from '../server/message-pairs.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const question = 'PRIVATE_QUESTION'
const answer = 'PRIVATE_ANSWER'
const secret = /PRIVATE_QUESTION|PRIVATE_ANSWER/

async function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Release', '/fixture', 'main')
  seed.workers = ['A', 'B', 'C'].map((id) => ({ id, name: id, codex: id, chat: [], queuePaused: id === 'C' }))
  db.save(seed)
  const starts = []
  let c
  function restart() {
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method, params) {
        if (method === 'thread/name/set') return {}
        assert.equal(method, 'turn/start')
        starts.push(params)
        return { turn: { id: id() } }
      },
    })
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {}
    client.emit('ready')
  }
  restart()
  const view = () => c.snapshot().projects[0]
  const saved = () => db.load()[0]
  const act = async (type, fields) => {
    const result = await c.action({ type, key: id(), project: seed.id, ...fields })
    await flush()
    return result
  }
  const pause = (worker, paused, expectedRevision = 0) =>
    act('pauseWorker', { worker, paused, expectedRevision })
  const task = await act('task', { worker: 'A', title: 'Publish guide' })
  const [p] = c.projects
  const [a, b] = p.workers
  const { message: ask } = c.agent(p, a, 'relay_send', { kind: 'question', to: 'B', text: question })
  await c.finish(p, a, { id: a.run.turn, status: 'completed' })
  await flush()
  await pause('A', true)
  const { message: reply } = c.agent(p, b, 'relay_send', {
    kind: 'message',
    to: 'A',
    replyTo: ask,
    text: answer,
  })
  await c.finish(p, b, { id: b.run.turn, status: 'completed' })
  await flush()
  assert.deepEqual(
    saved().messages.map((m) => [m.id, m.state, m.resume]),
    [
      [reply, 'sent', task],
      [ask, 'acted', undefined],
    ],
  )
  restart()
  const current = () => view().tasks.find((row) => row.id === task)
  const move = (type) => {
    const row = current()
    return {
      key: id(),
      id: task,
      worker: 'C',
      expectedAssignmentVersion: row.assignmentVersion,
      expectedOwner: view().workers.find((w) => w.id === 'C').missionVersion,
      ...(type === 'editTask'
        ? { title: 'Publish revised guide' }
        : { expectedWorker: 'A', expectedStatus: row.status, expectedTurnId: null }),
    }
  }
  async function reject(type, fields) {
    const before = saved()
    const live = structuredClone(c.projects[0])
    await assert.rejects(act(type, fields), (error) => {
      assert.doesNotMatch(error.message, secret)
      return true
    })
    assert.deepEqual(saved(), before)
    assert.deepEqual(c.projects[0], live)
  }
  return { act, move, reject, pause, saved, current, starts, task, reply, ask, restart, db }
}

for (const type of ['reassign', 'editTask']) {
  test(
    type + ' cannot silently discard a queued reply, including after restart and request replay',
    async (t) => {
      const f = await fixture(t)
      const request = f.move(type)
      await f.reject(type, request)
      const version = f.current().pendingReplyVersion
      assert.match(version, /^[0-9a-f]{64}$/)
      const foreign = (await fixture(t)).current().pendingReplyVersion
      assert.notEqual(version, foreign)
      for (const expectedReplyDismissal of [null, true, { text: answer }, 'a'.repeat(64), foreign])
        await f.reject(type, { ...request, expectedReplyDismissal })
      const confirmed = { ...request, expectedReplyDismissal: version }
      await f.reject(type, { ...confirmed, pendingReplyVersion: version })
      await f.reject(type, { ...confirmed, expectedOwner: undefined })
      await f.reject(type, { ...confirmed, expectedAssignmentVersion: undefined })
      // A failed save must not dismiss the answer or consume the request key.
      f.db.db.exec(
        "CREATE TEMP TRIGGER fail BEFORE INSERT ON history BEGIN SELECT RAISE(ABORT,'disk full'); END;",
      )
      await f.reject(type, confirmed)
      f.db.db.exec('DROP TRIGGER fail')
      assert.equal(await f.act(type, confirmed), f.task)
      const saved = f.saved()
      const [reply, ask] = saved.messages
      assert.equal(saved.messages.length, 2)
      assert.equal(messagePairs(saved)(ask).reply, reply)
      assert.deepEqual([ask.id, ask.text, ask.result, ask.state], [f.ask, question, answer, 'acted'])
      assert.deepEqual(
        [reply.id, reply.to, reply.text, reply.resume, reply.state, reply.dismissed],
        [f.reply, 'A', answer, f.task, 'sent', true],
      )
      assert.equal(f.current().worker, 'C')
      assert.equal(f.current().pendingReplyVersion, undefined)
      assert.doesNotMatch(
        JSON.stringify([saved.calls['action:' + confirmed.key], saved.tasks, saved.events[0]]),
        secret,
      )
      f.restart()
      assert.equal(await f.act(type, confirmed), f.task)
      await f.reject(type, request)
      await f.reject(type, { ...confirmed, expectedReplyDismissal: 'b'.repeat(64) })
      await f.pause('A', false, 1)
      assert.equal(f.starts.length, 2)
      await f.pause('C', false)
      assert.equal(await f.act(type, confirmed), f.task)
      assert.deepEqual(
        f.starts.map((s) => s.threadId),
        ['A', 'B', 'C'],
      )
      assert.doesNotMatch(JSON.stringify(f.starts[2]), secret)
      assert.deepEqual(
        f.current().attempts.map((a) => a.worker),
        ['A', 'C'],
      )
      assert.equal(f.saved().messages[0].dismissed, true)
    },
  )
}

test('a previous server ignoring the confirmation cannot prove that dismissal was reviewed', async (t) => {
  const f = await fixture(t)
  const original = f.saved()
  for (const type of ['reassign', 'editTask']) {
    const fields = { ...f.move(type), expectedReplyDismissal: f.current().pendingReplyVersion }
    const request = { type, project: original.id, ...fields }
    const copy = structuredClone(original)
    copy.calls['action:' + fields.key] = { result: f.task, actionRequest: requestDigest(request) }
    f.db.save(copy)
    f.restart()
    await f.reject(type, fields)
  }
})

test('a review cannot authorize a changed, additional, replaced or removed delivery', async (t) => {
  const f = await fixture(t)
  const original = f.saved()
  // Replay the same review against independently advanced SQLite snapshots.
  const expectedReplyDismissal = f.current().pendingReplyVersion
  assert.ok(expectedReplyDismissal)
  for (const change of [
    ([reply, ask]) => {
      reply.text = ask.result = answer + ' revised'
    },
    ([, ask]) => (ask.text = question + ' revised'),
    ([reply]) => (reply.failed = true),
    ([reply]) => (reply.id = id()),
    (messages) => {
      const ask = { ...messages[1], id: id() }
      messages.unshift({ ...messages[0], id: id(), replyTo: ask.id }, ask)
    },
    ([reply]) => (reply.dismissed = true),
    (messages) => messages.shift(),
  ]) {
    const copy = structuredClone(original)
    change(copy.messages)
    f.db.save(copy)
    f.restart()
    assert.notEqual(f.current().pendingReplyVersion, expectedReplyDismissal, String(change))
    for (const type of ['reassign', 'editTask'])
      await f.reject(type, { ...f.move(type), expectedReplyDismissal })
  }
  assert.equal(f.starts.length, 2)
})

test('same-owner edits and unrelated queue changes preserve the pending reply and ordinary moves', async (t) => {
  const f = await fixture(t)
  await f.act('editTask', { worker: 'A', id: f.task, title: 'Correct spelling' })
  const expectedReplyDismissal = f.current().pendingReplyVersion
  assert.ok(expectedReplyDismissal)
  const other = await f.act('task', { worker: 'A', title: 'Other work' })
  await f.reject('reassign', { id: other, worker: 'C', expectedReplyDismissal })
  await f.act('reassign', { id: other, worker: 'C' })
  assert.equal(f.current().pendingReplyVersion, expectedReplyDismissal)
  assert.ok(!f.saved().messages[0].dismissed)
  await f.pause('A', false, 1)
  assert.equal(f.current().pendingReplyVersion, undefined)
  assert.equal(f.saved().messages[0].state, 'received')
  assert.match(f.starts[2].input[0].text, /PRIVATE_ANSWER/)
  assert.equal(f.starts.length, 3)
})
