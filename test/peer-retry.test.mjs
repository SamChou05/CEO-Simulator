import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { peerKey } from '../server/peer-command.mjs'
import { Store, makeProject, id } from '../server/store.mjs'

const handoff = { kind: 'handoff', to: 'B', text: 'Contract ready', files: 'api.ts', remaining: 'Test' }

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Review', '/fixture', 'main')
  project.workers = ['A', 'B', 'C'].map((key) => ({ name: key, id: key, codex: key, chat: [] }))
  db.save(project)
  let c, client, p
  const starts = []
  const steers = []
  const restart = () => {
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, args) => {
      if (method === 'turn/start') {
        starts.push(args.threadId)
        return { turn: { id: id() } }
      }
      if (method === 'turn/steer') steers.push(args.threadId)
      return {}
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {}
    p = c.projects[0]
    client.emit('ready')
  }
  restart()
  const act = async (type, args) => {
    const result = await c.action({ type, key: id(), project: p.id, ...args })
    await flush()
    return result
  }
  const task = (worker = 'A') => act('task', { worker, title: 'Build ' + worker })
  const tool = (args, callId = 'send', name = 'relay_send', w = p.workers[0]) => {
    let reply
    client.answer = (_, output) => (reply = output)
    client.emit('request', {
      id: id(),
      method: 'item/tool/call',
      params: { threadId: w.codex, turnId: w.run.turn, callId, tool: name, arguments: args },
    })
    return reply
  }
  return {
    db,
    starts,
    steers,
    restart,
    act,
    task,
    tool,
    get p() {
      return p
    },
    get c() {
      return c
    },
  }
}

for (const delivery of ['report', 'deferred', 'immediate', 'other agent']) {
  test('a waiting lead receives the chosen delivery exactly once · ' + delivery, async (t) => {
    const f = fixture(t)
    const [lead, builder] = f.p.workers
    lead.lead = true
    const parent = await f.task()
    await f.c.agent(f.p, lead, 'relay_delegate', { to: 'B', goal: 'Implement the contract' })
    const finish = async (worker) => {
      worker.run.output = 'Result from ' + worker.name
      await f.c.finish(f.p, worker, { id: worker.run.turn, status: 'completed' })
      await flush()
    }
    await finish(lead)
    assert.equal(f.p.tasks[0].status, 'waiting')
    const send = (args) => f.tool({ ...handoff, to: 'A', ...args }, 'result', 'relay_send', builder)
    const unconfirmed = send({})
    assert.equal(unconfirmed.success, false)
    assert.match(unconfirmed.contentItems[0].text, /final answer automatically/)
    await flush()
    assert.equal(f.db.load()[0].messages.length, 0)
    assert.deepEqual(f.starts, ['A', 'B'])
    if (delivery !== 'report') {
      const choice = delivery === 'other agent' ? { to: 'C' } : { defer: delivery === 'deferred' }
      const response = send(choice)
      assert.equal(response.success, true)
      assert.deepEqual(send(choice), response)
      await flush()
      assert.equal(f.p.messages.length, 1)
      assert.equal(f.p.messages[0].state, delivery === 'deferred' ? 'sent' : 'received')
      if (delivery !== 'deferred') {
        assert.deepEqual(f.starts, ['A', 'B', delivery === 'immediate' ? 'A' : 'C'])
        return
      }
    }
    await finish(builder)
    assert.equal(lead.run.task, parent)
    if (delivery === 'deferred') assert.equal(f.p.messages[0].state, 'received')
    await finish(lead)
    assert.equal(f.p.tasks[0].status, 'completed')
    assert.deepEqual(f.starts, ['A', 'B', 'A'])
    assert.equal(f.p.usage.roots['task:' + parent].total, 3)
  })
}

