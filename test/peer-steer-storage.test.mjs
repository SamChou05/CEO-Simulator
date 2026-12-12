import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { questionSource } from '../server/message-source.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

async function fixture(t, names = ['A', 'B']) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Messages', '/fixture', 'main')
  seed.workers = names.map((name) => ({ id: name, name, codex: name, chat: [] }))
  db.save(seed)
  const starts = [],
    steers = []
  let c, p, client
  const boot = async () => {
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      if (method === 'turn/start') {
        starts.push(params.threadId)
        return { turn: { id: id() } }
      }
      if (method === 'turn/steer') {
        steers.push(params.threadId)
        return { turnId: params.expectedTurnId }
      }
      return {}
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async () => {}
    p = c.projects[0]
    client.emit('ready')
    await flush()
  }
  const act = async (type, fields) => {
    const result = await c.action({ type, project: p.id, key: id(), ...fields })
    await flush()
    return result
  }
  const worker = (name) => p.workers.find((w) => w.id === name)
  const finish = async (name, answer) => {
    const w = worker(name)
    if (answer)
      client.emit('event', {
        method: 'item/completed',
        params: {
          threadId: name,
          turnId: w.run.turn,
          item: { type: 'agentMessage', id: id(), text: answer },
        },
      })
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  const overlap = () =>
    client.emit('event', {
      method: 'item/started',
      params: {
        threadId: 'A',
        turnId: worker('A').run.turn,
        item: { type: 'fileChange', id: id(), changes: [{ path: '/fixture/src/api.ts', diff: '+field' }] },
      },
    })
  const fault = (where, table = 'projects') =>
    db.db.exec(
      `CREATE TEMP TRIGGER failure BEFORE INSERT ON ${table} WHEN ${where} BEGIN SELECT RAISE(ABORT,'Reservation failed'); END`,
    )
  const reject = (name) => fault(`json_extract(NEW.data,'$.workers[${name === 'A' ? 0 : 1}].run.steering')=1`)
  const restore = () => db.db.exec('DROP TRIGGER failure')
  const hold = () => c.snapshot().projects[0].storageHold
  const saved = () => db.load()[0]
  const history = () => db.history(p)
  await boot()
  await act('task', { worker: 'A', title: 'Write docs', files: 'docs' })
  await act('task', { worker: 'B', title: 'Build API', files: 'src/api.ts' })
  return {
    act,
    boot,
    worker,
    starts,
    steers,
    finish,
    fault,
    reject,
    restore,
    hold,
    saved,
    history,
    overlap,
    get p() {
      return p
    },
    get client() {
      return client
    },
  }
}

const question = { from: 'A', to: 'B', kind: 'question', text: 'Which field?' }

test('a failed question reservation releases the lock and requires one explicit delivery after restart', async (t) => {
  const f = await fixture(t)
  f.reject('B')
  const send = { ...question, key: id(), expectedSource: questionSource(f.p, 'A') }
  const message = await f.act('message', send)
  const saved = f.saved()
  assert.ok(!saved.workers[1].run.steering)
  assert.equal(saved.messages[0].attempt, undefined)
  assert.equal(saved.messages[0].failed, true)
  assert.equal(saved.issues[0].message, message)
  assert.match(saved.issues[0].reason, /not sent/)
  f.restore()
  await f.finish('A')
  await f.finish('B')
  await f.boot()
  assert.deepEqual(f.starts, ['A', 'B'])
  assert.deepEqual(f.steers, [])
  assert.equal(f.p.tasks.find((t) => t.worker === 'A').status, 'waiting')
  assert.equal(await f.act('message', send), message)
  assert.equal(f.p.issues.filter((i) => !i.closed).length, 1)
  const resume = { id: saved.issues[0].id, answer: 'Resume', key: id() }
  await f.act('resolve', resume)
  await f.act('resolve', resume)
  assert.deepEqual(f.starts, ['A', 'B', 'B'])
  assert.equal(f.p.messages[0].state, 'received')
  await f.finish('B', 'Use display_name')
  assert.deepEqual(f.starts, ['A', 'B', 'B', 'A'])
  assert.equal(f.p.messages.find((m) => m.id === message).state, 'acted')
  assert.equal(f.p.messages.filter((m) => m.replyTo === message).length, 1)
  await f.finish('A')
  assert.deepEqual(f.starts, ['A', 'B', 'B', 'A'])
  assert.deepEqual(f.steers, [])
})

