import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

const title = 'Review schema'
const choice = { attempt: 'source', skipDeferred: true }

function fixture(t, status = 'failed') {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Guide', '/fixture', 'main')
  seed.paused = true
  seed.workers = ['A', 'B'].map((name) => ({ id: name, name, codex: name, chat: [] }))
  seed.tasks = [
    {
      id: 'review',
      title,
      worker: 'A',
      status,
      deps: [],
      attempts: [{ id: 'source', turn: 'provider-source', worker: 'A', status, startedAt: 1, endedAt: 2 }],
    },
  ]
  db.save(seed)
  const starts = [],
    steers = []
  const saved = () => db.load()[0]
  let c, p, fault
  function restart() {
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method, params) {
        if (method === 'turn/steer') steers.push(params)
        if (method !== 'turn/start') return {}
        starts.push({ params, reservation: saved() })
        if (fault === 'ack') throw new Error('Lost acknowledgement')
        return { turn: { id: 'provider-' + starts.length } }
      },
    })
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {
      if (fault === 'bind') throw new Error('Bind failed')
    }
    p = c.projects[0]
    client.emit('ready')
  }
  restart()
  const act = async (type, fields) => {
    const result = await c.action({ type, project: p.id, key: id(), ...fields })
    await flush()
    return result
  }
  const move = (moveNote) => {
    const [snapshot] = c.snapshot().projects
    return act('reassign', {
      id: 'review',
      worker: 'B',
      expectedOwner: snapshot.workers[1].missionVersion,
      expectedWorker: 'A',
      expectedStatus: status,
      expectedTurnId: null,
      expectedAssignmentVersion: snapshot.tasks[0].assignmentVersion,
      moveNote,
    })
  }
  function holdBind() {
    const gate = Promise.withResolvers()
    c.bind = () => gate.promise
    return gate.resolve
  }
  async function run(failure) {
    fault = failure
    // Reject the actual reservation, not the earlier save before binding.
    if (fault === 'storage')
      db.db.exec(`
      CREATE TEMP TRIGGER reject_reservation BEFORE INSERT ON projects
      WHEN json_extract(NEW.data,'$.tasks[0].attempts[1].moveNote') IS NOT NULL
      BEGIN SELECT RAISE(ABORT,'Cannot save reservation'); END;
    `)
    await act('pause', { paused: false })
    if (fault === 'storage') db.db.exec('DROP TRIGGER reject_reservation')
    fault = undefined
  }
  async function finish() {
    const w = p.workers[1]
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  const send = (text) => act('message', { to: 'B', kind: 'message', text, defer: true })
  return { act, move, send, holdBind, run, finish, saved, restart, starts, steers }
}

function pending(project, count) {
  assert.equal(project.messages.length, count)
  for (const m of project.messages) {
    assert.equal(m.state, 'sent')
    assert.equal(m.attempt, undefined)
    assert.ok(!m.dismissed && !m.failed)
  }
  assert.doesNotMatch(
    JSON.stringify([project.tasks, project.workers[1].chat]),
    /PRIVATE_|Continuation note from the developer/,
  )
}

function skipped({ params, reservation }, count) {
  const [task] = reservation.tasks
  const attempt = task.attempts.at(-1)
  assert.equal(attempt.id, params.clientUserMessageId)
  assert.equal(task.moveNote, undefined)
  assert.equal(attempt.moveNote.attempt, 'source')
  assert.equal(attempt.moveNote.skipDeferred, true)
  assert.equal(attempt.skippedDeferred, count)
  assert.equal(attempt.deferred, undefined)
  assert.equal(params.input[0].text, title)
  assert.equal(groupText(params.additionalContext, 'relayDeferred'), '')
  assert.doesNotMatch(JSON.stringify([params, attempt]), /PRIVATE_|Continuation note from the developer/)
  assert.doesNotMatch(JSON.stringify(params), /skipDeferred|skippedDeferred/)
  pending(reservation, count)
}

