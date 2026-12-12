import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

// Identical native IDs across profiles. Use the actual answer/send path with
// a synthetic stdin so closing it can precede the offline notification.
class Connection extends Codex {
  online = true
  signedIn = true
  gate = Promise.withResolvers()
  replies = []
  starts = []
  threads = 0
  proc = { stdin: { writable: true, write: (line) => this.replies.push(JSON.parse(line)) } }

  async rpc(method, args) {
    if (method === 'thread/start' || method === 'thread/resume')
      return { thread: { id: args.threadId ?? 'thread-' + ++this.threads, status: { type: 'idle' } } }
    if (method === 'thread/name/set') return {}
    assert.equal(method, 'turn/start')
    const turn = 'turn-' + this.starts.push(args.threadId)
    if (turn === 'turn-1') await this.gate.promise
    return { turn: { id: turn } }
  }
  delegate(request, to, callId = to, turnId = 'turn-1') {
    this.emit('request', {
      id: request,
      method: 'item/tool/call',
      params: {
        threadId: 'thread-1',
        turnId,
        callId,
        tool: 'relay_delegate',
        arguments: {
          to,
          role: 'Engineer',
          goal: 'Inspect ' + to,
          context: 'Inspect only',
          expected: 'Report',
        },
      },
    })
  }
  resolve(requestId, turnId) {
    this.emit('event', {
      method: 'serverRequest/resolved',
      params: { threadId: 'thread-1', turnId, requestId },
    })
  }
}

async function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const main = new Connection()
  const work = new Connection()
  const entries = [
    { id: 'default', name: 'Default', client: main },
    { id: 'work', name: 'Work', client: work },
  ]
  for (const { id: accountId, name } of entries) {
    const project = makeProject(name, temporaryRepository(t), 'main')
    project.workers = ['Lead', 'East', 'West'].map((name) => ({
      id: name,
      name,
      accountId,
      role: name,
      lead: name === 'Lead',
      chat: [],
    }))
    db.save(project)
  }
  const c = new Coordinator(db, new CodexPool(entries), undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  const act = (p, type, data) => c.action({ type, project: p.id, key: id(), ...data })
  for (const p of c.projects) await act(p, 'task', { worker: 'Lead', title: 'Review both regions' })
  await flush()
  for (const client of [main, work]) assert.deepEqual(client.starts, ['thread-1'])
  const release = async () => {
    main.gate.resolve()
    work.gate.resolve()
    await flush()
  }
  const project = c.projects.find((p) => p.name === 'Work')
  const saved = () => db.load().find((p) => p.id === project.id)
  return { main, work, act, release, project, saved, c }
}

test('a resolved buffered delegation spends no turn or receipt and leaves the other profile and sibling live', async (t) => {
  const { main, work, release, saved } = await fixture(t)
  main.delegate(0, 'East')
  work.delegate(0, 'East')
  work.delegate('0', 'West')
  work.resolve(0) // native resolutions may omit the turn
  main.resolve(0, 'old-turn')
  await release()
  assert.deepEqual(
    main.replies.map((r) => r.id),
    [0],
  )
  assert.deepEqual(
    work.replies.map((r) => r.id),
    ['0'],
  )
  for (const client of [main, work]) {
    assert.equal(client.replies[0].result.success, true)
    assert.deepEqual(client.starts, ['thread-1', 'thread-2'])
  }
  assert.deepEqual(
    saved().tasks.map((t) => t.worker),
    ['Lead', 'West'],
  )
  assert.equal(Object.keys(saved().calls).filter((key) => key.startsWith('delegate:')).length, 1)
})

test('an ID reused after a buffered resolution represents a new request', async (t) => {
  const { work, release, saved } = await fixture(t)
  work.delegate(7, 'East')
  work.resolve(7, 'turn-1')
  work.delegate(7, 'West')
  await release()
  assert.deepEqual(
    work.replies.map((r) => r.id),
    [7],
  )
  assert.equal(JSON.parse(work.replies[0].result.contentItems[0].text).worker, 'West')
  assert.deepEqual(
    saved().tasks.map((t) => t.worker),
    ['Lead', 'West'],
  )
})

