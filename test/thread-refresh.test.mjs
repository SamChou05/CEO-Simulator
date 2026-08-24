import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const history = (text) => [
  { id: 't', startedAt: 1234, status: 'completed', items: [{ type: 'agentMessage', id: 'reply', text }] },
]

function fixture(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const p = makeProject('Books', '/books', 'main')
  p.workers.push({ id: 'one', name: 'Writer', role: 'Edit', codex: 'remote', chat: [] })
  store.save(p)
  const client = new EventEmitter()
  const relay = new Coordinator(store, client)
  const act = (type, fields) => relay.action({ key: id(), type, project: p.id, ...fields })
  const sync = () => act('sync', { id: 'one' })
  return { store, client, relay, act, sync, worker: relay.projects[0].workers[0] }
}

test('an older Sync finishing last cannot revoke a newer reply or its citation', async (t) => {
  const { client, store, worker, sync } = fixture(t)
  const first = Promise.withResolvers()
  client.history = () => first.promise
  const old = sync()
  client.history = async () => history('Latest')
  await sync()
  first.resolve(history('Old'))
  await old
  assert.equal(worker.chat[0].text, 'Latest')
  assert.equal(worker.chat[0].completedReply, true)
  assert.deepEqual(store.load()[0].workers[0].chat, worker.chat)
})

test('a turn starting and finishing during a Sync keeps its new conversation', async (t) => {
  const { client, worker, sync, relay, act } = fixture(t)
  const gate = Promise.withResolvers()
  client.history = () => gate.promise
  const old = sync()
  client.online = client.signedIn = true
  client.rpc = async () => ({ turn: { id: 'live' } })
  relay.bind = async () => {}
  relay.observeCheckout = () => ({ dirty: false })
  await act('task', { worker: worker.id, title: 'Local assignment' })
  await flush()
  assert.equal(worker.run.turn, 'live')
  client.emit('event', {
    method: 'item/completed',
    params: {
      threadId: 'remote',
      turnId: 'live',
      item: { id: 'new', type: 'agentMessage', text: 'Local turn complete', phase: 'final_answer' },
    },
  })
  await relay.finish(relay.projects[0], worker, { id: 'live', status: 'completed' })
  assert.equal(worker.run, null)
  gate.resolve(history('Before'))
  await old
  assert.equal(worker.chat.at(-1).text, 'Local turn complete')
})

test('workspace reconnection invalidates imports and outstanding history reads', async (t) => {
  const { client, relay, sync, act, worker } = fixture(t)
  const project = relay.projects[0]
  project.cwd = process.cwd()
  const gate = Promise.withResolvers()
  client.rpc = async () => ({ thread: { id: 'pending', cwd: project.cwd, status: { type: 'idle' } } })
  client.history = () => gate.promise
  const old = sync()
  const registering = act('worker', { name: 'Pending', role: 'Review', importId: 'pending' })
  await flush()
  client.emit('offline', 'Connection reset')
  gate.resolve(history('Old'))
  await old
  await assert.rejects(registering, /reconnected/)
  assert.deepEqual(worker.chat, [])
  assert.equal(project.workers.length, 1)
})

test('a failed Sync write cannot publish unsaved history and can be retried', async (t) => {
  const { client, worker, sync, store } = fixture(t)
  client.history = async () => history('Verified')
  const outage = t.mock.method(store, 'save', () => {
    throw new Error('read-only')
  })
  await assert.rejects(sync(), /read-only/)
  assert.deepEqual(worker.chat, [])
  outage.mock.restore()
  await sync()
  assert.equal(worker.chat[0].text, 'Verified')
})

test('thread listings reject repeated cursors and do not repeat an id across page boundaries', async (t) => {
  const { client, act } = fixture(t)
  let calls = 0
  const row = { cwd: '/books', id: 'candidate', name: 'Other', preview: '' }
  client.rpc = async () => ({ data: [row], nextCursor: ++calls < 3 ? 'more' : null })
  await assert.rejects(act('listThreads'), /cursor/i)
  assert.equal(calls, 2)
  calls = 0
  client.rpc = async () => ({ data: [row], nextCursor: ++calls === 1 ? 'more' : null })
  assert.deepEqual(await act('listThreads'), [{ id: 'candidate', name: 'Other', preview: '' }])
})

test('turn history refuses overlapping turns and cyclic cursors instead of importing a partial transcript', async () => {
  const client = new Codex()
  let calls = 0
  client.rpc = async () => ({
    data: history('Same turn at two offsets'),
    nextCursor: ++calls === 1 ? 'more' : null,
  })
  await assert.rejects(client.history('remote'), /turn.*repeat|duplicate turn/i)
  calls = 0
  client.rpc = async () => ({ data: [], nextCursor: ++calls < 4 ? String(calls % 2) : null })
  await assert.rejects(client.history('remote'), /cursor/i)
  assert.equal(calls, 3)
})
