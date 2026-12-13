import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject, id } from '../server/store.mjs'

// Keep routing, queue transitions and SQLite real. Only checkout and Codex are synthetic.
async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-resume-'))
  const file = join(dir, 'workspace.sqlite')
  let db = new Store(file),
    c,
    client
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const seed = makeProject('Resume', '/fixture', 'main')
  seed.workers = ['A', 'B'].map((key) => ({
    id: key,
    name: 'Agent ' + key,
    role: 'Dev',
    codex: key,
    chat: [],
  }))
  db.save(seed)
  const starts = []
  async function restart() {
    db.close()
    db = new Store(file)
    client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method, { threadId }) {
        if (method === 'thread/name/set' || method === 'turn/steer') return {}
        assert.equal(method, 'turn/start')
        starts.push(threadId)
        return { turn: { id: id() } }
      },
    })
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async () => client.binding?.promise
    client.emit('ready')
    await flush()
  }
  await restart()
  const view = () => c.snapshot().projects[0]
  const worker = (key = 'A') => view().workers.find((w) => w.id === key)
  const message = (key) => view().messages.find((m) => m.id === key)
  const act = async (type, fields) => {
    const result = await c.action({ project: seed.id, type, key: id(), ...fields })
    await flush()
    return result
  }
  const pause = (paused = true, key = id(), target = 'A') =>
    act('pauseWorker', { key, worker: target, paused, expectedRevision: worker(target).queueRevision ?? 0 })
  const send = (fields) => act('message', { to: 'A', kind: 'message', text: 'Ready for review', ...fields })
  const review = (key) => {
    const m = message(key)
    assert.match(m.resumeVersion, /^[a-f0-9]{64}$/)
    return { key: id(), worker: m.to, id: key, expectedVersion: m.resumeVersion }
  }
  async function finish(threadId, text) {
    const turnId = worker(threadId).run.turn
    if (text)
      client.emit('event', {
        method: 'item/completed',
        params: { threadId, turnId, item: { id: id(), type: 'agentMessage', phase: 'final_answer', text } },
      })
    client.emit('event', {
      method: 'turn/completed',
      params: { threadId, turn: { id: turnId, status: 'completed' } },
    })
    await flush()
  }
  const resume = (request) => act('resumeRecipient', request)
  return {
    starts,
    act,
    view,
    worker,
    message,
    pause,
    send,
    review,
    resume,
    finish,
    restart,
    get db() {
      return db
    },
    get client() {
      return client
    },
    get project() {
      return c.projects[0]
    },
  }
}

test('a reviewed peer reply resumes its original assignment once across restart and concurrent replay', async (t) => {
  const f = await fixture(t)
  const task = await f.act('task', { worker: 'A', title: 'Review API' })
  let reply
  f.client.answer = (_, output) => (reply = output)
  f.client.emit('request', {
    method: 'item/tool/call',
    id: id(),
    params: {
      threadId: 'A',
      turnId: f.worker().run.turn,
      tool: 'relay_send',
      callId: id(),
      arguments: { to: 'B', kind: 'question', text: 'Which version?' },
    },
  })
  await flush()
  assert.equal(reply.success, true)
  const question = JSON.parse(reply.contentItems[0].text).message
  await f.finish('A')
  await f.pause()
  await f.finish('B', 'Use v2')
  const answer = f.view().messages.find((m) => m.replyTo === question)
  assert.equal(answer.resume, task)
  assert.equal(f.message(question).resumeVersion, undefined)
  const request = f.review(answer.id)
  assert.equal(f.db.load()[0].messages.find((m) => m.id === answer.id).resumeVersion, undefined)
  await f.restart()
  assert.equal(f.review(answer.id).expectedVersion, request.expectedVersion)
  assert.deepEqual(f.starts, ['A', 'B'])
  const [first, second] = await Promise.all([f.resume(request), f.resume(request)])
  assert.deepEqual([first, second], ['A', 'A'])
  assert.equal(f.worker().run.task, task)
  assert.equal(f.worker().run.delivery, answer.id)
  assert.equal(f.message(answer.id).state, 'received')
  assert.equal(f.message(answer.id).resumeVersion, undefined)
  await f.finish('A')
  await f.pause()
  await f.restart()
  // The saved receipt cannot override a later pause.
  assert.equal(await f.resume(request), first)
  assert.equal(f.worker().queuePaused, true)
  assert.equal(f.view().tasks[0].attempts.length, 2)
  assert.deepEqual(f.starts, ['A', 'B', 'A'])
})

