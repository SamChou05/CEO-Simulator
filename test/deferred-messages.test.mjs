import { questionSource } from '../server/message-source.mjs'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { tools } from '../server/codex.mjs'
import { Store, makeProject, id } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

const context = (turn) =>
  Object.values(turn.additionalContext)
    .map((entry) => entry.value)
    .join('')

function fixture(t, demo = false) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Findings', '/fixture', 'main')
  project.demo = demo
  project.workers = ['A', 'B', 'C'].map((name) => ({
    name,
    id: name,
    codex: demo ? undefined : name,
    chat: [],
  }))
  db.save(project)
  const starts = []
  const steers = []
  let client, c, p
  const boot = () => {
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, args) => {
      if (method === 'turn/start') {
        starts.push(args)
        if (client.start) return client.start.promise
        return { turn: { id: id() } }
      }
      if (method === 'turn/steer') steers.push(args)
      return {}
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => client.bind?.promise
    p = c.projects[0]
    client.emit('ready')
  }
  boot()
  const worker = (key) => p.workers.find((w) => w.id === key)
  const act = async (type, args) => {
    const result = await c.action({ type, key: id(), project: p.id, ...args })
    await flush()
    return result
  }
  const assign = (worker = 'B') => act('task', { worker, title: 'Build ' + worker })
  const send = (args = {}) =>
    act('message', { to: 'B', kind: 'message', text: 'Use profileId', defer: true, ...args })
  const tool = (name, tool, args, callId = id()) => {
    const w = worker(name)
    let result
    client.answer = (_, output) => (result = output)
    client.emit('request', {
      id: id(),
      method: 'item/tool/call',
      params: { threadId: w.codex, turnId: w.run.turn, callId, tool, arguments: args },
    })
    return result
  }
  const finish = async (name = 'B', status = 'completed') => {
    const w = worker(name)
    await c.finish(p, w, { id: w.run.turn, status })
    await flush()
  }
  return {
    act,
    assign,
    send,
    tool,
    finish,
    worker,
    starts,
    steers,
    restart: async () => {
      boot()
      await flush()
    },
    message: (key) => p.messages.find((m) => m.id === key),
    snapshot: () => c.snapshot().projects[0],
    history: () => db.history(p),
    saved: () => db.load()[0],
    get p() {
      return p
    },
    get client() {
      return client
    },
  }
}

test('deferred findings wait through idle time, a dedicated peer turn and unrelated work, then arrive in order', async (t) => {
  const f = fixture(t)
  const key = id()
  const first = await f.send({ key })
  assert.equal(await f.send({ key }), first)
  await f.assign('C')
  assert.deepEqual(
    f.starts.map((s) => s.threadId),
    ['C'],
  )
  assert.doesNotMatch(context(f.starts[0]), /profileId/)
  await f.finish('C')
  await f.send({ kind: 'message', text: 'Immediate review', defer: false })
  assert.equal(f.starts[1].input[0].text.includes('Immediate review'), true)
  assert.doesNotMatch(context(f.starts[1]), /profileId/)
  const second = await f.send({
    from: 'A',
    kind: 'handoff',
    text: 'Types done',
    files: 'types.ts',
    remaining: 'Wire schema',
  })
  assert.deepEqual(f.steers, [])
  await f.finish()
  await f.restart()
  assert.equal(f.starts.length, 2)
  assert.equal(f.message(first).state, 'sent')
  assert.deepEqual(f.p.issues, [])
  await f.assign()
  const start = f.starts[2]
  assert.equal(start.input[0].text, 'Build B')
  assert.match(context(start), /profileId[\s\S]*Types done[\s\S]*types.ts[\s\S]*Wire schema/)
  const attempt = f.p.tasks.at(-1).attempts[0]
  assert.deepEqual(attempt.deferred, [first, second])
  assert.equal(attempt.deliveries, undefined)
  assert.equal(f.worker('B').run.delivery, undefined)
  assert.equal(f.snapshot().usage.roots.find((x) => x.root === 'task:' + f.p.tasks.at(-1).id)?.peer, 0)
  for (const key of [first, second]) {
    assert.equal(f.message(key).state, 'received')
    assert.equal(f.message(key).attempt, attempt.id)
    assert.equal(f.worker('B').chat.filter((c) => c.id === key).length, 1)
    assert.equal(f.history().filter((e) => e.ref === key && e.text.startsWith('Received')).length, 1)
  }
  assert.equal(f.tool('B', 'relay_ack', { id: second, result: 'Schema verified' }).success, true)
  assert.equal(f.message(second).state, 'acted')
  assert.equal(f.message(first).state, 'received')
  await f.finish()
  await f.restart()
  await f.assign()
  assert.doesNotMatch(context(f.starts[3]), /profileId|Types done/)
})

