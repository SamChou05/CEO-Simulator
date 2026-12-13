import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { questionSource } from '../server/message-source.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'reply-submission-'))
  const file = join(dir, 'db.sqlite')
  let db = new Store(file)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const seed = makeProject('Release', dir, 'main')
  seed.workers = ['Writer', 'API', 'QA'].map((name) => ({ id: name, name, codex: name, chat: [] }))
  db.save(seed)
  const calls = []
  const gate = Promise.withResolvers()
  let pending = false
  function boot() {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      if (method !== 'turn/start' && method !== 'turn/steer') return {}
      calls.push({ method, ...structuredClone(params) })
      if (pending) await gate.promise
      return method === 'turn/start' ? { turn: { id: id() } } : { turnId: params.expectedTurnId }
    }
    const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async () => {}
    client.emit('ready')
    return c
  }
  const c = boot()
  const [p] = c.projects
  const [writer] = p.workers
  async function act(type, fields) {
    const result = await c.action({ project: p.id, key: id(), type, ...fields })
    await flush()
    return result
  }
  async function finish(w) {
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  async function answer(to) {
    await finish(p.workers.find((w) => w.id === to))
    const issue = c.snapshot().projects[0].issues.find((i) => i.peerQuestion && !i.closed)
    assert.ok(issue.answerVersion)
    const text = 'Original ' + to + ' answer'
    await act('resolve', { id: issue.id, expectedAnswerVersion: issue.answerVersion, answer: text })
    const reply = p.messages.find((m) => m.replyTo === issue.message)
    assert.equal(reply.state, 'sent')
    assert.equal(reply.from, to)
    return { reply, decision: p.notes.find((n) => n.issue === issue.id).id }
  }
  const pause = (paused) =>
    act('pauseWorker', { worker: writer.id, paused, expectedRevision: paused ? 0 : 1 })
  async function submit() {
    pending = true
    const before = calls.length
    await pause(false)
    assert.equal(calls.length, before + 1)
    return calls.at(-1)
  }
  async function confirm(rows) {
    const count = calls.length
    for (const { reply } of rows) assert.equal(reply.state, 'sent')
    gate.resolve()
    await flush()
    const live = c.snapshot().projects[0]
    db.close()
    db = new Store(file)
    const restarted = boot()
    await flush()
    assert.equal(calls.length, count)
    const snapshots = [live, restarted.snapshot().projects[0]]
    for (const { reply, text } of rows) {
      const copies = snapshots.map((project) => {
        const receipt = project.messages.find((m) => m.id === reply.id)
        assert.equal(receipt.state, 'received')
        assert.equal(receipt.text, reply.text)
        const chat = project.workers.find((w) => w.id === writer.id).chat
        return chat.filter((m) => m.id === reply.id && m.role === 'peer').map((m) => m.text)
      })
      assert.deepEqual(copies, [[text], [text]])
    }
  }
  return {
    writer,
    act,
    finish,
    answer,
    submit,
    confirm,
    pause,
    ask: async (to) => {
      await act('message', {
        kind: 'question',
        from: writer.id,
        to,
        text: 'Ask ' + to,
        expectedSource: questionSource(p, writer.id),
      })
    },
  }
}

test('batch chat keeps each submitted reply when a decision and a sender change before acknowledgement', async (t) => {
  const f = fixture(t)
  await f.act('task', { worker: 'Writer', title: 'Publish guide' })
  await f.ask('API')
  await f.ask('QA')
  await f.finish(f.writer)
  await f.pause(true)
  const first = await f.answer('API')
  const second = await f.answer('QA')
  const call = await f.submit()
  assert.equal(call.method, 'turn/start')
  assert.equal(call.threadId, 'Writer')
  const parts = call.input[0].text.split('\n\nYour question: ').slice(1)
  assert.equal(parts.length, 2)
  const rows = [first, second].map(({ reply }, index) => {
    // The question and batch instructions wrap the individual peer chat rows.
    assert.equal(reply.attempt, call.clientUserMessageId)
    const part = parts[index]
    const text = part.slice(part.indexOf('\n') + 1)
    assert.ok(text.includes(reply.id) && text.includes(reply.text))
    assert.doesNotMatch(text, /Historical answer/i)
    return { reply, text }
  })
  await f.act('note', { id: first.decision, expectedRevision: 1, text: 'New contract' })
  await f.act('editWorker', { id: 'QA', name: 'Testing', role: 'Tester' })
  await f.confirm(rows)
})

test('standalone answer steers the live turn with the revision current at submission', async (t) => {
  const f = fixture(t)
  await f.act('message', { to: 'Writer', kind: 'message', text: 'Review the guide' })
  const run = f.writer.run
  await f.ask('API')
  await f.pause(true)
  const { reply, decision } = await f.answer('API')
  assert.equal(reply.resume, undefined)
  await f.act('note', { id: decision, expectedRevision: 1, text: 'Current contract' })
  const call = await f.submit()
  assert.equal(call.method, 'turn/steer')
  assert.equal(call.threadId, 'Writer')
  assert.equal(call.expectedTurnId, run.turn)
  assert.equal(reply.attempt, run.key)
  const text = call.input[0].text
  assert.ok(text.includes(reply.id) && text.includes(reply.text))
  await f.act('deleteNote', { id: decision, expectedRevision: 2 })
  await f.confirm([{ reply, text }])
  assert.match(text, /Historical answer/i)
  assert.match(text, /revised/i)
  assert.match(text, /\b(?:v|version|revision)[" :]*2\b/i)
  assert.ok(text.includes(decision))
})