test('a crash after the first durable handoff cannot create a second delivery on resume', async (t) => {
  const f = fixture(t)
  const parent = await f.task()
  f.c.changed = () => {
    throw new Error('Lost connection immediately after commit')
  }
  f.tool(handoff)
  const [sent] = f.db.load()[0].messages
  assert.equal(sent.state, 'sent')
  f.restart()
  await flush()
  await f.act('resume', { id: parent })
  const result = f.tool(handoff)
  await flush()
  assert.equal(result.success, true)
  assert.equal(f.p.messages.length, 1)
  assert.equal(JSON.parse(result.contentItems[0].text).message, sent.id)
  assert.deepEqual(f.starts, ['A', 'B', 'A'])
  assert.deepEqual(f.steers, [])
})

test('a changed recipient or command under a previous call ID cannot receive unrelated success', async (t) => {
  const f = fixture(t)
  await f.task()
  const first = f.tool(handoff)
  assert.equal(first.success, true)
  assert.equal(f.tool({ ...handoff, to: 'C' }).success, false)
  assert.equal(f.tool({ id: 'unrelated', result: 'Ignored' }, 'send', 'relay_ack').success, false)
  assert.equal(f.tool({ text: 'different tool' }, 'send', 'relay_note').success, false)
  assert.equal(f.p.notes.length, 0)
  assert.equal(f.p.messages.length, 1)
})

test('a mismatched tool receipt cannot claim a real message was sent', async (t) => {
  const f = fixture(t)
  await f.task()
  const first = f.tool({ text: 'Before' }, 'collision', 'relay_note')
  assert.equal(first.success, true)
  const result = f.tool(handoff, 'collision')
  assert.equal(result.success, false)
  assert.equal(f.p.messages.length, 0)
})

test('a retry keeps the original recipient after a rename and avoids resending the handoff on new work', async (t) => {
  const f = fixture(t)
  await f.task()
  const first = f.tool(handoff)
  await flush()
  const [a, b, c] = f.p.workers
  b.name = 'Former B'
  c.name = 'B'
  const reordered = Object.fromEntries(Object.entries(handoff).reverse())
  assert.deepEqual(f.tool(reordered), first)
  assert.equal(f.p.messages[0].to, b.id)
  assert.equal(f.p.messages.length, 1)
  await f.c.finish(f.p, a, { id: a.run.turn, status: 'completed' })
  await f.task()
  assert.equal(f.tool(handoff).success, false)
  assert.equal(f.p.messages.length, 1)
  assert.deepEqual(f.starts, ['A', 'B', 'A'])
})

async function dedicatedQuestion(t, imported = false, askerName = 'A') {
  const f = fixture(t)
  f.p.workers[0].name = askerName
  const task = await f.task()
  const [asker, specialist] = f.p.workers
  if (imported) specialist.imported = true
  f.tool({ to: 'B', kind: 'question', text: 'Which endpoint?' })
  await flush()
  const [question] = f.p.messages
  const finish = (w) => f.c.finish(f.p, w, { id: w.run.turn, status: 'completed' })
  return { f, task, asker, specialist, question, finish }
}

for (const phase of ['active', 'finishing', 'waiting']) {
  test('a fast peer reply resumes the asking assignment once when ' + phase, async (t) => {
    const { f, task, asker, specialist, question, finish } = await dedicatedQuestion(t)
    const first = asker.run
    const checkout = phase === 'finishing' && Promise.withResolvers()
    if (phase === 'waiting') await finish(asker)
    if (checkout) f.c.observeCheckout = () => checkout.promise
    const pending = checkout && finish(asker)

    const message = { kind: 'message', to: 'A', text: '/profile' }
    const unbound = f.tool(message, 'answer', 'relay_send', specialist)
    assert.equal(unbound.success, false)
    assert.match(unbound.contentItems[0].text, /replyTo/)
    assert.ok(unbound.contentItems[0].text.includes(question.id))
    assert.equal(question.state, 'received')
    assert.equal(f.db.load()[0].messages.length, 1)
    const answer = () => f.tool({ ...message, replyTo: question.id }, 'answer', 'relay_send', specialist)
    const result = answer()
    assert.equal(result.success, true)
    assert.deepEqual(answer(), result)
    await flush()
    assert.deepEqual(f.steers, [])
    const [reply] = f.p.messages
    assert.equal(question.state, 'acted')
    assert.equal(reply.resume, task)
    if (phase !== 'waiting') {
      assert.equal(asker.run, first)
      assert.deepEqual(f.starts, ['A', 'B'])
      assert.equal(reply.state, 'sent')
      if (checkout) checkout.resolve({ branch: 'main', dirty: false })
      await (pending || finish(asker))
      await flush()
    }
    assert.equal(asker.run.task, task)
    assert.equal(asker.run.delivery, reply.id)
    assert.equal(reply.state, 'received')
    assert.deepEqual(answer(), result)
    specialist.run.output = message.text
    await finish(specialist)
    await finish(asker)
    f.restart()
    await flush()
    assert.deepEqual(f.starts, ['A', 'B', 'A'])
    assert.equal(f.p.messages.length, 2)
    assert.equal(f.p.tasks[0].status, 'completed')
    assert.equal(f.p.tasks[0].attempts.length, 2)
    assert.equal(f.p.usage.roots['task:' + task].total, 3)
    assert.deepEqual(f.p.issues, [])
  })
}