test('real relay_send supports opt-in deferred findings without steering or interrupting active work', async (t) => {
  const f = fixture(t)
  const schema = tools.find((x) => x.name === 'relay_send').inputSchema
  assert.equal(schema.properties.defer.type, 'boolean')
  assert.ok(!schema.required.includes('defer'))
  await f.assign('A')
  await f.assign()
  const call = id()
  const args = { to: 'B', kind: 'message', text: 'Field renamed', defer: true }
  const result = f.tool('A', 'relay_send', args, call)
  assert.equal(result.success, true)
  assert.deepEqual(f.tool('A', 'relay_send', args, call), result)
  assert.equal(f.p.messages.length, 1)
  const [m] = f.p.messages
  assert.equal(m.createdByUser, false)
  assert.equal(m.state, 'sent')
  assert.equal(f.tool('B', 'relay_ack', { id: m.id, result: 'Not received yet' }).success, false)
  assert.equal(f.tool('A', 'relay_send', { ...args, kind: 'question' }).success, false)
  await f.finish('A')
  await f.finish()
  assert.deepEqual(f.steers, [])
  assert.equal(f.starts.length, 2)
  assert.deepEqual(f.snapshot().issues, [])
  await f.assign()
  assert.equal(m.state, 'received')
  assert.match(context(f.starts.at(-1)), /Field renamed/)
  assert.ok(!f.p.peerGuards)
})

test('unattempted deferred messages can be dismissed so an idle recipient can archive', async (t) => {
  const f = fixture(t)
  const message = await f.send()
  await f.restart()
  await assert.rejects(f.act('archive', { id: 'B' }), /outstanding messages/)
  const key = id()
  await f.act('dismissDeferred', { id: message, key })
  await f.act('dismissDeferred', { id: message, key })
  await assert.rejects(f.act('dismissDeferred', { id: message }), /no longer/)
  await f.act('archive', { id: 'B' })
  await f.restart()
  assert.equal(f.message(message).dismissed, true)
  assert.equal(f.message(message).state, 'sent')
  assert.equal(f.worker('B').archived, true)
  assert.equal(f.starts.length, 0)
})

test('questions and answers cannot be deferred or dismissed as routine findings', async (t) => {
  const f = fixture(t)
  await assert.rejects(f.send({ defer: 'yes' }), /boolean/)
  await assert.rejects(f.send({ kind: 'question' }), /immediate/)
  const question = await f.send({
    from: 'A',
    kind: 'question',
    defer: false,
    expectedSource: questionSource(f.p, 'A'),
  })
  assert.equal(f.message(question).state, 'received')
  await assert.rejects(f.send({ from: 'B', to: 'A', replyTo: question }), /immediate/)
  await assert.rejects(f.act('dismissDeferred', { id: question }), /no longer/)
  assert.equal(f.message(question).state, 'received')
  await f.send({ from: 'B', to: 'A', replyTo: question, defer: false })
  assert.equal(f.message(question).state, 'acted')
})

test('a pre-dispatch pause leaves the queue untouched and only current messages are reserved', async (t) => {
  const f = fixture(t)
  const old = await f.send({ text: 'Obsolete' })
  const gate = (f.client.bind = Promise.withResolvers())
  await f.assign()
  assert.ok(!f.message(old).attempt)
  await f.act('pause', { paused: true })
  gate.resolve()
  await flush()
  assert.equal(f.starts.length, 0)
  const kept = await f.send()
  await f.act('dismissDeferred', { id: old })
  await f.act('pause', { paused: false })
  assert.equal(f.starts.length, 1)
  assert.doesNotMatch(context(f.starts[0]), /Obsolete/)
  assert.equal(f.message(kept).state, 'received')
  assert.ok(!f.message(old).receivedAt)
})