function delivered(f, ids, skippedDeferred) {
  const { params } = f.starts.at(-1)
  const payload = JSON.parse(groupText(params.additionalContext, 'relayDeferred'))
  assert.deepEqual(
    payload.map((m) => m.id),
    ids,
  )
  const p = f.saved()
  assert.deepEqual(
    payload.map((m) => m.text),
    ids.map((key) => p.messages.find((m) => m.id === key).text),
  )
  const attempt = p.tasks.at(-1).attempts.at(-1)
  assert.equal(attempt.id, params.clientUserMessageId)
  assert.deepEqual(attempt.deferred, ids)
  assert.equal(attempt.skippedDeferred, skippedDeferred)
  for (const key of ids) {
    const m = p.messages.find((row) => row.id === key)
    assert.equal(m.state, 'received')
    assert.equal(m.attempt, attempt.id)
    assert.equal(p.workers[1].chat.filter((row) => row.id === key).length, 1)
  }
}

test('a queued move leaves existing and later arrivals for exactly one subsequent assignment', async (t) => {
  const f = fixture(t, 'interrupted')
  const first = await f.send('PRIVATE_first')
  await f.move(choice)
  const second = await f.send('PRIVATE_second')
  f.restart()
  const [queued] = f.saved().tasks
  assert.equal(queued.status, 'queued')
  assert.equal(queued.moveNote.skipDeferred, true)
  assert.equal(f.starts.length, 0)
  await f.run()
  assert.equal(f.starts.length, 1)
  skipped(f.starts[0], 2)
  const third = await f.send('PRIVATE_during')
  assert.deepEqual(f.steers, [])
  await f.finish()
  f.restart()
  const saved = f.saved()
  pending(saved, 3)
  assert.equal(saved.tasks[0].attempts.at(-1).skippedDeferred, 2)
  assert.equal(f.starts.length, 1)
  await f.act('task', { worker: 'B', title: 'Follow up' })
  delivered(f, [first, second, third])
  await f.finish()
  await f.act('task', { worker: 'B', title: 'Next' })
  assert.equal(f.starts.length, 3)
  assert.doesNotMatch(JSON.stringify(f.starts[2].params), /PRIVATE_/)
})

for (const failure of ['bind', 'storage', 'ack']) {
  test('one-attempt queue choice across ' + failure + ' failure and explicit Resume', async (t) => {
    const f = fixture(t)
    const key = await f.send('PRIVATE_pending')
    await f.move(choice)
    await f.run(failure)
    f.restart()
    const saved = f.saved()
    const [task] = saved.tasks
    assert.equal(task.status, 'failed')
    pending(saved, 1)
    const sent = failure === 'ack'
    if (failure === 'storage') assert.match(saved.issues[0].reason, /could not save this turn/)
    assert.equal(f.starts.length, sent ? 1 : 0)
    assert.equal(task.moveNote?.skipDeferred, sent ? undefined : true)
    const attempt = task.attempts.at(-1)
    assert.equal(attempt.moveNote?.skipDeferred, sent ? true : undefined)
    assert.equal(attempt.skippedDeferred, sent ? 1 : undefined)
    assert.equal(attempt.deferred, undefined)
    await f.act('resume', { id: task.id })
    assert.equal(f.starts.length, sent ? 2 : 1)
    skipped(f.starts[0], 1)
    if (sent) delivered(f, [key])
    else pending(f.saved(), 1)
  })
}

test('a move with no eligible messages records zero', async (t) => {
  const f = fixture(t)
  await f.move(choice)
  await f.run()
  skipped(f.starts[0], 0)
})

test('ordinary reassign still delivers queued messages at the first start', async (t) => {
  const f = fixture(t)
  const key = await f.send('PRIVATE_normal')
  await f.move()
  await f.run()
  delivered(f, [key])
})

