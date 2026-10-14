import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { questionSource } from '../server/message-source.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

test('a taskless question and its linked answer each wait for the original recipient login', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Questions', temporaryRepository(t), 'main')
  seed.workers = [
    { id: 'asker', name: 'QA', role: 'Tester', chat: [] },
    { id: 'expert', name: 'QA', role: 'Tester', chat: [], accountId: 'work' },
    { id: 'other', name: 'Other', role: 'Developer', chat: [] },
  ]
  db.save(seed)
  const starts = []
  const calls = []
  function entry(account) {
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method, params) {
        calls.push([account, method])
        if (method === 'thread/start') return { thread: { id: id(), status: { type: 'idle' } } }
        if (method === 'turn/start') {
          starts.push({ account, ...params })
          return { turn: { id: id() } }
        }
        assert.equal(method, 'thread/name/set')
        return {}
      },
    })
    return { id: account, name: account, client }
  }
  const primary = entry('default')
  const studio = entry('work')
  const c = new Coordinator(db, new CodexPool([primary, studio]), undefined, {
    observeCheckout: () => ({ dirty: false, branch: 'main' }),
  })
  const view = () => c.snapshot().projects[0]
  const act = async (action) => {
    const result = await c.action({ project: seed.id, ...action })
    await flush()
    return result
  }
  // Keep the transport online and signed in to isolate the identity guard.
  const change = async ({ client }, held) => {
    client.accountChanged = held
    client.emit('accountChanged', !held)
    await flush()
  }
  async function sendTwice(action) {
    const before = calls.length
    assert.equal(await act(action), action.key)
    assert.equal(await act(action), action.key)
    assert.equal(calls.length, before)
    const message = db.load()[0].messages.find((m) => m.id === action.key)
    assert.equal(message.state, 'sent')
    assert.equal(message.receivedAt, undefined)
    assert.equal(message.attempt, undefined)
    assert.equal(message.createdByUser, true)
    assert.equal(message.task, undefined)
    return message
  }
  function received(key, to, account, text) {
    const [saved] = db.load()
    const message = saved.messages.find((m) => m.id === key)
    const { run } = saved.workers.find((w) => w.id === to)
    assert.equal(message.to, to)
    assert.equal(message.state, 'received')
    assert.ok(message.receivedAt >= message.at)
    assert.equal(message.attempt, run.key)
    assert.equal(run.delivery, key)
    const turn = starts.at(-1)
    assert.equal(turn.account, account)
    assert.equal(turn.clientUserMessageId, message.attempt)
    assert.equal(turn.input[0].text.split(text).length - 1, 1)
    assert.ok(turn.input[0].text.includes(key))
  }
  await change(studio, true)
  const question = {
    type: 'message',
    key: id(),
    kind: 'question',
    from: 'asker',
    to: 'expert',
    exactAddress: true,
    expectedSource: questionSource(view(), 'asker'),
    text: 'Can we reuse the fixture?',
  }
  await sendTwice(question)
  const task = await act({ type: 'task', key: id(), worker: 'other', title: 'Independent work' })
  assert.equal(view().workers.find((w) => w.id === 'other').run.task, task)
  assert.equal(starts.length, 1)
  assert.ok(calls.every(([account]) => account === 'default'))
  await change(studio, false)
  assert.equal(await act(question), question.key)
  received(question.key, 'expert', 'work', question.text)

  await change(primary, true)
  const answer = { type: 'ack', key: id(), id: question.key, result: 'Yes, reuse it.' }
  const reply = await sendTwice(answer)
  assert.equal(reply.replyTo, question.key)
  assert.equal(reply.resume, undefined)
  assert.equal(reply.from, 'expert')
  const original = view().messages.find((m) => m.id === question.key)
  assert.equal(original.state, 'acted')
  assert.equal(original.result, answer.result)
  await change(primary, false)
  assert.equal(await act(answer), answer.key)
  received(answer.key, 'asker', 'default', answer.result)
  assert.equal(db.load()[0].messages.length, 2)
  assert.deepEqual(
    starts.map((s) => s.account),
    ['default', 'work', 'default'],
  )
  assert.ok(!calls.some(([, method]) => method === 'turn/steer'))
})