test('a rejected message still permits a single answer in the specialist’s final response', async (t) => {
  const { f, asker, specialist, question, finish } = await dedicatedQuestion(t)
  await finish(asker)
  const note = { kind: 'message', to: 'A', text: '/profile' }
  assert.equal(f.tool(note, 'answer', 'relay_send', specialist).success, false)
  specialist.run.output = note.text
  await finish(specialist)
  await flush()
  assert.equal(f.p.messages.length, 2)
  assert.equal(f.p.messages[0].replyTo, question.id)
  assert.equal(asker.run.delivery, f.p.messages[0].id)
  assert.deepEqual(f.starts, ['A', 'B', 'A'])
})

test('an unlinked immediate handoff cannot wake the asker twice alongside final prose', async (t) => {
  const { f, asker, specialist, question, finish } = await dedicatedQuestion(t)
  await finish(asker)
  const send = f.tool({ ...handoff, to: 'A' }, 'report', 'relay_send', specialist)
  await flush()
  specialist.run.output = handoff.text
  await finish(specialist)
  await flush()
  await finish(asker)
  await flush()
  assert.deepEqual(f.starts, ['A', 'B', 'A'])
  assert.equal(send.success, false)
  assert.match(send.contentItems[0].text, /replyTo/)
  assert.equal(f.p.messages.length, 2)
  assert.equal(f.p.messages[0].replyTo, question.id)
  assert.equal(question.result, handoff.text)
})

test('a specialist can hand off to a peer, defer a separate handoff and answer by ID', async (t) => {
  const { f, asker, specialist, question, finish, task } = await dedicatedQuestion(t)
  await finish(asker)
  const send = (key, args) => f.tool({ ...handoff, ...args }, key, 'relay_send', specialist)
  assert.equal(send('third', { to: 'C' }).success, true)
  assert.equal(send('later', { to: 'A', defer: true, text: 'Separate update' }).success, true)
  await flush()
  assert.deepEqual(f.starts, ['A', 'B', 'C'])
  assert.equal(question.state, 'received')
  const answer = () => send('answer', { to: 'A', replyTo: question.id })
  const result = answer()
  assert.equal(result.success, true)
  assert.deepEqual(answer(), result)
  specialist.run.output = 'Already answered'
  await finish(specialist)
  await flush()
  const [reply, later, third] = f.p.messages
  assert.equal(third.state, 'received')
  assert.equal(later.defer, true)
  assert.equal(later.state, 'received')
  assert.equal(later.attempt, asker.run.key)
  assert.equal(reply.replyTo, question.id)
  assert.equal(reply.resume, task)
  assert.equal(asker.run.delivery, reply.id)
  assert.equal(question.result, handoff.text)
  await finish(asker)
  await flush()
  assert.deepEqual(f.starts, ['A', 'B', 'C', 'A'])
  assert.deepEqual(f.steers, [])
})

