import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

// Use dedicated question turns. Only the asking assignment should resume,
// even when several answers accumulated while its queue was paused.
async function exchange(t, modes, paused = true) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Routes', '/fixture', 'main')
  const peers = modes.map((_, i) => 'API' + i)
  seed.workers = ['Writer', ...peers].map((name) => ({ id: name, name, codex: name, chat: [] }))
  db.save(seed)
  const starts = []
  const answers = []
  let c, p
  function boot() {
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      answer: (_, result) => answers.push(result),
      async rpc(method, params) {
        if (method !== 'turn/start') return {}
        starts.push(params)
        return { turn: { id: id() } }
      },
    })
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async () => {}
    p = c.projects[0]
    client.emit('ready')
  }
  boot()
  async function act(type, fields) {
    const result = await c.action({ type, project: p.id, key: id(), ...fields })
    await flush()
    return result
  }
  async function finish(w) {
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  const task = await act('task', { worker: 'Writer', title: 'Describe the routes' })
  const [writer, ...agents] = p.workers
  const questions = []
  for (const to of peers) {
    const { message } = c.agent(p, writer, 'relay_send', {
      kind: 'question',
      to,
      text: 'Route for ' + to + '?',
    })
    questions.push(message)
    await flush()
  }
  await finish(writer)
  if (paused) await act('pauseWorker', { worker: writer.id, paused: true, expectedRevision: 0 })
  const replies = []
  for (const [index, mode] of modes.entries()) {
    const q = questions[index]
    const text = 'ORIGINAL_' + index
    if (mode === 'agent')
      c.agent(p, agents[index], 'relay_send', { kind: 'message', to: writer.id, replyTo: q, text })
    await finish(agents[index])
    let decision
    if (mode !== 'agent') {
      const issue = c.snapshot().projects[0].issues.find((i) => i.peerQuestion && i.message === q)
      const expectedAnswerVersion = issue.answerVersion
      assert.ok(expectedAnswerVersion)
      if (mode === 'ack') await act('ack', { id: q, result: text, expectedAnswerVersion })
      else {
        await act('resolve', { id: issue.id, answer: text, expectedAnswerVersion })
        decision = p.notes.find((n) => n.issue === issue.id).id
      }
    }
    const reply = p.messages.find((m) => m.replyTo === q)
    replies.push({ id: reply.id, q, text, decision })
  }

  const lookups = () => db.history(p).filter((e) => e.kind === 'lookup')
  async function deliver() {
    if (paused) {
      boot()
      await flush()
      assert.deepEqual(
        starts.map((s) => s.threadId),
        [writer.id, ...peers],
      )
      await act('pauseWorker', { worker: writer.id, paused: false, expectedRevision: 1 })
    }
    assert.deepEqual(
      starts.map((s) => s.threadId),
      [writer.id, ...peers, writer.id],
    )
    assert.equal(lookups().length, 0)
    const { input, additionalContext, clientUserMessageId } = starts.at(-1)
    const text = input.map((item) => item.text).join('\n')
    const [saved] = db.load()
    const attempt = saved.tasks.find((t) => t.id === task).attempts.at(-1)
    assert.equal(attempt.id, clientUserMessageId)
    for (const row of replies) {
      const matches = saved.messages.filter((m) => m.replyTo === row.q)
      assert.equal(matches.length, 1)
      const [reply] = matches
      assert.deepEqual(
        [reply.id, reply.text, reply.state, reply.attempt, reply.resume],
        [row.id, row.text, 'received', attempt.id, task],
      )
      assert.ok(text.includes(row.id))
      assert.equal(text.split(row.text).length, 2)
    }
    return { text, context: JSON.stringify(additionalContext), attempt }
  }
  async function read(decision, revision) {
    const run = p.workers[0].run
    await c.onRequest({
      id: id(),
      method: 'item/tool/call',
      params: {
        threadId: writer.id,
        turnId: run.turn,
        callId: id(),
        tool: 'relay_lookup',
        arguments: { id: decision, revision },
      },
    })
    assert.equal(answers.length, 1)
    assert.equal(answers[0].success, true)
    const events = lookups()
    assert.equal(events.length, 1)
    assert.equal(events[0].lookupOwner.attempt, run.key)
    assert.equal(starts.length, peers.length + 2)
    return JSON.parse(answers[0].contentItems[0].text).entry
  }
  async function nextTask() {
    await finish(p.workers[0])
    await act('task', { worker: writer.id, title: 'Independent task' })
    assert.equal(starts.length, peers.length + 3)
    const next = starts.at(-1)
    assert.match(next.input[0].text, /Independent task/)
    return JSON.stringify(next)
  }
  return { act, replies, deliver, read, nextTask }
}

