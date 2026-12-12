import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { questionSource } from '../server/message-source.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

async function waiting(t, { peers = ['B'], standalone = false } = {}) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Inbox', '/fixture', 'main')
  project.workers = ['A', ...peers].map((name) => ({ name, id: name, codex: name, chat: [] }))
  db.save(project)
  const starts = []
  let c, client, p
  function restart() {
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, args) => {
      if (method !== 'turn/start') return {}
      starts.push({ worker: args.threadId, project: db.load()[0], history: db.history(p) })
      return { turn: { id: id() } }
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {}
    p = c.projects[0]
    client.emit('ready')
  }
  restart()
  async function act(type, args) {
    const result = await c.action({ type, key: id(), project: p.id, ...args })
    await flush()
    return result
  }
  const assign = (worker) => act('task', { worker, title: 'Build ' + worker })
  const task = standalone ? undefined : await assign('A')
  const [asker] = p.workers
  for (const to of peers) {
    await assign(to)
    const message = { kind: 'question', to, text: 'Which endpoint?' }
    if (standalone) await act('message', { ...message, from: 'A', expectedSource: questionSource(p, 'A') })
    else c.agent(p, asker, 'relay_send', message)
    await flush()
  }
  for (const w of p.workers) {
    if (w.run) await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  const requests = peers.map((peer) => {
    const question = p.messages.find((m) => m.to === peer)
    const issue = p.issues.find((i) => i.message === question.id && i.peerQuestion)
    return { key: id(), id: issue.id, answer: ' /' + peer + ' ' }
  })
  if (!standalone) assert.equal(p.tasks.find((t) => t.id === task).status, 'waiting')
  return {
    db,
    starts,
    task,
    act,
    assign,
    restart,
    requests,
    interruptAfterSave() {
      c.changed = () => {
        throw new Error('Lost response')
      }
    },
    fail(kind) {
      db.db.exec(`CREATE TEMP TRIGGER abort_answer BEFORE INSERT ON history
        WHEN json_extract(NEW.event,'$.kind') = '${kind}'
        BEGIN SELECT RAISE(ABORT,'answer write failed'); END`)
    },
    async recover() {
      db.db.exec('DROP TRIGGER abort_answer')
      client.emit('ready')
      await flush()
    },
    get p() {
      return p
    },
  }
}

for (const kind of ['message', 'decision']) {
  test('a rejected ' + kind + ' event cannot release a peer reply, even on reconnect', async (t) => {
    const f = await waiting(t)
    const {
      p,
      starts,
      db,
      task,
      requests: [answer],
    } = f
    const [question] = p.messages
    const [issue] = p.issues
    const [asker] = p.workers
    const before = structuredClone(p)
    const history = db.history(p)
    const stored = db.load()
    f.fail(kind)
    await assert.rejects(f.act('resolve', answer), /answer write failed/)
    await f.recover()
    assert.deepEqual(
      starts.map((s) => s.worker),
      ['A', 'B'],
    )
    assert.deepEqual(p, before)
    assert.deepEqual(db.history(p), history)
    assert.deepEqual(db.load(), stored)
    await f.act('resolve', answer)
    await f.act('resolve', answer)
    assert.deepEqual(
      starts.map((s) => s.worker),
      ['A', 'B', 'A'],
    )
    assert.equal(p.issues[0], issue)
    assert.equal(p.messages[1], question)
    assert.equal(p.workers[0], asker)
    assert.equal(asker.run.task, task)
    assert.equal(p.messages[0].state, 'received')
    // Inspect SQLite as seen at the next RPC, before it can acknowledge receipt.
    const { project: saved, history: events } = starts.at(-1)
    assert.equal(saved.issues[0].closed, '/B')
    assert.ok(saved.calls['action:' + answer.key])
    assert.equal(saved.notes.length, 1)
    const [note] = saved.notes
    assert.equal(note.issue, issue.id)
    assert.equal(note.decision, true)
    assert.equal(
      saved.workers[0].chat.find((row) => row.id === note.source && row.role === 'user').text,
      '/B',
    )
    assert.equal(saved.messages.length, 2)
    const [reply, source] = saved.messages
    assert.equal(source.state, 'acted')
    assert.equal(source.actedByUser, true)
    assert.equal(source.result, '/B')
    assert.equal(reply.replyTo, question.id)
    assert.equal(reply.resume, task)
    assert.equal(reply.createdByUser, true)
    assert.equal(reply.usageRoot, source.usageRoot)
    assert.equal(reply.from, 'B')
    assert.equal(reply.to, 'A')
    assert.equal(reply.text, '/B')
    const actions = events.filter(
      (e) => e.kind === 'decision' || (e.kind === 'message' && e.ref === reply.id),
    )
    assert.deepEqual(
      actions.map((e) => [e.kind, e.ref]),
      [
        ['decision', issue.id],
        ['message', reply.id],
      ],
    )
  })
}