test('a question specialist can contact a third worker and defer a separate finding to the asker', async (t) => {
  const { f, specialist: b, question } = await dedicatedQuestion(t)
  const note = { kind: 'message', text: 'The docs moved' }
  assert.equal(f.tool({ ...note, to: 'C' }, 'third', 'relay_send', b).success, true)
  assert.equal(f.tool({ ...note, to: 'A', defer: true }, 'later', 'relay_send', b).success, true)
  await flush()
  assert.deepEqual(f.starts, ['A', 'B', 'C'])
  assert.equal(question.state, 'received')
  assert.deepEqual(f.steers, [])
  await f.act('chat', { worker: b.id, text: 'Also coordinate the documentation change' })
  assert.equal(f.tool({ ...note, to: 'A' }, 'new-input', 'relay_send', b).success, true)
  await flush()
  assert.deepEqual(f.steers, ['B', 'A'])
})

test('an imported final-line send without replyTo goes to review and a corrected retry resumes once', async (t) => {
  const { f, asker: a, specialist: b, question, finish } = await dedicatedQuestion(t, true)
  await finish(a)
  const respond = async (replyTo) => {
    const args = { kind: 'message', to: 'A', text: '/profile', replyTo }
    b.run.output = 'RELAY_' + b.run.key + ' ' + JSON.stringify({ tool: 'relay_send', arguments: args })
    await finish(b)
    await flush()
  }
  await respond()
  assert.equal(f.p.messages.length, 1)
  assert.equal(f.p.issues.length, 1)
  assert.match(f.p.issues[0].reason, /replyTo/)
  assert.deepEqual(f.starts, ['A', 'B'])
  await f.act('resolve', { id: f.p.issues[0].id, answer: 'Resume' })
  await respond(question.id)
  assert.equal(question.state, 'acted')
  assert.equal(a.run.delivery, f.p.messages[0].id)
  assert.deepEqual(f.starts, ['A', 'B', 'B', 'A'])
})

test('a failed answer write cannot consume the question, close a live issue or wake the asking assignment', async (t) => {
  const f = fixture(t)
  const parent = await f.task()
  await f.task('B')
  const [a, b] = f.p.workers
  f.tool({ to: 'B', kind: 'question', text: 'Which endpoint?' })
  await flush()
  const [question] = f.p.messages
  await f.c.finish(f.p, a, { id: a.run.turn, status: 'completed' })
  await f.c.finish(f.p, b, { id: b.run.turn, status: 'completed' })
  await flush()
  const issue = f.p.issues.find((i) => i.peerQuestion && i.message === question.id)
  assert.ok(issue)
  await f.task('B')
  const reply = { kind: 'message', to: 'A', replyTo: question.id, text: '/profile' }
  const answer = () => f.tool(reply, 'answer', 'relay_send', b)
  f.db.db.exec(`CREATE TRIGGER fail BEFORE INSERT ON history
      BEGIN SELECT RAISE(ABORT, 'reply write failed'); END`)
  const failed = answer()
  assert.equal(failed.success, false)
  assert.match(failed.contentItems[0].text, /reply write failed/)
  assert.equal(question.state, 'received')
  assert.equal(issue.closed, undefined)
  assert.equal(f.p.messages.length, 1)
  assert.equal(f.db.load()[0].messages.length, 1)
  assert.equal(a.run, null)
  f.db.db.exec('DROP TRIGGER fail')
  const result = answer()
  assert.equal(result.success, true)
  assert.deepEqual(answer(), result)
  await flush()
  assert.equal(question.state, 'acted')
  assert.equal(issue.closed, reply.text)
  assert.equal(a.run.task, parent)
  assert.equal(f.p.messages.length, 2)
  assert.deepEqual(f.starts, ['A', 'B', 'B', 'A'])
})

