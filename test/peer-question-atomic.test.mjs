import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { short } from '../server/question-title.mjs'
import { brief } from '../server/project-brief.mjs'
import { lookupNotes, teamFindings } from '../server/project-lookup.mjs'
import { requestDigest } from '../server/request-digest.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { questionSource } from '../server/message-source.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

async function waiting(
  t,
  { peers = ['B'], standalone = false, live = false, text = 'Which endpoint?' } = {},
) {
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
    const message = { kind: 'question', to, text }
    if (standalone) await act('message', { ...message, from: 'A', expectedSource: questionSource(p, 'A') })
    else c.agent(p, asker, 'relay_send', message)
    await flush()
  }
  for (const w of p.workers) {
    if (live && w === asker) continue
    if (w.run) await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  const requests = peers.map((peer) => {
    const question = p.messages.find((m) => m.to === peer)
    const issue = p.issues.find((i) => i.message === question.id && i.peerQuestion)
    return { key: id(), id: issue.id, answer: ' /' + peer + ' ' }
  })
  if (live) {
    client.answer = () => {}
    client.emit('request', {
      id: 'decision',
      method: 'item/tool/call',
      params: {
        threadId: asker.codex,
        turnId: asker.run.turn,
        tool: 'relay_decide',
        callId: id(),
        arguments: { question: 'Which version?', reason: 'Compatibility' },
      },
    })
    await flush()
    assert.equal(p.tasks.find((t) => t.id === task).status, 'blocked')
  } else if (!standalone) assert.equal(p.tasks.find((t) => t.id === task).status, 'waiting')
  return {
    db,
    starts,
    task,
    act,
    assign,
    restart,
    requests,
    version() {
      return c
        .snapshot()
        .projects.find((row) => row.id === p.id)
        .issues.find((i) => i.id === requests[0].id)?.answerVersion
    },
    async finishAsker() {
      await c.finish(p, asker, { id: asker.run.turn, status: 'completed' })
      await flush()
    },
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

for (const type of ['resolve', 'ack']) {
  function reviewed(f) {
    const [request] = f.requests
    const expectedAnswerVersion = f.version()
    assert.match(expectedAnswerVersion, /^[0-9a-f]{64}$/)
    return type === 'resolve'
      ? { ...request, expectedAnswerVersion }
      : {
          key: request.key,
          id: f.p.issues.find((i) => i.id === request.id).message,
          result: request.answer,
          expectedAnswerVersion,
        }
  }

  test(type + ' restores the exact live assignment only after the last blocker commits', async (t) => {
    const f = await waiting(t, { live: true, peers: ['B', 'C'] })
    const { p, db, act, starts } = f
    const [asker] = p.workers
    const original = asker.run
    const status = (project) => project.tasks.find((row) => row.id === f.task).status
    const decision = p.issues.find((i) => i.request === 'decision')
    const request = reviewed(f)
    // Neither the provider answer nor one of two peer answers clears the other hold.
    await act('resolve', { id: decision.id, answer: 'v2' })
    assert.equal(status(p), 'blocked')
    await act('resolve', f.requests[1])
    assert.equal(status(p), 'blocked')
    const live = structuredClone(p)
    const stored = db.load()
    f.fail('message')
    await assert.rejects(act(type, request), /answer write failed/)
    assert.deepEqual(p, live)
    assert.deepEqual(db.load(), stored)
    await f.recover()
    await act(type, request)
    await act(type, request)
    assert.equal(
      p.issues.some((i) => !i.closed),
      false,
    )
    assert.equal(status(p), 'working')
    assert.equal(status(db.load()[0]), 'working')
    assert.equal(asker.run, original)
    assert.equal(p.notes.length, type === 'ack' ? 2 : 3)
    for (const project of [p, db.load()[0]]) {
      for (const { id } of f.requests) {
        const issue = project.issues.find((i) => i.id === id)
        const reply = project.messages.find((m) => m.replyTo === issue.message)
        const shared = type === 'resolve' || id === f.requests[1].id
        const decision = project.notes.find((n) => n.issue === id)
        assert.equal(!!decision, shared)
        assert.deepEqual(issue.peerReply, { id: reply.id, decision: decision?.id ?? null })
      }
    }
    assert.equal(starts.length, 3)
    const replies = p.messages.filter((m) => m.resume === f.task)
    assert.equal(replies.length, 2)
    await f.finishAsker()
    assert.deepEqual(
      asker.run.deliveries,
      replies.reverse().map((m) => m.id),
    )
    assert.deepEqual(
      starts.map((s) => s.worker),
      ['A', 'B', 'C', 'A'],
    )
  })

  test(type + ' leaves a pending live decision in control of the original turn', async (t) => {
    const f = await waiting(t, { live: true })
    const task = f.p.tasks.find((row) => row.id === f.task)
    const decision = f.p.issues.find((i) => i.request === 'decision')
    await f.act(type, reviewed(f))
    assert.equal(task.status, 'blocked')
    assert.equal(f.db.load()[0].tasks.find((row) => row.id === f.task).status, 'blocked')
    await f.act('resolve', { id: decision.id, answer: 'v2' })
    assert.equal(task.status, 'working')
    assert.equal(f.starts.length, 2)
  })

  test(type + ' cannot revive the interrupted asking turn after restart', async (t) => {
    const f = await waiting(t, { live: true })
    const decision = f.p.issues.find((i) => i.request === 'decision')
    await f.act('resolve', { id: decision.id, answer: 'v2' })
    f.restart()
    await flush()
    const task = f.p.tasks.find((row) => row.id === f.task)
    assert.equal(task.status, 'interrupted')
    await f.act(type, reviewed(f))
    assert.equal(task.status, 'interrupted')
    assert.equal(f.starts.length, 2)
  })

  test(type + ' cannot confirm an answer with a legacy receipt for an unknown action', async (t) => {
    const f = await waiting(t)
    const request = reviewed(f)
    f.p.calls['action:' + request.key] = { result: 'another action' }
    f.db.save(f.p)
    f.restart()
    await assert.rejects(f.act(type, request), /request key/)
    assert.equal(f.p.messages[0].state, 'received')
    assert.equal(f.p.issues[0].closed, undefined)
    assert.equal(f.p.notes.length, 0)
    assert.equal(f.starts.length, 2)
  })

  test(type + ' needs a fresh review after another tab edits the asking assignment', async (t) => {
    const f = await waiting(t)
    const previous = reviewed(f)
    await f.act('editTask', { id: f.task, worker: 'A', title: 'Prepare the other endpoint', deps: [] })
    f.restart()
    await flush()
    await assert.rejects(f.act(type, previous), /changed/)
    assert.equal(f.p.messages.length, 1)
    assert.equal(f.p.messages[0].state, 'received')
    assert.equal(f.p.notes.length, 0)
    assert.equal(f.starts.length, 2)

    const current = reviewed(f)
    assert.notEqual(current.expectedAnswerVersion, previous.expectedAnswerVersion)
    await f.act(type, current)
    await f.act(type, current)
    assert.equal(f.p.messages.length, 2)
    assert.equal(f.p.messages[0].resume, f.task)
    assert.deepEqual(
      f.starts.map((s) => s.worker),
      ['A', 'B', 'A'],
    )
  })

  test(
    type + ' rejects stale peer questions, endpoints and ambiguous records before any write',
    async (t) => {
      const f = await waiting(t)
      const { p, db, task, starts } = f
      const request = reviewed(f)
      const saved = db.load()
      const history = db.history(p)
      const original = structuredClone(p)
      for (const change of [
        (q, i, a, b) => {
          p.workers.push({ ...b, id: 'C' })
          q.to = 'C'
        },
        (q) => (q.text += ' changed'),
        (q) => (q.attempt = id()),
        (q) => (q.senderAttempt = id()),
        (q) => (q.dismissed = true),
        (q) => (q.failed = true),
        (q) => (q.state = 'sent'),
        (q, i) => (i.task = undefined),
        (q, i) => (i.worker = q.to),
        (q, i) => (i.message = id()),
        (q, i) => (i.id = id()),
        (q, i) => (i.closed = 'dismissed'),
        (q, i) => (i.title += ' changed'),
        (q, i) => (i.peerQuestion = false),
        (q, i, a) => (a.role = 'Other'),
        (q, i, a, b) => (b.role = 'Other'),
        (q, i, a, b) => (b.accountId = 'other'),
        (q, i, a, b) => (b.codex = id()),
        (q, i, a, b, task) => (task.title += ' changed'),
        (q, i, a, b, task) => (task.worker = b.id),
        (q, i, a, b, task) => (task.status = 'completed'),
        (q, i, a, b, task) => (task.status = 'cancelled'),
        (q) => p.messages.unshift({ ...q, text: 'Different question' }),
        (q, i) => p.issues.push({ ...i }),
        (q, i) => p.issues.push({ ...i, id: id() }),
        (q, i, a, b, task) => p.tasks.push({ ...task }),
        () => (p.tasks = []),
        () => p.workers.pop(),
        (q, i, a) => p.workers.push({ ...a }),
        (q, i, a, b) => p.workers.push({ ...b, archived: true }),
      ]) {
        Object.assign(p, structuredClone(original))
        change(
          p.messages[0],
          p.issues[0],
          ...p.workers,
          p.tasks.find((row) => row.id === task),
        )
        const before = structuredClone(p)
        await assert.rejects(f.act(type, request), /changed|question|resolved|recipient/i, String(change))
        assert.deepEqual(p, before)
      }
      assert.deepEqual(db.load(), saved)
      assert.deepEqual(db.history(p), history)
      assert.equal(starts.length, 2)
    },
  )

  test(type + ' also refuses ambiguous escalation records for legacy clients', async (t) => {
    const f = await waiting(t)
    const {
      p,
      requests: [answer],
    } = f
    const request = type === 'ack' ? { id: p.messages[0].id, result: answer.answer } : answer
    for (const rows of [p.messages, p.issues, p.tasks, p.workers]) {
      const row = rows === p.tasks ? rows.find((t) => t.id === f.task) : rows[0]
      rows.push({ ...row })
      await assert.rejects(f.act(type, request), /changed|question/i)
      rows.pop()
    }
    assert.equal(f.starts.length, 2)
    assert.equal(p.messages[0].state, 'received')
  })

  test(
    type + ' keeps reviewed peer identity through unrelated turns, pause and exact restart replay',
    async (t) => {
      const f = await waiting(t)
      const request = reviewed(f)
      await f.assign('B')
      f.p.workers[1].chat.push({ role: 'user', id: id(), at: Date.now(), text: 'Private follow-up' })
      await f.act('pauseWorker', { worker: 'A', paused: true, expectedRevision: 0 })
      assert.equal(f.version(), request.expectedAnswerVersion)
      f.fail('message')
      await assert.rejects(f.act(type, request), /answer write failed/)
      await f.recover()
      assert.equal(f.p.messages.length, 1)
      assert.equal(f.version(), request.expectedAnswerVersion)
      const result = await f.act(type, request)
      const [reply, question] = f.p.messages
      assert.deepEqual(
        [reply.from, reply.to, reply.replyTo, reply.resume, reply.state],
        ['B', 'A', question.id, f.task, 'sent'],
      )
      assert.equal(reply.task, undefined)
      assert.equal(f.p.notes.length, type === 'resolve' ? 1 : 0)
      const receipt = f.p.calls['action:' + request.key]
      assert.equal(result, reply.id)
      assert.equal(receipt.result, reply.id)
      assert.doesNotMatch(JSON.stringify(receipt), /Which endpoint|Private follow-up|\/B/)
      // Recovery can add a separate issue for the specialist's newer turn.
      const answered = () => f.p.issues.find((i) => i.id === f.requests[0].id)
      assert.equal(answered().closed, '/B')
      const savedReply = { id: reply.id, decision: type === 'resolve' ? f.p.notes[0].id : null }
      assert.deepEqual(answered().peerReply, savedReply)
      f.restart()
      assert.equal(await f.act(type, request), result)
      assert.deepEqual(answered().peerReply, savedReply)
      await assert.rejects(f.act(type, { ...request, expectedAnswerVersion: 'different' }))
      assert.equal(f.p.messages.length, 2)
      await f.act('pauseWorker', { worker: 'A', paused: false, expectedRevision: 1 })
      assert.deepEqual(
        f.starts.map((s) => s.worker),
        ['A', 'B', 'B', 'A'],
      )
      assert.equal(f.p.messages[0].state, 'received')
    },
  )
}

test('a reviewed standalone receipt needs a live escalation and an exact, version-aware retry key', async (t) => {
  const f = await waiting(t, { standalone: true })
  const { p, act } = f
  const q = p.messages[0]
  const request = {
    type: 'ack',
    project: p.id,
    key: id(),
    id: q.id,
    result: 'Reviewed',
    expectedAnswerVersion: f.version(),
  }
  assert.match(request.expectedAnswerVersion, /^[0-9a-f]{64}$/)
  const op = 'action:' + request.key
  for (const receipt of [
    { result: request.key },
    { result: request.key, messageRequest: requestDigest(request) },
  ]) {
    p.calls[op] = receipt
    await assert.rejects(act('ack', request), /request key/)
  }
  delete p.calls[op]
  await assert.rejects(act('ack', { ...request, key: q.id }), /request key/)
  const [issue] = p.issues.splice(0)
  await assert.rejects(act('ack', request), /changed/)
  assert.equal(p.messages.length, 1)
  p.issues.push(issue)
  assert.equal(await act('ack', request), request.key)
  assert.equal(p.messages[0].resume, undefined)
  assert.equal(p.messages[0].replyTo, q.id)
  assert.deepEqual(
    f.starts.map((s) => s.worker),
    ['B', 'A'],
  )
})

test('short titles preserve whole characters at either side of the limit', () => {
  const prefix = 'x'.repeat(97)
  assert.equal(short(prefix + '🧭xx'), prefix + '🧭…')
  assert.equal(short(prefix + 'x🧭'), prefix + 'x🧭')
  assert.equal(short(prefix + 'xx🧭'), prefix + 'xx…')
})

test('an emoji crossing the question title boundary cannot hide an answer from a fresh worker', async (t) => {
  for (const legacy of [false, true]) {
    const prefix = 'x'.repeat(98)
    const text = prefix + '🧭 Which endpoint?'
    const f = await waiting(t, { text })
    const [issue] = f.p.issues
    assert.equal(issue.title, prefix + '…')
    if (legacy) {
      // Older builds could leave this open request in storage.
      issue.title = text.slice(0, 99) + '…'
      assert.equal(issue.title.isWellFormed(), false)
      f.db.save(f.p)
    }
    f.restart()
    const request = { ...f.requests[0], expectedAnswerVersion: f.version() }
    await f.act('resolve', request)
    await f.act('resolve', request)
    const saved = f.db.load()[0]
    assert.equal(saved.notes.length, 1)
    const [note] = saved.notes
    assert.equal(note.text, prefix + '… /B')
    assert.deepEqual(brief(saved).decisions, [note.text])
    assert.equal(teamFindings(saved)[0].text, note.text)
    assert.equal(lookupNotes(saved, { query: '/B' }).matches[0].id, note.id)
    assert.equal(lookupNotes(saved, { id: note.id, revision: 1 }).entry.text, note.text)
    assert.equal(saved.messages.find((m) => m.id === issue.message).text, text)
    assert.deepEqual(
      f.starts.map((s) => s.worker),
      ['A', 'B', 'A'],
    )
  }
})