test('partial answers survive restart and a failed last answer cannot release a partial batch', async (t) => {
  const f = await waiting(t, { peers: ['B', 'C'] })
  const {
    requests: [first, last],
    starts,
  } = f
  await assert.rejects(
    f.act('resolveGroup', { ids: [first.id, last.id], title: 'Which endpoint?', answer: 'both' }),
    /changed/,
  )
  await f.act('resolve', first)
  const earlier = f.p.messages[0]
  assert.equal(earlier.state, 'sent')
  f.fail('decision')
  await assert.rejects(f.act('resolve', last), /answer write failed/)
  await f.recover()
  f.restart()
  await f.act('resolve', first)
  assert.equal(f.p.notes.length, 1)
  assert.equal(f.p.issues.find((i) => i.id === last.id).closed, undefined)
  assert.deepEqual(
    starts.map((s) => s.worker),
    ['A', 'B', 'C'],
  )
  await f.act('resolve', last)
  await f.act('resolve', last)
  assert.deepEqual(
    starts.map((s) => s.worker),
    ['A', 'B', 'C', 'A'],
  )
  const [reply, prior] = f.p.messages
  assert.deepEqual(f.p.workers[0].run.deliveries, [earlier.id, reply.id])
  assert.equal(f.p.notes.length, 2)
  assert.equal(prior.state, 'received')
  assert.equal(reply.state, 'received')
  assert.equal(prior.attempt, reply.attempt)
})

test('a paused inbox answer has one durable save including its receipt and ignores later specialist work', async (t) => {
  const f = await waiting(t)
  const {
    db,
    starts,
    requests: [answer],
  } = f
  const other = await f.assign('B')
  await f.act('pauseWorker', { worker: 'A', paused: true, expectedRevision: 0 })
  const save = db.save.bind(db)
  let writes = 0
  db.save = (...args) => {
    writes++
    return save(...args)
  }
  await f.act('resolve', answer)
  assert.equal(writes, 1)
  assert.equal(f.p.workers[1].run.task, other)
  assert.equal(f.p.messages[0].task, undefined)
  assert.equal(f.p.messages[0].state, 'sent')
  f.restart()
  await f.act('resolve', answer)
  assert.equal(f.p.notes.length, 1)
  assert.equal(f.p.messages.length, 2)
  assert.deepEqual(
    starts.map((s) => s.worker),
    ['A', 'B', 'B'],
  )
  await f.act('pauseWorker', { worker: 'A', paused: false, expectedRevision: 1 })
  assert.deepEqual(
    starts.map((s) => s.worker),
    ['A', 'B', 'B', 'A'],
  )
  assert.equal(f.p.messages[0].state, 'received')
})

test('a standalone answer interrupted just after commit replays without another decision or delivery', async (t) => {
  const f = await waiting(t, { standalone: true })
  const [answer] = f.requests
  f.interruptAfterSave()
  await assert.rejects(f.act('resolve', answer), /Lost response/)
  const [saved] = f.db.load()
  const [reply, question] = saved.messages
  assert.equal(reply.state, 'sent')
  assert.equal(reply.resume, undefined)
  assert.equal(reply.replyTo, question.id)
  assert.equal(reply.usageRoot, question.usageRoot)
  assert.ok(saved.calls['action:' + answer.key])
  assert.equal(saved.notes.length, 1)
  assert.equal(f.starts.length, 1)
  f.restart()
  await f.act('resolve', answer)
  assert.equal(f.p.notes.length, 1)
  assert.equal(f.p.messages.length, 2)
  assert.equal(f.p.workers[0].run.delivery, reply.id)
  assert.deepEqual(
    f.starts.map((s) => s.worker),
    ['B', 'A'],
  )
})