test('an unsent tool question does not consume the peer limit or circulate on dismissal or RPC retry', async (t) => {
  const f = await fixture(t)
  f.reject('B')
  const params = {
    threadId: 'A',
    turnId: f.worker('A').run.turn,
    tool: 'relay_send',
    callId: id(),
    arguments: question,
  }
  const send = () => {
    let output
    f.client.answer = (_, value) => (output = value)
    f.client.emit('request', { method: 'item/tool/call', id: id(), params })
    assert.equal(output.success, true)
    return JSON.parse(output.contentItems[0].text).message
  }
  const message = send()
  f.restore()
  assert.ok(!f.worker('B').run.steering)
  assert.equal(f.saved().peerGuards, undefined)
  await f.act('resolve', { id: f.p.issues[0].id, answer: 'Dismiss' })
  assert.equal(send(), message)
  assert.equal(f.p.messages.length, 1)
  assert.equal(f.p.messages[0].dismissed, true)
  await f.finish('A')
  await f.finish('B')
  await f.boot()
  assert.deepEqual(f.steers, [])
  assert.deepEqual(f.starts, ['A', 'B'])
  assert.equal(f.p.tasks.find((t) => t.worker === 'A').status, 'interrupted')
})

test('file notifications buffer the peer warning behind a storage hold without steering either live turn', async (t) => {
  const f = await fixture(t)
  f.fault('1', 'history')
  f.client.emit('event', {
    method: 'item/started',
    params: {
      threadId: 'A',
      turnId: f.worker('A').run.turn,
      item: { type: 'commandExecution', id: id(), command: 'Inspect' },
    },
  })
  const hold = f.hold()
  assert.ok(hold)
  f.restore()
  f.overlap()
  await flush()
  assert.deepEqual(f.hold(), hold)
  assert.deepEqual(f.steers, [])
  assert.equal(f.p.messages[0].state, 'sent')
  assert.equal(f.p.messages[0].attempt, undefined)
  await f.act('retryStorage', { id: hold.id })
  assert.deepEqual(f.steers, ['B'])
  assert.equal(f.saved().messages[0].state, 'received')
  assert.equal(f.history().filter((e) => e.kind === 'warning').length, 1)
  f.overlap()
  await flush()
  assert.deepEqual(f.steers, ['B'])
})

test('a failed automatic overlap reminder cannot wedge direct steering on the editing worker', async (t) => {
  const f = await fixture(t)
  f.reject('A')
  f.overlap()
  await flush()
  f.restore()
  assert.ok(!f.worker('A').run.steering)
  assert.deepEqual(f.steers, ['B'])
  assert.equal(f.saved().messages[0].state, 'received')
  await f.act('chat', { worker: 'A', expectedTurnId: f.worker('A').run.turn, text: 'Stop editing the API' })
  assert.deepEqual(f.steers, ['B', 'A'])
})

test('a rejected reservation never invalidates the sole question actually received by a specialist', async (t) => {
  const f = await fixture(t)
  await f.finish('B')
  const asking = await f.act('message', { ...question, expectedSource: questionSource(f.p, 'A') })
  assert.equal(f.worker('B').run.delivery, asking)
  await f.finish('A')
  f.reject('B')
  const other = await f.act('message', { to: 'B', kind: 'message', text: 'Read another file' })
  f.restore()
  const issue = f.p.issues.find((i) => i.message === other)
  await f.act('resolve', { id: issue.id, answer: 'Dismiss' })
  await f.finish('B', 'Use display_name')
  assert.equal(f.p.messages.find((m) => m.id === asking).state, 'acted')
  assert.equal(f.p.messages.filter((m) => m.replyTo === asking).length, 1)
  assert.deepEqual(f.starts, ['A', 'B', 'B', 'A'])
  assert.deepEqual(f.steers, [])
})