test('resume releases the whole recipient queue only and cannot reuse a pause control receipt', async (t) => {
  const f = await fixture(t)
  await f.act('pause', { paused: true })
  const key = id()
  await f.pause(true, key)
  await f.pause(true, id(), 'B')
  const first = await f.send()
  const second = await f.send()
  const tail = await f.act('task', { worker: 'A', title: 'Review remaining work' })
  const request = f.review(second)
  await assert.rejects(f.resume({ ...request, key }))
  await assert.rejects(f.resume({ ...request, worker: 'B' }))
  await assert.rejects(f.resume({ ...request, expectedVersion: undefined }))
  await assert.rejects(f.resume({ ...request, paused: false }))
  await assert.rejects(f.resume({ ...request, expectedRevision: 1 }))
  await assert.rejects(f.resume({ ...request, id: first }))
  assert.equal(f.worker().queuePaused, true)
  assert.equal(f.worker('B').queuePaused, true)
  await f.resume(request)
  assert.equal(f.worker().queuePaused, false)
  assert.equal(f.worker('B').queuePaused, true)
  assert.equal(f.view().paused, true)
  assert.equal(f.message(first).resumeVersion, undefined)
  assert.deepEqual(f.starts, [])
  await assert.rejects(f.pause(true, request.key))
  await assert.rejects(f.resume({ ...request, id: first }))
  await f.act('pause', { paused: false })
  assert.equal(f.worker().run.delivery, first)
  assert.equal(f.message(first).state, 'received')
  assert.equal(f.message(second).state, 'received')
  await f.finish('A')
  assert.equal(f.worker().run.task, tail)
  assert.deepEqual(f.starts, ['A', 'A'])
})

test('withdrawal, queue ABA and a changed recipient profile invalidate reviewed versions', async (t) => {
  const f = await fixture(t)
  await f.act('pause', { paused: true })
  await f.pause()
  const withdrawn = f.review(await f.send())
  await f.act('withdrawMessage', {
    id: withdrawn.id,
    expectedVersion: f.message(withdrawn.id).withdrawalVersion,
  })
  assert.equal(f.message(withdrawn.id).resumeVersion, undefined)
  await assert.rejects(f.resume(withdrawn))
  const old = f.review(await f.send())
  await f.pause(false)
  await f.pause()
  await assert.rejects(f.resume(old))
  const fresh = f.review(old.id)
  assert.notEqual(fresh.expectedVersion, old.expectedVersion)
  await f.act('editWorker', { id: 'A', name: 'Agent A', role: 'Reviewer' })
  await assert.rejects(f.resume(fresh))
  assert.notEqual(f.review(old.id).expectedVersion, fresh.expectedVersion)
  assert.equal(f.worker().queuePaused, true)
  assert.deepEqual(f.starts, [])
})

test('toggling the project pause invalidates the shortcut even after returning to the same state', async (t) => {
  const f = await fixture(t)
  await f.pause()
  const request = f.review(await f.send())
  await f.act('pause', { paused: true })
  await assert.rejects(f.resume(request))
  const during = f.review(request.id)
  await f.act('pause', { paused: false })
  await assert.rejects(f.resume(during))
  await assert.rejects(f.resume(request))
  assert.equal(f.worker().queuePaused, true)
  assert.deepEqual(f.starts, [])
  await f.resume(f.review(request.id))
  assert.deepEqual(f.starts, ['A'])
})

