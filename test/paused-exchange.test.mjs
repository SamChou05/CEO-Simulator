import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/office/connections.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { connections } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-exchange-'))
  const project = makeProject('Profile', dir, 'main')
  project.workers = ['A', 'B'].map((name) => ({ id: name, name, codex: 'thread-' + name, chat: [] }))
  const starts = [],
    steers = []
  let db, client, c
  t.after(() => {
    db?.close()
    rmSync(dir, { recursive: true, force: true })
  })

  async function restart() {
    db?.close()
    db = new Store(join(dir, 'relay.sqlite'))
    if (!c) db.save(project)
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      if (method === 'turn/steer') steers.push(params)
      if (method !== 'turn/start') return {}
      starts.push(params)
      return { turn: { id: id() } }
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    // Both simulated threads are already bound. No Git or native Codex session.
    c.bind = async () => {}
    client.emit('ready')
    await flush()
  }
  const snapshot = () => c.snapshot().projects[0]
  const worker = (key) => snapshot().workers.find((w) => w.id === key)
  async function act(type, data) {
    const result = await c.action({ project: project.id, key: id(), type, ...data })
    await flush()
    return result
  }
  const pause = (key, paused) =>
    act('pauseWorker', { worker: key, paused, expectedRevision: worker(key).queueRevision ?? 0 })
  async function call(key, tool, args) {
    const { codex: threadId, run } = worker(key)
    let response
    client.answer = (_, value) => {
      response = value
    }
    client.emit('request', {
      id: id(),
      method: 'item/tool/call',
      params: { threadId, turnId: run.turn, callId: id(), tool, arguments: args },
    })
    await flush()
    assert.equal(response.success, true, response.contentItems[0].text)
    return JSON.parse(response.contentItems[0].text)
  }
  async function finish(key, text) {
    const { codex: threadId, run } = worker(key)
    const turnId = run.turn
    if (text)
      client.emit('event', {
        method: 'item/completed',
        params: { threadId, turnId, item: { type: 'agentMessage', id: id(), phase: 'final_answer', text } },
      })
    client.emit('event', {
      method: 'turn/completed',
      params: { threadId, turn: { id: turnId, status: 'completed' } },
    })
    await flush()
  }
  return { restart, snapshot, worker, act, pause, call, finish, starts, steers }
}

test('queue pauses follow the pending direction through restart and release exactly one reply', async (t) => {
  const { restart, snapshot, worker, act, pause, call, finish, starts, steers } = fixture(t)
  function inspect() {
    const view = snapshot()
    const before = structuredClone(view)
    const pairs = connections(view)
    assert.deepEqual(view, before)
    assert.equal(pairs.length, 1)
    return pairs[0].links
  }
  const order = () => starts.map((s) => s.threadId)
  await restart()
  await pause('B', true)
  const task = await act('task', { worker: 'A', title: 'Render the profile name' })
  const { message: question } = await call('A', 'relay_send', {
    kind: 'question',
    to: 'B',
    text: 'Which field?',
  })
  await finish('A')
  const [waiting] = inspect()
  assert.deepEqual([waiting.a, waiting.b, waiting.queuePaused], ['A', 'B', true])
  assert.deepEqual(waiting.target, { kind: 'message', id: question })
  assert.match(waiting.state, /Question.*Queue paused/)
  assert.deepEqual(order(), ['thread-A'])

  await pause('B', false)
  assert.equal(inspect()[0].receipt.state, 'reply')
  await pause('A', true)
  await finish('B', 'Use displayName.')
  const reply = snapshot().messages.find((m) => m.replyTo === question)
  assert.equal(reply.resume, task)
  function checkPaused() {
    const links = inspect()
    assert.equal(links.length, 2)
    const [answer, asked] = links
    assert.deepEqual([answer.a, answer.b, answer.reply, answer.queuePaused], ['B', 'A', true, true])
    assert.deepEqual(answer.target, { kind: 'message', id: reply.id })
    assert.equal(answer.receipt.state, 'sent')
    assert.match(answer.state, /Reply.*Queue paused/)
    assert.deepEqual([asked.a, asked.b, asked.queuePaused], ['A', 'B', false])
    assert.deepEqual(asked.target, { kind: 'message', id: question })
    assert.equal(asked.receipt.state, 'acted')
    assert.doesNotMatch(asked.state, /paused/i)
  }
  checkPaused()
  await restart()
  checkPaused()
  // Reopening the pair is read-only even after a cold load.
  checkPaused()
  await flush()
  assert.deepEqual(order(), ['thread-A', 'thread-B'])

  const resume = { key: id(), worker: 'A', paused: false, expectedRevision: worker('A').queueRevision }
  await act('pauseWorker', resume)
  await act('pauseWorker', resume)
  const run = worker('A').run
  assert.equal(run.task, task)
  assert.equal(run.delivery, reply.id)
  const [received] = inspect()
  assert.equal(received.message.id, reply.id)
  assert.equal(received.message.attempt, run.key)
  assert.equal(received.receipt.state, 'received')
  assert.equal(received.queuePaused, false)
  assert.doesNotMatch(received.state, /paused/i)
  assert.equal(starts[2].input[0].text.match(/Use displayName\./g)?.length, 1)
  await call('A', 'relay_ack', { id: reply.id, result: 'Mapped the name' })
  await finish('A', 'Profile ready')
  await restart()
  const { tasks, usage } = snapshot()
  assert.equal(tasks[0].id, task)
  assert.equal(tasks[0].status, 'completed')
  assert.equal(tasks[0].attempts.length, 2)
  assert.equal(tasks[0].attempts[1].id, run.key)
  assert.equal(worker('A').chat.filter((row) => row.id === reply.id).length, 1)
  assert.equal(usage.roots.find((r) => r.root === 'task:' + task)?.total, 3)
  assert.deepEqual(
    inspect().map((l) => l.receipt.state),
    ['acted', 'acted'],
  )
  assert.deepEqual(steers, [])
  assert.deepEqual(order(), ['thread-A', 'thread-B', 'thread-A'])
})
