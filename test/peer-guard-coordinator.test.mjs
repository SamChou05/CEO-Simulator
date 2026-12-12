import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

// Exercise actual Relay tool calls, steering, persisted queue recovery, and
// application actions. Only the transport and checkout are synthetic.
function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Peers', '/fixture', 'main')
  project.workers = ['A', 'B', 'C'].map((name) => ({ name, id: name, codex: name, chat: [] }))
  db.save(project)
  const starts = []
  const steers = []
  let c, p, client
  const restart = async () => {
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, args) => {
      if (method === 'turn/start') {
        starts.push(args.threadId)
        return { turn: { id: id() } }
      }
      if (method === 'turn/steer') {
        steers.push(args)
        return client.pendingSteer?.promise
      }
      return {}
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {}
    p = c.projects[0]
    client.emit('ready')
    await flush()
  }
  const worker = (key) => p.workers.find((w) => w.id === key)
  const act = async (type, args) => {
    const result = await c.action({ type, project: project.id, key: id(), ...args })
    await flush()
    return result
  }
  const start = async (...names) => {
    for (const name of names) await act('task', { title: 'Build ' + name, worker: name })
  }
  const send = async (from = 'A', to = 'B', args = {}) => {
    const params = {
      threadId: from,
      turnId: worker(from).run.turn,
      callId: id(),
      tool: 'relay_send',
      arguments: { to, kind: 'message', text: 'Finding ' + p.messages.length, ...args },
    }
    let output
    client.answer = (_, reply) => (output = reply)
    client.emit('request', { id: id(), method: 'item/tool/call', params })
    assert.equal(output?.success, true, JSON.stringify(output))
    await flush()
    return p.messages.find((m) => m.id === JSON.parse(output.contentItems[0].text).message)
  }
  const finish = async (name, status = 'completed') => {
    const w = worker(name)
    await c.finish(p, w, { id: w.run.turn, status })
    await flush()
  }
  const burst = async (count = 6) => {
    for (let i = 0; i < count; i++) await (i % 2 ? send('B', 'A') : send())
  }
  const view = () => c.snapshot().projects[0]
  const alerts = () => view().issues.filter((i) => i.kind === 'exchange')
  const resolve = (issue, answer, extra) =>
    act('resolve', { id: issue.id, deliveries: issue.deliveries, answer, ...extra })
  return {
    start,
    restart,
    send,
    finish,
    burst,
    view,
    alerts,
    resolve,
    worker,
    act,
    starts,
    steers,
    get p() {
      return p
    },
    get client() {
      return client
    },
    db,
    history: () => db.history(p),
  }
}

test('one exchange alert keeps messages pending, allows intervention and routes an answer to its original assignment', async (t) => {
  const f = fixture(t)
  await f.restart()
  await f.start('A', 'B', 'C')
  const question = await f.send('A', 'B', { kind: 'question', text: 'Which field?' })
  await f.burst(5)
  const held = await f.send()
  const opposite = await f.send('B', 'A')
  assert.equal(f.steers.length, 6)
  assert.equal(held.state, 'sent')
  assert.equal(opposite.attempt, undefined)
  const [alert] = f.alerts()
  assert.deepEqual(alert.deliveries, [held.id, opposite.id])
  assert.equal(f.alerts().length, 1)
  assert.deepEqual(f.p.issues, [])
  assert.equal(f.view().peerGuards, undefined)
  assert.equal(f.view().peerGuardSequence, undefined)
  await f.act('chat', { worker: 'B', text: 'Stop sending confirmations.' })
  const manual = await f.act('message', { from: 'A', to: 'B', kind: 'message', text: 'Manual follow-up' })
  assert.equal(f.p.messages.find((m) => m.id === manual).state, 'received')
  assert.equal((await f.send('C', 'B')).state, 'received')
  assert.equal(f.steers.length, 9)
  const answer = await f.send('B', 'A', { replyTo: question.id, text: 'displayName' })
  assert.equal(question.state, 'acted')
  await f.finish('A')
  assert.equal(f.worker('A').run.delivery, answer.id)
  assert.equal(f.worker('A').run.task, question.task)
  assert.equal(answer.state, 'received')
  assert.deepEqual(f.alerts(), [alert])
})