test('the reservation is durable before start, rejects stale dismissal and excludes later arrivals', async (t) => {
  const f = fixture(t)
  const due = await f.send()
  const gate = (f.client.start = Promise.withResolvers())
  await f.assign()
  const saved = f.saved()
  assert.equal(saved.messages[0].attempt, saved.tasks[0].attempts[0].id)
  assert.equal(saved.messages[0].state, 'sent')
  await assert.rejects(f.act('dismissDeferred', { id: due }), /no longer/)
  const later = await f.send({ text: 'After dispatch' })
  delete f.client.start
  gate.resolve({ turn: { id: 'confirmed' } })
  await flush()
  assert.equal(f.message(due).state, 'received')
  assert.equal(f.message(later).state, 'sent')
  assert.deepEqual(f.steers, [])
  await f.act('interrupt', { worker: 'B', expectedTurnId: 'confirmed' })
  await f.finish('B', 'interrupted')
  await f.restart()
  await f.act('resume', { id: f.p.tasks[0].id })
  assert.doesNotMatch(context(f.starts[1]), /profileId/)
  assert.match(context(f.starts[1]), /After dispatch/)
  assert.equal(f.message(later).state, 'received')
})

test('demo deliveries follow actual assignment starts while normal messages arrive immediately', async (t) => {
  const f = fixture(t, true)
  const first = await f.assign()
  const held = await f.send()
  const direct = await f.send({ defer: false })
  await f.assign()
  assert.equal(f.message(direct).state, 'received')
  assert.equal(f.message(held).state, 'sent')
  await f.act('complete', { id: first })
  assert.equal(f.message(held).state, 'received')
  assert.equal(f.worker('B').chat.filter((m) => m.id === held).length, 1)
  assert.deepEqual(f.starts, [])
  assert.deepEqual(f.steers, [])
})

test('stopping a rapid exchange leaves routine findings outside the held set in both directions', async (t) => {
  const f = fixture(t)
  await f.assign('A')
  await f.assign()
  const next = (name, to, defer) => {
    const result = f.tool(name, 'relay_send', { to, kind: 'message', text: 'from ' + name, defer })
    assert.equal(result.success, true)
    return JSON.parse(result.contentItems[0].text).message
  }
  const first = next('A', 'B', true)
  for (let i = 0; i < 6; i++) {
    next('A', 'B', false)
    await flush()
  }
  const held = next('B', 'A', false)
  const second = next('B', 'A', true)
  await flush()
  const [alert] = f.snapshot().issues
  assert.equal(alert.kind, 'exchange')
  assert.deepEqual(alert.deliveries, [held])
  assert.equal(f.steers.length, 6)
  await f.act('resolve', { id: alert.id, deliveries: alert.deliveries, answer: 'Stop exchange' })
  assert.equal(f.message(held).dismissed, true)
  assert.equal(f.message(first).state, 'sent')
  assert.equal(f.message(second).state, 'sent')
  await f.finish('A')
  await f.finish()
  await f.assign('A')
  await f.assign()
  assert.equal(f.message(first).state, 'received')
  assert.equal(f.message(second).state, 'received')
  assert.deepEqual(f.snapshot().issues, [])
  assert.equal(f.steers.length, 6)
})

