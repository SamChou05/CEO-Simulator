import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

async function question(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Replies', '/fixture', 'main')
  seed.workers = ['A', 'B', 'C'].map((name) => ({ id: name, name, codex: name, chat: [] }))
  db.save(seed)
  const starts = [],
    steers = []
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.rpc = async (method, args) => {
    if (method === 'turn/start') {
      starts.push(args.threadId)
      return { turn: { id: id() } }
    }
    if (method === 'turn/steer') steers.push(args.threadId)
    return {}
  }
  const boot = () => {
    client.removeAllListeners()
    const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async () => {}
    client.emit('ready')
    return c
  }
  const c = boot()
  const [p] = c.projects
  const [a, b] = p.workers
  const act = async (type, args) => {
    const result = await c.action({ project: p.id, key: id(), type, ...args })
    await flush()
    return result
  }
  const task = await act('task', { worker: a.id, title: 'Document endpoint' })
  const { message } = c.agent(p, a, 'relay_send', { kind: 'question', to: b.id, text: 'Which endpoint?' })
  await flush()
  await c.finish(p, a, { id: a.run.turn, status: 'completed' })
  const turnId = b.run.turn
  const emit = (method, fields) =>
    client.emit('event', { method, params: { threadId: b.id, turnId, ...fields } })
  const item = (text, phase = 'final_answer') =>
    emit('item/completed', { item: { type: 'agentMessage', id: id(), phase, text } })
  const finish = async () => {
    emit('turn/completed', { turn: { id: turnId, status: 'completed' } })
    await flush()
  }
  const rejectAnswer = () =>
    db.db.exec(`CREATE TEMP TRIGGER reject_answer BEFORE INSERT ON projects
    WHEN json_extract(NEW.data,'$.messages[0].replyTo') IS NOT NULL
    BEGIN SELECT RAISE(ABORT,'answer write failed'); END`)
  t.after(() => assert.deepEqual(steers, []))
  return { db, boot, c, p, starts, act, task, message, item, finish, rejectAnswer }
}

test('final reply waits for its storage retry and survives replay while the specialist starts other work', async (t) => {
  const { db, boot, c, p, starts, act, task, message, item, finish, rejectAnswer } = await question(t)
  const other = await act('task', { worker: 'B', title: 'Other work' })
  item('/profile')
  rejectAnswer()
  await finish()
  assert.deepEqual(starts, ['A', 'B'])
  assert.equal(db.load()[0].messages[0].state, 'received')
  const hold = c.snapshot().projects[0].storageHold
  assert.ok(hold)
  db.db.exec('DROP TRIGGER reject_answer')
  await act('retryStorage', { id: hold.id })
  assert.equal(p.workers[0].run.task, task)
  assert.equal(p.workers[1].run.task, other)
  item('stale text')
  await finish()
  assert.equal(p.workers[1].run.task, other)
  for (const w of p.workers.slice(0, 2)) await c.finish(p, w, { id: w.run.turn, status: 'completed' })
  const cold = boot()
  await flush()
  assert.equal(cold.projects[0].messages.length, 2)
  const [reply, source] = cold.projects[0].messages
  assert.equal(source.id, message)
  assert.equal(source.state, 'acted')
  assert.equal(reply.replyTo, message)
  assert.equal(reply.resume, task)
  assert.equal(reply.text, '/profile')
  assert.deepEqual(starts, ['A', 'B', 'A', 'B'])
})

for (const mode of ['missing', 'malformed', 'unsaved'])
  test('standalone question stays reviewable after restart with ' + mode + ' final', async (t) => {
    const { boot, starts, message, item, finish, rejectAnswer } = await question(t)
    item('Checking…', 'commentary')
    if (mode === 'malformed') item(undefined)
    if (mode === 'unsaved') {
      item('/profile')
      rejectAnswer()
    }
    await finish()
    const cold = boot()
    await flush()
    const [p] = cold.projects
    assert.deepEqual(starts, ['A', 'B'])
    assert.equal(p.messages.length, 1)
    assert.equal(p.messages[0].state, 'received')
    assert.equal(p.messages[0].result, undefined)
    const issues = p.issues.filter((i) => !i.closed && i.message === message)
    assert.equal(issues.length, 1)
    if (mode === 'unsaved') {
      assert.equal(issues[0].kind, 'interrupted')
      assert.ok(p.workers[1].chat.some((row) => row.text === '/profile'))
    } else assert.equal(issues[0].peerQuestion, true)
  })

for (const via of ['final prose', 'relay_send'])
  test(via + ' resumes once after reconnect and replay with unrelated work running', async (t) => {
    const { c, p, starts, act, task, message, item, finish } = await question(t)
    await act('pauseWorker', { worker: 'A', paused: true, expectedRevision: 0 })
    if (via === 'relay_send') {
      let result
      c.client.answer = (_, reply) => (result = reply)
      const send = () =>
        c.client.emit('request', {
          id: id(),
          method: 'item/tool/call',
          params: {
            threadId: 'B',
            turnId: p.workers[1].run.turn,
            callId: 'answer',
            tool: 'relay_send',
            arguments: { kind: 'message', to: 'A', replyTo: message, text: '/profile' },
          },
        })
      send()
      assert.equal(result.success, true)
      const first = result
      result = undefined
      send()
      assert.deepEqual(result, first)
    }
    item(via === 'relay_send' ? 'Already answered' : '/profile')
    await finish()
    c.client.online = false
    c.client.emit('offline', 'disconnected')
    c.client.online = true
    c.client.emit('ready')
    await act('task', { worker: 'C', title: 'Independent check' })
    await finish()
    assert.deepEqual(starts, ['A', 'B', 'C'])
    await act('pauseWorker', { worker: 'A', paused: false, expectedRevision: 1 })
    assert.deepEqual(starts, ['A', 'B', 'C', 'A'])
    assert.equal(p.messages.length, 2)
    assert.equal(p.messages[0].replyTo, message)
    assert.equal(p.messages[0].text, '/profile')
    assert.equal(p.workers[0].run.task, task)
    assert.equal(p.workers[0].run.delivery, p.messages[0].id)
    assert.equal(p.usage.roots['task:' + task].total, 3)
  })
