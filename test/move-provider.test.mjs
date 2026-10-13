import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

function client(provider = 'codex', online = true) {
  return Object.assign(new EventEmitter(), {
    provider,
    online,
    signedIn: online,
    calls: [],
    async rpc(method) {
      this.calls.push(method)
      if (method === 'thread/start') return { thread: { id: 'local', status: { type: 'idle' } } }
      if (method === 'turn/start') return { turn: { id: 'turn' } }
      if (method === 'turn/interrupt' || method === 'thread/name/set') return {}
      if (method === 'thread/read') return this.lookup.promise
      if (method === 'thread/turns/list') return { data: [{ id: 'turn', status: 'interrupted' }] }
      throw new Error('Unexpected RPC ' + method)
    },
  })
}

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Guide', temporaryRepository(t), 'main')
  project.workers = [
    { id: 'A', accountId: 'work', name: 'Source', chat: [] },
    { id: 'B', accountId: 'work', name: 'Backup', chat: [] },
    { id: 'C', name: 'Available', chat: [] },
    { id: 'D', accountId: 'away', name: 'Offline', chat: [] },
  ]
  db.save(project)
  function boot(provider, missing = false) {
    const primary = client()
    const work = client(provider)
    const away = client('codex', false)
    const pool = new CodexPool([
      { id: 'default', name: 'Personal', client: primary },
      { id: 'work', name: 'Work', client: work },
      ...(missing ? [] : [{ id: 'away', name: 'Away', client: away }]),
    ])
    const c = new Coordinator(db, pool, undefined, {
      observeCheckout: () => ({ branch: 'main', dirty: false }),
    })
    const [p] = c.projects
    const act = async (type, data) => {
      const result = await c.action({ key: id(), project: p.id, type, ...data })
      await flush()
      return result
    }
    const view = () => c.snapshot().projects[0]
    function move(worker) {
      const {
        tasks: [task],
        workers,
      } = view()
      return {
        key: id(),
        id: task.id,
        worker,
        expectedOwner: workers.find((w) => w.id === worker).missionVersion,
        expectedWorker: task.worker,
        expectedStatus: task.status,
        expectedAssignmentVersion: task.assignmentVersion,
        expectedTurnId: workers.find((w) => w.id === task.worker).run?.turn ?? null,
      }
    }
    return { p, c, act, view, move, primary, work, away }
  }
  return { db, boot }
}

for (const destination of ['C', 'D']) {
  test(
    'recycled profile cannot take an interrupted task, but a valid ' +
      (destination === 'C' ? 'online' : 'offline') +
      ' account can',
    async (t) => {
      const { db, boot } = fixture(t)
      const first = boot()
      await first.act('task', { worker: 'A', title: 'Check links' })
      assert.ok(first.work.calls.includes('turn/start'))
      first.work.emit('offline', 'Disconnected')
      const { act, view, move, primary, work, away } = boot('claude')
      const before = db.load()
      assert.equal(view().tasks[0].status, 'interrupted')
      assert.ok(view().workers[0].threadAccountMismatch)
      assert.ok(view().workers[1].threadAccountMismatch)
      assert.ok(view().issues.some((i) => i.kind === 'interrupted' && !i.closed))
      for (const type of ['reassign', 'editTask']) {
        for (const fields of [move('B'), { worker: 'B' }, { worker: 'Backup' }]) {
          await assert.rejects(
            act(type, { id: view().tasks[0].id, title: 'Change links', ...fields }),
            /destination thread does not match its account/,
          )
        }
      }
      assert.deepEqual(db.load(), before)
      assert.deepEqual(primary.calls, [])
      assert.deepEqual(work.calls, [])
      const accepted = move(destination)
      await act('reassign', accepted)
      await act('reassign', accepted)
      assert.equal(view().tasks[0].worker, destination)
      assert.equal(view().issues.find((i) => i.kind === 'interrupted').closed, 'Reassigned')
      assert.equal(view().tasks[0].status, destination === 'C' ? 'working' : 'queued')
      assert.equal(primary.calls.filter((m) => m === 'turn/start').length, destination === 'C' ? 1 : 0)
      assert.deepEqual(work.calls, [])
      assert.deepEqual(away.calls, [])
    },
  )
}

test('destination binding is checked again after interruption and after recovery history returns', async (t) => {
  const { p, c, act, move, primary, work } = fixture(t).boot()
  const backup = p.workers[1]
  await act('task', { worker: 'C', title: 'Check links' })
  const request = move('B')
  const checkout = Promise.withResolvers()
  c.observeCheckout = () => checkout.promise
  await act('reassign', request)
  primary.emit('event', {
    method: 'turn/completed',
    params: { threadId: 'local', turn: { id: request.expectedTurnId, status: 'interrupted' } },
  })
  await flush()
  // This unqualified thread belongs to Default, not the Work connection.
  // The reviewed worker settings and account ID are unchanged.
  backup.codex = 'foreign'
  assert.equal(move('B').expectedOwner, request.expectedOwner)
  checkout.resolve({ branch: 'main', dirty: false })
  await flush()
  const [issue] = p.issues
  assert.match(issue.reason, /destination thread does not match its account/)
  assert.equal(issue.stop.move, 'B')
  assert.equal(p.tasks[0].status, 'interrupted')
  assert.equal(p.tasks[0].worker, 'C')

  delete backup.codex
  issue.stop.active = true
  primary.lookup = Promise.withResolvers()
  const pending = act('reassign', move('B'))
  await flush()
  assert.ok(primary.calls.includes('thread/read'))
  backup.codex = 'foreign'
  primary.lookup.resolve({ thread: { id: 'local', cwd: p.cwd, status: { type: 'idle' } } })
  await assert.rejects(pending, /destination thread does not match its account/)
  assert.ok(issue.stop.active && !issue.closed)
  assert.equal(p.tasks[0].worker, 'C')
  assert.equal(p.tasks[0].status, 'interrupted')
  assert.deepEqual(work.calls, [])
})

test('a removed profile cannot close an interrupted assignment by receiving a move', async (t) => {
  const { db, boot } = fixture(t)
  const first = boot()
  await first.act('task', { worker: 'A', title: 'Verify links' })
  first.work.emit('offline', 'Disconnected')
  const { act, move, view, primary, work } = boot('codex', true)
  const before = db.load()
  assert.equal(view().tasks[0].status, 'interrupted')
  for (const type of ['reassign', 'editTask']) {
    await assert.rejects(act(type, { ...move('D'), title: 'Verify links' }), /account.*unavailable/i)
  }
  assert.deepEqual(db.load(), before)
  assert.deepEqual(primary.calls, [])
  assert.deepEqual(work.calls, [])
})