test('a closed pipe after commit preserves both receipts through disconnect and exact replay', async (t) => {
  const { main, work, release, project, saved, act } = await fixture(t)
  await release()
  work.proc.stdin.writable = false
  work.delegate(1, 'East')
  work.delegate(2, 'West')
  work.delegate(3, 'West') // committed replay also loses its reply
  work.delegate(4, 'East', 'West') // denied conflict
  work.delegate(5, 'East', 'stale', 'old-turn') // protocol rejection before authorization
  await flush()
  assert.deepEqual(work.replies, [])
  const committed = saved()
  const [parent, ...children] = committed.tasks
  assert.deepEqual(
    children.map((t) => t.worker),
    ['East', 'West'],
  )
  assert.deepEqual(work.starts, ['thread-1', 'thread-2', 'thread-3'])
  work.online = false
  work.emit('offline', 'Connection lost')
  main.delegate(1, 'East')
  await flush()
  assert.equal(main.replies[0].result.success, true)
  assert.deepEqual(main.starts, ['thread-1', 'thread-2'])
  assert.equal(project.tasks[0].status, 'interrupted')
  work.proc.stdin.writable = true
  work.online = true
  work.emit('ready')
  await act(project, 'resume', { id: parent.id })
  await flush()
  work.delegate(1, 'East', 'East', 'turn-4')
  work.delegate(2, 'West', 'West', 'turn-4')
  await flush()
  const receipts = children.map(
    (row) => committed.calls['delegate:' + JSON.stringify(['Lead', parent.id, row.worker])].response,
  )
  assert.deepEqual(
    work.replies.map((r) => r.result),
    receipts,
  )
  assert.deepEqual(
    receipts.map((r) => JSON.parse(r.contentItems[0].text).task),
    children.map((t) => t.id),
  )
  assert.deepEqual(work.starts, ['thread-1', 'thread-2', 'thread-3', 'thread-1'])
  assert.deepEqual(
    saved()
      .tasks.slice(1)
      .map((t) => [t.id, t.attempts.length]),
    children.map((t) => [t.id, 1]),
  )
})

test('unexpected delegation reply errors propagate even when a receipt exists', async (t) => {
  const { c, work, release, saved } = await fixture(t)
  await release()
  let request
  c.client.once('request', (packet) => {
    request = packet
  })
  work.delegate(1, 'East')
  await flush()
  assert.equal(work.replies[0].result.success, true)
  t.mock.method(c.client, 'answer', () => {
    throw new Error('Unexpected serialization error')
  })
  await assert.rejects(c.onRequest(request), /Unexpected serialization error/)
  assert.equal(saved().tasks.length, 2)
})

test('a finishing lead retires only the resolved request during shared checkout preparation', async (t) => {
  const { work, c, project, release, saved } = await fixture(t)
  await release()
  project.isolated = true
  project.workerLimit = 4
  const prepare = Promise.withResolvers()
  const checkout = Promise.withResolvers()
  t.mock.method(c, 'prepareWorktree', () => prepare.promise)
  t.mock.method(c, 'observeCheckout', () => checkout.promise)
  work.delegate(8, 'North')
  work.delegate(9, 'North')
  assert.equal(c.prepareWorktree.mock.callCount(), 1)
  work.emit('event', {
    method: 'turn/completed',
    params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } },
  })
  assert.equal(project.workers[0].run.finishing, true)
  work.resolve(8, 'turn-1')
  work.resolve(8, 'turn-1')
  prepare.reject(new Error('Checkout unavailable'))
  await flush()
  // Same logical call, different request IDs. Only the live retry gets the failure.
  assert.deepEqual(
    work.replies.map(({ id, result }) => [id, result.success]),
    [[9, false]],
  )
  assert.match(work.replies[0].result.contentItems[0].text, /Checkout unavailable/)
  checkout.resolve({ branch: 'main', dirty: false })
  await flush()
  assert.equal(c.pendingTools.size, 0)
  assert.equal(saved().tasks.length, 1)
  assert.equal(saved().workers.length, 3)
  assert.equal(saved().tasks[0].status, 'completed')
})