test('approval is tied to the exact pending set, even with a new message under the same alert ID', async (t) => {
  const f = fixture(t)
  await f.restart()
  await f.start('A', 'B')
  await f.burst()
  const first = await f.send()
  const [stale] = f.alerts()
  const second = await f.send('B', 'A')
  const [current] = f.alerts()
  assert.equal(stale.id, current.id)
  for (const deliveries of [
    undefined,
    [],
    stale.deliveries,
    [first.id, first.id],
    [first.id, 'other'],
    [first.id, second.id, first.id],
  ]) {
    await assert.rejects(f.resolve(current, 'Stop exchange', { deliveries }), /exchange changed/)
    await assert.rejects(f.resolve(current, 'Allow 6 more', { deliveries }), /exchange changed/)
  }
  assert.equal(f.steers.length, 6)
  assert.deepEqual(f.alerts(), [current])
  const replay = { key: id(), deliveries: [second.id, first.id] }
  await Promise.all([f.resolve(current, 'Allow 6 more', replay), f.resolve(current, 'Allow 6 more', replay)])
  assert.equal(f.steers.length, 8)
  assert.equal(first.state, 'received')
  assert.equal(second.state, 'received')
  assert.deepEqual(f.alerts(), [])
  await f.burst(4)
  const held = await f.send()
  assert.equal(f.steers.length, 12)
  assert.notEqual(f.alerts()[0].id, current.id)
  await assert.rejects(f.resolve(current, 'Allow 6 more'))
  await f.resolve(current, 'Allow 6 more', replay)
  assert.equal(held.state, 'sent')
  assert.equal(f.history().filter((e) => e.ref === first.id && e.text.startsWith('Allowed')).length, 1)
})

test('stopping a held question never automatically restarts its waiting assignment', async (t) => {
  const f = fixture(t)
  await f.restart()
  await f.start('A', 'B')
  await f.burst()
  const held = await f.send('A', 'B', { kind: 'question' })
  await f.finish('A')
  assert.equal(f.p.tasks[0].status, 'waiting')
  const turn = f.worker('B').run.turn
  await f.resolve(f.alerts()[0], 'Stop exchange')
  assert.equal(f.worker('B').run.turn, turn)
  assert.equal(f.p.tasks[0].status, 'interrupted')
  assert.ok(held.dismissed)
  assert.equal(held.state, 'sent')
  assert.equal(held.attempt, undefined)
  assert.deepEqual(f.alerts(), [])
  await f.finish('B')
  await f.restart()
  assert.deepEqual(f.starts, ['A', 'B'])
  assert.equal(f.p.tasks[0].status, 'interrupted')
  assert.ok(f.history().some((e) => e.ref === held.id && e.text.startsWith('Stopped')))
  await f.act('resume', { id: f.p.tasks[0].id })
  assert.deepEqual(f.starts, ['A', 'B', 'A'])
})

test('an unresolved hold survives both turns ending, another assignment and two restarts', async (t) => {
  const f = fixture(t)
  await f.restart()
  await f.start('A', 'B')
  await f.burst()
  const held = await f.send()
  const [alert] = f.alerts()
  await f.finish('A')
  await f.finish('B')
  await f.restart()
  await f.start('B')
  assert.equal(f.worker('B').run.delivery, undefined)
  await f.finish('B')
  await f.restart()
  assert.deepEqual(f.alerts(), [alert])
  assert.deepEqual(f.starts, ['A', 'B', 'B'])
  await f.resolve(alert, 'Allow 6 more')
  assert.equal(f.worker('B').run.delivery, held.id)
  assert.equal(f.p.messages[0].state, 'received')
  await f.finish('B')
  await f.restart()
  assert.deepEqual(f.starts, ['A', 'B', 'B', 'B'])
  assert.equal(f.worker('B').chat.filter((m) => m.id === held.id).length, 1)
})

test('a new hold discovered behind an in-flight steer immediately releases another sender behind it', async (t) => {
  const f = fixture(t)
  await f.restart()
  await f.start('A', 'B', 'C')
  await f.burst(5)
  const gate = (f.client.pendingSteer = Promise.withResolvers())
  const sixth = await f.send()
  const seventh = await f.send()
  const other = await f.send('C', 'B')
  assert.equal(f.steers.length, 6)
  assert.equal(sixth.state, 'sent')
  assert.equal(other.state, 'sent')
  gate.resolve()
  await flush()
  assert.equal(f.steers.length, 7)
  assert.equal(other.state, 'received')
  assert.equal(sixth.state, 'received')
  assert.equal(seventh.state, 'sent')
  assert.deepEqual(f.alerts()[0].deliveries, [seventh.id])
})

test('a held question allows direct follow-up work while its own assignment remains parked', async (t) => {
  const f = fixture(t)
  await f.restart()
  await f.start('A', 'B')
  await f.burst()
  const question = await f.send('A', 'B', { kind: 'question' })
  await f.finish('A')
  const original = f.p.tasks[0]
  const other = await f.act('chat', { worker: 'A', text: 'Work on an unrelated fix' })
  assert.equal(f.worker('A').run?.task, other)
  assert.equal(original.status, 'waiting')
  await f.resolve(f.alerts()[0], 'Stop exchange')
  assert.ok(question.dismissed)
  assert.equal(original.status, 'interrupted')
  assert.equal(f.worker('A').run.task, other)
  await f.finish('A')
  assert.equal(original.attempts.length, 1)
  assert.deepEqual(f.starts, ['A', 'B', 'A'])
})