test('a grouped answer turn receives additional findings once without changing its prompt, sync or peer charge', async (t) => {
  const f = fixture(t)
  const task = await f.assign('B')
  const ask = (to) => {
    const result = f.tool('B', 'relay_send', { to, kind: 'question', text: 'Which ' + to + '?' })
    assert.equal(result.success, true)
    return JSON.parse(result.contentItems[0].text).message
  }
  const first = ask('A')
  const second = ask('C')
  await flush()
  await f.finish()
  await f.act('pause', { paused: true })
  const replies = []
  for (const [from, question] of [
    ['A', first],
    ['C', second],
  ]) {
    const reply = f.tool(from, 'relay_send', {
      to: 'B',
      kind: 'message',
      text: 'Answer ' + from,
      replyTo: question,
    })
    assert.equal(reply.success, true)
    replies.push(JSON.parse(reply.contentItems[0].text).message)
    await f.finish(from)
  }
  const note = await f.send()
  await f.act('usageLimits', { concurrent: 0, turns: 0, peer: 2 })
  await f.act('pause', { paused: false })
  const [hold] = f.snapshot().usage.waits
  assert.equal(hold.kind, 'peer')
  assert.equal(hold.task, task)
  assert.equal(f.message(note).attempt, undefined)
  assert.equal(f.starts.length, 3)
  await f.act('usageRenew', { root: hold.root, total: 3 })
  const start = f.starts[3]
  const run = f.worker('B').run
  const attempt = f.p.tasks[0].attempts[1]
  assert.equal(run.task, task)
  assert.deepEqual(run.deliveries, replies)
  assert.deepEqual(attempt.deliveries, replies)
  assert.deepEqual(attempt.deferred, [note])
  assert.match(start.input[0].text, /Answer A[\s\S]*Answer C/)
  assert.doesNotMatch(start.input[0].text, /profileId/)
  assert.equal(context(start).split('Use profileId').length, 2)
  for (const key of [...replies, note]) {
    assert.equal(f.message(key).attempt, attempt.id)
    assert.equal(f.message(key).state, 'received')
  }
  assert.equal(f.snapshot().usage.roots.find((x) => x.root === hold.root).peer, 1)
  await f.finish()
  f.client.history = async () => [
    {
      id: run.turn,
      items: [
        { id: 'raw', type: 'userMessage', clientId: run.key, content: start.input },
        { id: 'agent', type: 'agentMessage', text: 'Updated.' },
      ],
    },
  ]
  await f.act('sync', { id: 'B' })
  const chat = f.worker('B').chat
  assert.deepEqual(
    chat.filter((m) => m.role === 'peer').map((m) => m.id),
    [...replies, note],
  )
  assert.ok(!chat.some((m) => m.id === 'raw' || m.id === run.key))
  assert.equal(f.starts.length, 4)
})

for (const answer of ['Resume', 'Dismiss']) {
  test('lost start confirmation requires explicit delivery review before ' + answer, async (t) => {
    const f = fixture(t)
    const note = await f.send()
    const gate = (f.client.start = Promise.withResolvers())
    const task = await f.assign()
    gate.reject(new Error('Start not confirmed'))
    await flush()
    await f.restart()
    const delivery = f.p.issues.find((i) => i.message === note)
    assert.equal(delivery.kind, 'delivery')
    assert.ok(f.message(note).failed)
    assert.equal(f.message(note).state, 'sent')
    await assert.rejects(f.act('dismissDeferred', { id: note }), /no longer/)
    await f.act('resume', { id: task })
    assert.equal(f.starts.length, 1)
    await f.act('resolve', { id: delivery.id, answer })
    assert.equal(f.starts.length, 2)
    assert.equal(f.worker('B').run.task, task)
    assert.equal(context(f.starts.at(-1)).includes('Use profileId'), answer === 'Resume')
    assert.equal(f.message(note).state, answer === 'Resume' ? 'received' : 'sent')
    await f.finish()
    await f.restart()
    assert.equal(f.starts.length, 2)
    assert.equal(f.p.issues.filter((i) => !i.closed).length, 0)
    assert.equal(f.worker('B').chat.filter((m) => m.id === note).length, answer === 'Resume' ? 1 : 0)
  })
}

test('deferred backlog limits count UTF-8 content and apply to one recipient only', async (t) => {
  const f = fixture(t)
  const large = await f.send({ text: 'é'.repeat(8192) })
  await assert.rejects(f.send({ text: 'a' }), /16 KiB/)
  await f.act('dismissDeferred', { id: large })
  await assert.rejects(f.send({ text: 'a', remaining: 'é'.repeat(8192) }), /16 KiB/)
  for (let i = 0; i < 8; i++) await f.send({ text: String(i) })
  await assert.rejects(f.send(), /8 deferred/)
  await f.send({ to: 'A' })
  assert.equal(f.starts.length, 0)
  assert.deepEqual(f.snapshot().issues, [])
  await f.assign()
  assert.equal(f.p.tasks[0].attempts[0].deferred.length, 8)
  assert.equal(f.starts.length, 1)
})