test('choosing every previewed message does not include later arrivals or reserve during bind', async (t) => {
  const f = fixture(t, 'interrupted')
  const first = await f.send('First')
  const obsolete = await f.send('PRIVATE_obsolete')
  const last = await f.send('Last')
  await f.move({ attempt: 'source', onlyDeferred: [first, obsolete, last] })
  f.restart()
  const release = f.holdBind()
  await f.run()
  pending(f.saved(), 3)
  await f.act('dismissDeferred', { id: obsolete })
  const late = await f.send('PRIVATE_late')
  assert.equal(f.starts.length, 0)
  release()
  await flush()
  assert.equal(f.starts.length, 1)
  const [{ params, reservation }] = f.starts
  const [task] = reservation.tasks
  const attempt = task.attempts.at(-1)
  assert.equal(task.moveNote, undefined)
  assert.deepEqual(attempt.moveNote.onlyDeferred, [first, obsolete, last])
  assert.deepEqual(attempt.deferred, [first, last])
  assert.equal(attempt.skippedDeferred, 1)
  for (const m of reservation.messages)
    assert.equal(m.attempt, [first, last].includes(m.id) ? attempt.id : undefined)
  assert.equal(params.input[0].text, title)
  assert.doesNotMatch(JSON.stringify(params), /PRIVATE_|onlyDeferred|skippedDeferred|Continuation note/)
  delivered(f, [first, last], 1)
  const { chat } = f.saved().workers[1]
  assert.deepEqual(
    chat.map((m) => m.id),
    [attempt.id, first, last],
  )
  assert.equal(chat[0].text, title)
  await f.finish()
  assert.equal(f.starts.length, 1)
  assert.deepEqual(f.steers, [])
  await f.act('task', { worker: 'B', title: 'Follow up' })
  delivered(f, [late])
})

for (const late of [false, true]) {
  test(
    'a dismissed selection never falls back to ' + (late ? 'a later arrival' : 'default delivery'),
    async (t) => {
      const f = fixture(t)
      const key = await f.send('PRIVATE_gone')
      await f.move({ attempt: 'source', onlyDeferred: [key] })
      await f.act('dismissDeferred', { id: key })
      if (late) await f.send('PRIVATE_new')
      f.restart()
      await f.run()
      assert.equal(f.starts.length, 1)
      const [task] = f.saved().tasks
      const attempt = task.attempts.at(-1)
      assert.equal(task.moveNote, undefined)
      assert.deepEqual(attempt.moveNote.onlyDeferred, [key])
      assert.equal(attempt.deferred, undefined)
      assert.equal(attempt.skippedDeferred, late ? 1 : 0)
      assert.equal(groupText(f.starts[0].params.additionalContext, 'relayDeferred'), '')
      assert.doesNotMatch(JSON.stringify(f.starts[0].params), /PRIVATE_|onlyDeferred|skippedDeferred/)
    },
  )
}

for (const failure of ['bind', 'storage']) {
  test('a ' + failure + ' failure leaves the reviewed subset pending for Resume', async (t) => {
    const f = fixture(t)
    await f.send('PRIVATE_skipped')
    const key = await f.send('Chosen')
    await f.move({ attempt: 'source', onlyDeferred: [key] })
    await f.run(failure)
    f.restart()
    const saved = f.saved()
    pending(saved, 2)
    assert.equal(f.starts.length, 0)
    const [task] = saved.tasks
    assert.equal(task.status, 'failed')
    assert.deepEqual(task.moveNote.onlyDeferred, [key])
    const attempt = task.attempts.at(-1)
    assert.equal(attempt.moveNote, undefined)
    assert.equal(attempt.deferred, undefined)
    assert.equal(attempt.skippedDeferred, undefined)
    await f.act('resume', { id: task.id })
    assert.equal(f.starts.length, 1)
    delivered(f, [key], 1)
    assert.doesNotMatch(JSON.stringify(f.starts[0].params), /PRIVATE_skipped/)
  })
}

test('a lost acknowledgement consumes the choice and requires review only for selected deliveries', async (t) => {
  const f = fixture(t)
  const left = await f.send('PRIVATE_later')
  const key = await f.send('Chosen')
  await f.move({ attempt: 'source', onlyDeferred: [key] })
  await f.run('ack')
  f.restart()
  const {
    tasks: [task],
    issues,
  } = f.saved()
  const attempt = task.attempts.at(-1)
  assert.equal(task.moveNote, undefined)
  assert.deepEqual(attempt.moveNote.onlyDeferred, [key])
  assert.deepEqual(attempt.deferred, [key])
  assert.equal(attempt.skippedDeferred, 1)
  const deliveries = issues.filter((issue) => issue.kind === 'delivery')
  assert.deepEqual(
    deliveries.map((issue) => issue.message),
    [key],
  )
  await f.act('resume', { id: task.id })
  assert.equal(f.starts.length, 1)
  await f.act('resolve', { id: deliveries[0].id, answer: 'Dismiss' })
  assert.equal(f.starts.length, 2)
  delivered(f, [left])
})