test('an acknowledgement is durable across retries and cannot silently acknowledge a second message', async (t) => {
  const f = fixture(t)
  await f.task()
  const task = await f.task('B')
  f.tool(handoff)
  await flush()
  f.tool({ ...handoff, text: 'Second' }, 'next')
  await flush()
  const [second, first] = f.p.messages
  const ack = (message) => f.tool({ id: message.id, result: 'Verified' }, 'ack', 'relay_ack', f.p.workers[1])
  const result = ack(first)
  assert.equal(result.success, true)
  assert.equal(first.state, 'acted')
  assert.equal(ack(second).success, false)
  assert.equal(second.state, 'received')
  f.restart()
  await f.act('resume', { id: task })
  assert.deepEqual(ack(first), result)
  assert.equal(ack(second).success, false)
  assert.equal(f.p.messages[0].state, 'received')
  assert.equal(f.db.history(f.p).filter((e) => e.ref === first.id && e.text.startsWith('Acted')).length, 1)
})

test('ambiguous legacy receipts and forged message keys cannot redirect retries', async (t) => {
  const f = fixture(t)
  await f.task()
  const first = f.tool(handoff)
  f.p.calls['tool:A:legacy'] = first
  assert.deepEqual(f.tool(handoff, 'legacy'), first)
  assert.equal(f.tool({ ...handoff, to: 'C' }, 'legacy').success, false)
  assert.equal(f.tool({ ...handoff, key: f.p.messages[0].id }, 'forged').success, false)
  assert.equal(f.p.messages.length, 1)
  await flush()
})

test('lost tool response survives a reconnect and a finishing turn cannot replay it', async (t) => {
  const f = fixture(t)
  const parent = await f.task()
  const invoke = () =>
    f.c.onRequest({
      method: 'item/tool/call',
      id: id(),
      params: {
        threadId: 'A',
        turnId: f.p.workers[0].run.turn,
        callId: 'lost',
        tool: 'relay_send',
        arguments: handoff,
      },
    })
  f.c.client.answer = () => {
    throw new Error('Codex is offline')
  }
  await assert.doesNotReject(invoke())
  await flush()
  f.restart()
  await f.act('resume', { id: parent })
  const result = f.tool(handoff, 'lost')
  assert.equal(result.success, true)
  assert.equal(f.p.messages.length, 1)
  assert.equal(JSON.parse(result.contentItems[0].text).message, f.p.messages[0].id)
  assert.deepEqual(f.steers, [])

  const a = f.p.workers[0]
  const observing = Promise.withResolvers()
  f.c.observeCheckout = () => observing.promise
  const finishing = f.c.finish(f.p, a, { id: a.run.turn, status: 'completed' })
  let rejected
  f.c.client.send = (packet) => {
    rejected = packet.error
  }
  await invoke()
  assert.match(rejected.message, /active turn/)
  observing.resolve({ branch: 'main', dirty: false })
  await finishing
  assert.equal(f.p.messages.length, 1)
})

test('an independent delivery on the same worker never inherits another delivery’s handoff receipt', async (t) => {
  const f = fixture(t)
  const incoming = () => f.act('message', { to: 'A', kind: 'message', text: 'Investigate' })
  const first = await incoming()
  const a = f.p.workers[0]
  assert.equal(a.run.delivery, first)
  const response = f.tool(handoff)
  assert.equal(response.success, true)
  assert.deepEqual(f.tool(handoff), response)
  await flush()
  await f.c.finish(f.p, a, { id: a.run.turn, status: 'completed' })
  const second = await incoming()
  assert.equal(a.run.delivery, second)
  assert.equal(f.tool(handoff).success, false)
  assert.equal(f.p.messages.filter((m) => m.from === 'A').length, 1)
  assert.deepEqual(f.starts, ['A', 'B', 'A'])
})