test('capacity reports the unrelated queued assignment and a released answer resumes only its original owner', async (t) => {
  const f = fixture(t)
  await f.restart()
  await f.start('A', 'B')
  await f.burst()
  const question = await f.send('A', 'B', { kind: 'question' })
  await f.act('usageLimits', { concurrent: 1, turns: 0, peer: 0 })
  const other = await f.act('task', { worker: 'A', title: 'Document APIs' })
  await f.finish('A')
  const original = f.p.tasks[0]
  assert.equal(original.status, 'waiting')
  assert.deepEqual(
    f.view().usage.waits.map((x) => [x.kind, x.task]),
    [['capacity', other]],
  )
  await f.finish('B')
  assert.equal(f.worker('A').run.task, other)
  await f.resolve(f.alerts()[0], 'Allow 6 more')
  assert.equal(question.state, 'sent')
  assert.equal(original.status, 'waiting')
  await f.finish('A')
  assert.equal(f.worker('B').run.delivery, question.id)
  assert.equal(original.status, 'waiting')
  await f.send('B', 'A', { replyTo: question.id, text: 'Use v2' })
  const answer = f.p.messages[0]
  assert.equal(answer.state, 'sent')
  assert.equal(f.view().usage.waits[0].task, original.id)
  await f.finish('B')
  assert.equal(f.worker('A').run.task, original.id)
  assert.equal(f.worker('A').run.delivery, answer.id)
  assert.equal(answer.state, 'received')
  assert.equal(original.attempts.length, 2)
})

test('a restart during an active recipient turn keeps recovery and exchange review independent', async (t) => {
  const f = fixture(t)
  await f.restart()
  await f.start('A', 'B')
  await f.burst()
  const question = await f.send('A', 'B', { kind: 'question' })
  await f.finish('A')
  const [alert] = f.alerts()
  await f.restart()
  assert.deepEqual(f.alerts(), [alert])
  assert.equal(f.view().issues.length, 2)
  const [interruption] = f.p.issues
  assert.equal(interruption.worker, 'B')
  assert.equal(interruption.kind, 'interrupted')
  await f.resolve(alert, 'Stop exchange')
  assert.equal(interruption.closed, undefined)
  assert.equal(f.p.tasks[0].status, 'interrupted')
  assert.ok(!f.p.tasks[0].peer)
  assert.deepEqual(f.alerts(), [])
  assert.deepEqual(f.starts, ['A', 'B'])
  await f.restart()
  await f.act('resolve', { id: interruption.id, answer: 'Resume' })
  assert.deepEqual(f.starts, ['A', 'B', 'B'])
  assert.equal(f.worker('B').run.delivery, undefined)
  assert.ok(f.p.messages.find((m) => m.id === question.id).dismissed)
  assert.equal(f.steers.length, 6)
})

for (const answer of ['Stop exchange', 'Allow 6 more']) {
  test('a failed save keeps automatic delivery on hold until an explicit retry of ' + answer, async (t) => {
    const f = fixture(t)
    await f.restart()
    await f.start('A', 'B')
    await f.burst()
    const held = await f.send('A', 'B', { kind: 'question' })
    await f.finish('A')
    const [issue] = f.alerts()
    const [sender] = f.p.tasks
    const attempt = sender.attempts.at(-1)
    const key = id()
    f.db.db.exec(
      "CREATE TEMP TRIGGER reject BEFORE INSERT ON history BEGIN SELECT RAISE(ABORT,'rejected'); END",
    )
    await assert.rejects(f.resolve(issue, answer, { key }), /rejected/)
    f.db.db.exec('DROP TRIGGER reject')
    f.client.emit('ready')
    await flush()
    assert.deepEqual(f.alerts(), [issue])
    assert.equal(sender.status, 'waiting')
    assert.ok(!held.dismissed)
    assert.equal(attempt.dismissedQuestion, undefined)
    assert.equal(f.p.calls['action:' + key], undefined)
    assert.equal(f.steers.length, 6)
    await f.resolve(issue, answer, { key })
    await f.resolve(issue, answer, { key })
    assert.deepEqual(f.alerts(), [])
    assert.equal(f.steers.length, answer === 'Stop exchange' ? 6 : 7)
    assert.equal(attempt, sender.attempts.at(-1))
    assert.equal(attempt.dismissedQuestion, answer === 'Stop exchange' ? held.id : undefined)
    const [saved] = f.db.load()
    assert.ok(saved.calls['action:' + key])
    assert.equal(saved.tasks[0].attempts.at(-1).dismissedQuestion, attempt.dismissedQuestion)
  })
}