test('a matching ID on another recipient, even in history, invalidates the exact receipt', async (t) => {
  const f = await fixture(t)
  await f.pause()
  await f.pause(true, id(), 'B')
  const request = f.review(await f.send())
  // Simulate a legacy collision after the preview. Neither row may claim this ID.
  const collision = { ...f.project.messages[0], to: 'B' }
  f.project.messages.push(collision)
  for (const state of ['sent', 'acted']) {
    collision.state = state
    const rows = f.view().messages
    assert.deepEqual(
      rows.map((m) => m.resumeVersion),
      [undefined, undefined],
    )
    await assert.rejects(f.resume(request))
    await assert.rejects(f.resume({ ...request, worker: 'B' }))
  }
  assert.ok(f.view().workers.every((w) => w.queuePaused))
  assert.deepEqual(f.starts, [])
})

test('deferred, held, archived, demo and binding deliveries never authorize resume', async (t) => {
  const f = await fixture(t)
  await f.pause()
  const deferred = await f.send({ defer: true })
  const request = f.review(await f.send())
  const denied = async (key = request.id) => {
    assert.equal(f.message(key).resumeVersion, undefined)
    await assert.rejects(f.resume({ ...request, id: key }))
    assert.equal(f.worker().queuePaused, true)
    assert.deepEqual(f.starts, [])
  }
  await denied(deferred)
  const p = f.project
  p.issues.push({
    id: id(),
    worker: 'A',
    kind: 'effort',
    message: request.id,
    title: 'Review settings',
    at: Date.now(),
  })
  await denied()
  p.issues.pop()
  p.workers[0].archived = true
  await denied()
  p.workers[0].archived = false
  p.demo = true
  await denied()
  delete p.demo
  const gate = (f.client.binding = Promise.withResolvers())
  await f.pause(false)
  assert.equal(f.worker().run.delivery, request.id)
  await f.pause()
  await denied()
  gate.resolve()
  await flush()
})

test('a failed history write rolls back queue, receipt and dispatch before a durable retry', async (t) => {
  const f = await fixture(t)
  await f.pause()
  const request = f.review(await f.send())
  const before = f.db.load()
  const history = f.db.history(f.project)
  f.db.db.exec(
    "CREATE TEMP TRIGGER fail_resume BEFORE INSERT ON history BEGIN SELECT RAISE(ABORT,'resume unavailable'); END;",
  )
  await assert.rejects(f.resume(request), /resume unavailable/)
  assert.deepEqual(f.db.load(), before)
  assert.deepEqual(f.db.history(f.project), history)
  assert.equal(f.worker().queuePaused, true)
  assert.equal(f.project.calls['action:' + request.key], undefined)
  assert.deepEqual(f.starts, [])
  await f.restart()
  assert.deepEqual(f.starts, [])
  await f.resume(request)
  assert.equal(f.worker().queueRevision, 2)
  assert.equal(f.message(request.id).state, 'received')
  assert.deepEqual(f.starts, ['A'])
})

test('the original question and reply must still uniquely match the reviewed receipt', async (t) => {
  const f = await fixture(t)
  await f.pause()
  const question = {
    id: 'question',
    from: 'A',
    to: 'B',
    state: 'acted',
    at: 1,
    kind: 'question',
    text: 'Version?',
    result: 'v2',
  }
  const reply = {
    id: 'reply',
    from: 'B',
    to: 'A',
    state: 'sent',
    at: 2,
    kind: 'message',
    text: 'v2',
    replyTo: question.id,
  }
  const p = f.project
  p.messages = [reply, question]
  const request = f.review(reply.id)
  for (const messages of [
    [reply, question, { ...question }],
    [reply, question, { ...reply, id: 'second' }],
    [reply, { ...question, to: 'C' }],
    [reply, { ...question, result: 'v3' }],
    [reply, { ...question, task: 'another' }],
    [reply],
  ]) {
    p.messages = messages
    assert.equal(f.message(reply.id).resumeVersion, undefined)
    await assert.rejects(f.resume(request))
    assert.equal(f.worker().queuePaused, true)
  }
  p.messages = [reply, { ...question, text: 'Changed question' }]
  assert.notEqual(f.review(reply.id).expectedVersion, request.expectedVersion)
  await assert.rejects(f.resume(request))
  assert.deepEqual(f.starts, [])
})