test('restart restores the missing question when only one of two escalations reached SQLite', async (t) => {
  const f = await fixture(t)
  const task = f.worker('A').run.task
  const ask = (text) => f.act('message', { ...question, text, expectedSource: questionSource(f.p, 'A') })
  const first = await ask('Which endpoint?')
  const second = await ask('Which field?')
  await f.finish('A')
  // Persist the specialist's completion and the first issue, then lose the
  // remaining write before the workspace restarts. Both steers were received.
  f.fault("json_array_length(NEW.data,'$.issues')=2")
  await f.finish('B')
  assert.ok(f.hold())
  const saved = f.saved()
  assert.equal(saved.issues.length, 1)
  assert.ok(saved.workers.every((w) => !w.run))
  assert.ok(saved.messages.every((m) => m.state === 'received'))
  f.restore()
  await f.boot()
  await f.boot()
  const pending = f.p.issues.filter((i) => !i.closed)
  assert.deepEqual(pending.map((i) => i.message).sort(), [first, second].sort())
  assert.ok(pending.some((i) => i.id === saved.issues[0].id))
  assert.equal(f.history().filter((e) => e.kind === 'issue').length, 2)
  assert.deepEqual(f.starts, ['A', 'B'])
  assert.deepEqual(f.steers, ['B', 'B'])

  for (const i of pending) {
    assert.equal(i.task, task)
    assert.equal(i.worker, 'A')
    assert.ok(i.peerQuestion)
    assert.equal(f.worker('A').run, null)
    const answer = { id: i.id, key: id(), answer: i.message === first ? '/api' : 'displayName' }
    await f.act('resolve', answer)
    await f.act('resolve', answer)
  }
  const replies = f.p.messages.filter((m) => m.resume === task).reverse()
  assert.equal(f.worker('A').run.task, task)
  assert.deepEqual(
    f.worker('A').run.deliveries,
    replies.map((m) => m.id),
  )
  assert.deepEqual(replies.map((m) => m.replyTo).sort(), [first, second].sort())
  await f.finish('A')
  await f.boot()
  assert.ok(f.p.issues.every((i) => i.closed))
  assert.deepEqual(f.starts, ['A', 'B', 'A'])
  assert.deepEqual(f.steers, ['B', 'B'])
})

test('a late steer receipt restores only its own unanswered peer after another asker was answered', async (t) => {
  const f = await fixture(t, ['A', 'B', 'C'])
  const task = await f.act('task', { worker: 'C', title: 'Use the public field' })
  const first = await f.act('message', { ...question, expectedSource: questionSource(f.p, 'A') })
  await f.finish('A')
  const late = Promise.withResolvers()
  const rpc = f.client.rpc
  f.client.rpc = async (method, args) => {
    const response = await rpc(method, args)
    if (method === 'turn/steer') await late.promise
    return response
  }
  const second = await f.act('message', { ...question, from: 'C', expectedSource: questionSource(f.p, 'C') })
  await f.finish('C')
  await f.finish('B')
  assert.equal(f.p.issues[0].message, first)
  await f.act('resolve', { id: f.p.issues[0].id, answer: 'Document both fields.' })
  await f.finish('A')
  f.fault("json_extract(NEW.event,'$.kind')='issue'", 'history')
  late.resolve()
  await flush()
  assert.ok(f.hold())
  assert.equal(f.saved().messages.find((m) => m.id === second).state, 'received')
  f.restore()
  await f.boot()
  const pending = f.p.issues.filter((i) => !i.closed)
  assert.deepEqual(
    pending.map((i) => [i.message, i.worker, i.task]),
    [[second, 'C', task]],
  )
  assert.deepEqual(f.starts, ['A', 'B', 'C', 'A'])
  await f.act('resolve', { id: pending[0].id, answer: 'Use displayName.' })
  assert.equal(f.worker('C').run.task, task)
  const reply = f.p.messages.find((m) => m.replyTo === second)
  assert.equal(f.worker('C').run.delivery, reply.id)
  assert.equal(reply.resume, task)
  await f.finish('C')
  await f.boot()
  assert.ok(f.p.issues.every((i) => i.closed))
  assert.deepEqual(f.starts, ['A', 'B', 'C', 'A', 'C'])
  assert.deepEqual(f.steers, ['B', 'B'])
})

test('an interrupted dedicated question keeps its own recovery decision across restarts', async (t) => {
  const f = await fixture(t)
  await f.finish('B')
  const message = await f.act('message', { ...question, expectedSource: questionSource(f.p, 'A') })
  assert.equal(f.worker('B').run.delivery, message)
  await f.finish('A')
  await f.boot()
  await f.boot()
  assert.deepEqual(
    f.p.issues.map((i) => [i.kind, i.worker, i.message]),
    [['interrupted', 'B', message]],
  )
  await f.act('resolve', { id: f.p.issues[0].id, answer: 'Dismiss' })
  await f.boot()
  assert.equal(f.p.messages[0].dismissed, true)
  assert.equal(f.p.tasks.find((task) => task.worker === 'A').status, 'interrupted')
  assert.ok(f.p.issues.every((i) => i.closed))
  assert.deepEqual(f.starts, ['A', 'B', 'B'])
})