for (const mode of ['resolve', 'ack', 'agent']) {
  test('immediate ' + mode + ' reply is current', async (t) => {
    const f = await exchange(t, [mode], false)
    const { text, context } = await f.deliver()
    assert.doesNotMatch(text, /Historical answer/i)
    assert.equal(context.includes('ORIGINAL_0'), mode === 'resolve')
    if (mode !== 'resolve') assert.doesNotMatch(await f.nextTask(), /ORIGINAL_0|Route for API0/)
  })
}

test('an unrelated revision cannot relabel a waiting answer with the same text', async (t) => {
  const f = await exchange(t, ['resolve'])
  const other = await f.act('note', { text: 'Route for API0? ORIGINAL_0', decision: true })
  await f.act('note', { id: other, expectedRevision: 1, text: 'Different rule' })
  const { text, attempt } = await f.deliver()
  assert.doesNotMatch(text, /Historical answer/i)
  assert.ok(attempt.brief.decisions.some((d) => d.id === f.replies[0].decision && d.revision === 1))
})

for (const displaced of [false, true]) {
  test('revised answer after restart' + (displaced ? ' outside the ten recent decisions' : ''), async (t) => {
    const f = await exchange(t, ['resolve'])
    const id = f.replies[0].decision
    await f.act('note', { id, expectedRevision: 1, text: 'INTERMEDIATE_ROUTE' })
    await f.act('note', { id, expectedRevision: 2, text: 'CURRENT_ROUTE' })
    if (displaced)
      for (let i = 0; i < 10; i++) await f.act('note', { text: 'Later rule ' + i, decision: true })
    const { text, context, attempt } = await f.deliver()
    assert.equal(context.includes('CURRENT_ROUTE'), !displaced)
    assert.equal(
      attempt.brief.decisions.some((d) => d.id === id && d.revision === 3),
      !displaced,
    )
    const entry = await f.read(id, 3)
    assert.deepEqual([entry.id, entry.revision, entry.text], [id, 3, 'CURRENT_ROUTE'])
    const next = await f.nextTask()
    assert.doesNotMatch(next, /Historical answer|ORIGINAL_0|INTERMEDIATE_ROUTE/i)
    assert.ok(!next.includes(f.replies[0].id))
    assert.match(text, /Historical answer/i)
    assert.match(text, /revised/i)
    assert.match(text, /\b(?:v|version|revision)[" :]*3\b/i)
  })
}

test('a withdrawn answer is marked only on its own part of a combined delivery', async (t) => {
  const f = await exchange(t, ['ack', 'resolve', 'resolve'])
  const [, old, current] = f.replies
  await f.act('deleteNote', { id: old.decision, expectedRevision: 1 })
  for (let i = 0; i < 10; i++) await f.act('note', { text: 'Later rule ' + i, decision: true })
  const { text, context, attempt } = await f.deliver()
  assert.deepEqual(
    attempt.deliveries,
    f.replies.map((r) => r.id),
  )
  assert.doesNotMatch(context, /ORIGINAL_/)
  assert.ok(!attempt.brief.decisions.some((d) => d.id === old.decision || d.id === current.decision))
  const [, oneOff, withdrawn, unchanged] = text.split('Your question: ')
  assert.doesNotMatch(oneOff, /Historical answer/i)
  assert.doesNotMatch(unchanged, /Historical answer/i)
  assert.ok(withdrawn.includes(old.id))
  assert.match(withdrawn, /Historical answer/i)
  assert.match(withdrawn, /withdrawn/i)
})