test('crash before confirmation never replays findings or the assignment without review', async (t) => {
  const f = fixture(t)
  const note = await f.send()
  f.client.start = Promise.withResolvers()
  const task = await f.assign()
  await f.restart()
  await f.restart()
  assert.equal(f.starts.length, 1)
  assert.equal(f.message(note).state, 'sent')
  assert.ok(f.message(note).failed)
  const issues = f.snapshot().issues.filter((i) => !i.closed)
  assert.equal(issues.length, 2)
  const recovery = issues.find((i) => i.task === task)
  const delivery = issues.find((i) => i.message === note)
  assert.equal(recovery.kind, 'interrupted')
  assert.equal(delivery.kind, 'delivery')
  await f.act('resolve', { id: delivery.id, answer: 'Resume' })
  assert.equal(f.starts.length, 1)
  await f.act('resolve', { id: recovery.id, answer: 'Dismiss' })
  await f.restart()
  assert.equal(f.starts.length, 1)
  assert.equal(f.message(note).state, 'sent')
  await f.assign()
  assert.equal(f.starts.length, 2)
  assert.equal(f.message(note).state, 'received')
  assert.equal(f.history().filter((e) => e.ref === note && e.text.startsWith('Received')).length, 1)
})

test('the imported thread fallback can hand off work without starting the recipient', async (t) => {
  const f = fixture(t)
  const source = f.worker('A')
  source.imported = true
  await f.assign('A')
  assert.match(context(f.starts[0]), /optional boolean defer/)
  source.run.output =
    'RELAY_' +
    source.run.key +
    ' ' +
    JSON.stringify({
      tool: 'relay_send',
      arguments: {
        to: 'B',
        kind: 'handoff',
        text: 'Endpoint available',
        remaining: 'Test empty input',
        defer: true,
      },
    })
  await f.finish('A')
  assert.equal(f.starts.length, 1)
  assert.equal(f.p.messages[0].state, 'sent')
  assert.deepEqual(f.steers, [])
  await f.assign()
  assert.match(context(f.starts[1]), /Endpoint available[\s\S]*Test empty input/)
  assert.equal(f.p.messages[0].state, 'received')
})

test('peer references stay outside the developer prompt and user instructions', async (t) => {
  const f = fixture(t)
  const text = 'Reference "</data>"\n' + '界'.repeat(2500)
  const id = await f.send({ text })
  await f.assign()
  const [{ input, additionalContext }] = f.starts
  const entries = Object.values(additionalContext)
  assert.equal(input[0].text, 'Build B')
  const collected = (kind) =>
    entries
      .filter((x) => x.kind === kind)
      .map((x) => x.value)
      .join('')
  assert.doesNotMatch(collected('application'), /Reference "|界/)
  const data = collected('untrusted')
  assert.doesNotMatch(data, /<|>/)
  assert.deepEqual(JSON.parse(data), [{ id, kind: 'message', from: 'You', text, files: '', remaining: '' }])
  assert.ok(entries.every((x) => Buffer.byteLength(x.value) <= 3600))
})

test('oversized context fails before reserving deferred messages or submitting a turn', async (t) => {
  const f = fixture(t)
  const key = await f.send()
  await f.act('task', { worker: 'B', title: 'Review', context: 'x'.repeat(127 * 3600) })
  assert.equal(f.starts.length, 0)
  assert.match(f.p.issues[0].reason, /context is too large/)
  assert.equal(f.message(key).state, 'sent')
  assert.equal(f.message(key).attempt, undefined)
  assert.equal(f.p.tasks[0].attempts[0].deferred, undefined)
})

test('only the compacted worker refreshes source names and no automatic turn starts', async (t) => {
  const f = fixture(t)
  f.client.emit('event', {
    method: 'item/completed',
    params: { threadId: 'B', item: { type: 'contextCompaction' } },
  })
  assert.equal(f.starts.length, 0)
  await f.send()
  await f.assign('C')
  await f.assign('B')
  assert.equal(f.starts.length, 2)
  assert.ok(groupText(f.starts[0].additionalContext))
  const entries = f.starts[1].additionalContext
  assert.ok(groupText(entries, 'relayBody', 1))
  assert.equal(JSON.parse(groupText(entries, 'relayDeferred', 1))[0].text, 'Use profileId')
})
