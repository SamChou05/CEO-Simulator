import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Live stop', '/fixture', 'main')
  seed.workers = ['A', 'B'].map((id) => ({ id, name: id, codex: id, chat: [] }))
  db.save(seed)
  const interrupts = [],
    answers = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    answer: (request, result) => answers.push({ request, result }),
    rpc: async (method, args) => {
      if (method === 'turn/start') return { turn: { id: id() } }
      if (method === 'turn/interrupt') interrupts.push(args)
      return {}
    },
  })
  let notifications = 0
  const c = new Coordinator(db, client, () => notifications++, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  const [p] = c.projects
  const [w] = p.workers
  const act = async (type, fields) => {
    const result = await c.action({ type, project: p.id, key: id(), ...fields })
    await flush()
    return result
  }
  const rejectWrite = (table = 'projects') =>
    db.db.exec(
      `CREATE TEMP TRIGGER fault BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT,'Write failed'); END`,
    )
  const failedStop = async (type, fields) => {
    const before = structuredClone(p)
    const run = w.run
    const saved = db.load()
    const calls = notifications
    await assert.rejects(act(type, fields), /Write failed/)
    db.db.exec('DROP TRIGGER fault')
    assert.deepEqual(interrupts, [])
    assert.equal(w.run, run)
    assert.deepEqual(p, before)
    assert.deepEqual(db.load(), saved)
    assert.equal(notifications, calls)
  }
  return { c, p, w, db, act, client, interrupts, answers, rejectWrite, failedStop }
}

for (const type of ['cancel', 'interrupt', 'reassign']) {
  test('a failed live ' + type + ' preserves the approval and its exact requesting attempt', async (t) => {
    const f = fixture(t)
    const taskId = await f.act('task', { worker: 'A', title: 'Review docs' })
    const [task] = f.p.tasks
    const attempt = task.attempts[0]
    const turnId = f.w.run.turn
    f.client.emit('request', {
      id: 0,
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'A', turnId, command: 'Preview' },
    })
    const [issue] = f.p.issues
    assert.equal(task.status, 'blocked')
    f.rejectWrite()
    await f.failedStop(type, {
      id: taskId,
      worker: type === 'reassign' ? 'B' : 'A',
      expectedWorker: 'A',
      expectedTurnId: turnId,
      expectedStatus: 'blocked',
    })
    assert.equal(f.p.tasks[0], task)
    assert.equal(task.attempts[0], attempt)
    assert.equal(f.p.issues[0], issue)
    await f.act('resolve', { id: issue.id, answer: 'Decline' })
    assert.deepEqual(f.answers, [{ request: 0, result: { decision: 'decline' } }])
    assert.equal(task.status, 'working')
  })
}

test('a message-only turn remains stoppable exactly once after its intent failed to save', async (t) => {
  const f = fixture(t)
  const message = await f.act('message', { to: 'A', kind: 'message', text: 'Inspect this issue' })
  assert.equal(f.w.run.delivery, message)
  const attempt = f.p.messages[0].attempts[0]
  const request = { worker: 'A', key: id(), expectedTurnId: f.w.run.turn }
  f.rejectWrite()
  await f.failedStop('interrupt', request)
  assert.equal(f.p.messages[0].attempts[0], attempt)
  await f.act('interrupt', request)
  await f.act('interrupt', request)
  assert.deepEqual(f.interrupts, [{ threadId: 'A', turnId: request.expectedTurnId }])
})

test('a stop rejected while flushing held activity keeps the observation and does not invent a stop on disconnect', async (t) => {
  const f = fixture(t)
  const task = await f.act('task', { worker: 'A', title: 'Review docs' })
  const turnId = f.w.run.turn
  f.rejectWrite('history')
  f.client.emit('event', {
    method: 'item/started',
    params: { threadId: 'A', turnId, item: { type: 'commandExecution', id: id(), command: 'Preview' } },
  })
  const hold = () => f.c.snapshot().projects[0].storageHold
  const pending = hold()
  assert.ok(pending)
  await f.failedStop('cancel', { id: task, expectedTurnId: turnId })
  assert.deepEqual(hold(), pending)
  await f.act('retryStorage', { id: pending.id })
  assert.equal(f.db.history(f.p).filter((event) => event.kind === 'command').length, 1)
  f.client.online = false
  f.client.emit('offline', 'Disconnected')
  const [issue] = f.db.load()[0].issues
  assert.equal(issue.kind, 'interrupted')
  assert.equal(issue.stop, undefined)
  assert.equal(f.p.tasks[0].status, 'interrupted')
})