async function rejectedReply(t, reason) {
  const { f, task, asker, specialist, question, finish } = await dedicatedQuestion(t, false, 'Docs')
  await finish(asker)
  if (reason === 'rename') {
    await f.act('editWorker', { id: 'A', name: 'Writer', role: 'Writer' })
    await f.act('editWorker', { id: 'C', name: 'Docs', role: 'Writer' })
  } else {
    f.db.db.exec(`CREATE TEMP TRIGGER reject_reply BEFORE INSERT ON history
      BEGIN SELECT RAISE(ABORT, 'answer write failed'); END`)
  }
  const answer = (to) =>
    f.tool(
      { kind: 'message', to, text: '/profile', replyTo: question.id },
      'answer',
      'relay_send',
      specialist,
    )
  const failure = answer('Docs')
  if (reason !== 'rename') f.db.db.exec('DROP TRIGGER reject_reply')
  assert.equal(failure.success, false)
  assert.match(
    failure.contentItems[0].text,
    reason === 'rename' ? /recipient changed/ : /answer write failed/,
  )
  assert.equal(question.state, 'received')
  const [saved] = f.db.load()
  assert.equal(saved.messages.length, 1)
  assert.equal(saved.calls[peerKey(specialist, 'answer')], undefined)
  assert.deepEqual(f.starts, ['A', 'B'])
  specialist.run.output = 'I finished checking the documentation.'
  return { f, task, question, specialist, answer, finish }
}

for (const reason of ['write', 'rename']) {
  test('a rejected explicit reply cannot publish status prose after ' + reason, async (t) => {
    const { f, question, specialist, finish, task } = await rejectedReply(t, reason)
    await finish(specialist)
    await flush()
    const [saved] = f.db.load()
    assert.equal(saved.messages.find((m) => m.id === question.id).result, undefined)
    assert.equal(saved.messages[0].state, 'received')
    assert.equal(saved.messages.length, 1)
    assert.deepEqual(f.starts, ['A', 'B'])
    const issue = saved.issues.find((i) => i.peerQuestion && !i.closed && i.message === question.id)
    assert.ok(issue)
    f.restart()
    await flush()
    assert.deepEqual(f.starts, ['A', 'B'])
    // Another worker now owns the asker's name in the saved escalation.
    const [asker] = f.p.workers
    const previousName = asker.name
    await f.act('editWorker', { id: 'A', name: 'Editor', role: 'Writer' })
    await f.act('editWorker', { id: 'C', name: previousName, role: 'Writer' })
    const current = f.c.snapshot().projects[0].issues.find((i) => i.id === issue.id)
    assert.match(current.reason, /No linked answer/)
    assert.equal(f.db.load()[0].issues.find((i) => i.id === issue.id).reason, issue.reason)
    const decision = {
      id: issue.id,
      expectedAnswerVersion: current.answerVersion,
      answer: '/profile',
      key: id(),
    }
    await f.act('resolve', decision)
    await f.act('resolve', decision)
    const [reply, original] = f.p.messages
    assert.deepEqual(
      [reply.replyTo, reply.to, reply.resume, original.result],
      [question.id, 'A', task, '/profile'],
    )
    await finish(f.p.workers[0])
    f.restart()
    await f.act('resolve', decision)
    assert.equal(f.p.messages.length, 2)
    assert.deepEqual(f.starts, ['A', 'B', 'A'])
    assert.deepEqual(f.steers, [])
  })

  test('retry by exact recipient ID after rejected explicit reply · ' + reason, async (t) => {
    const { f, question, specialist, answer, finish, task } = await rejectedReply(t, reason)
    const unlinked = f.tool(
      { kind: 'message', to: 'A', text: 'Another update' },
      'other',
      'relay_send',
      specialist,
    )
    assert.equal(unlinked.success, false)
    const receipt = answer('A')
    assert.equal(receipt.success, true)
    assert.deepEqual(answer('A'), receipt)
    await finish(specialist)
    await flush()
    const [reply] = f.p.messages
    assert.equal(JSON.parse(receipt.contentItems[0].text).message, reply.id)
    assert.deepEqual(
      [reply.replyTo, reply.to, reply.resume, question.result],
      [question.id, 'A', task, '/profile'],
    )
    await finish(f.p.workers[0])
    f.restart()
    await flush()
    assert.equal(f.p.messages.length, 2)
    assert.deepEqual(f.starts, ['A', 'B', 'A'])
    assert.deepEqual(f.steers, [])
    assert.deepEqual(f.p.calls[peerKey(specialist, 'answer')].response, receipt)
  })
}
