import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

test('signing out during checkout verification preserves the last turn until reconnect', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Dispatch', '/fixture', 'main')
  project.workers = [{ id: 'QA', name: 'QA', codex: 'thread', chat: [] }]
  db.save(project)

  const starts = []
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  let signedIn = true
  client.refreshAccount = async () => {
    client.signedIn = signedIn
  }
  client.rpc = async (method, args) => {
    if (method !== 'turn/start') return {}
    starts.push(args.threadId)
    if (!client.signedIn) throw new Error('Authentication required')
    return { turn: { id: 'confirmed' } }
  }
  const revision = 'a'.repeat(40)
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false, revision }) })
  c.bind = async () => {}
  const p = c.projects[0]
  const act = (type, data) => c.action({ type, project: p.id, key: id(), ...data })
  const usage = () => c.snapshot().projects[0].usage
  await act('usageLimits', { concurrent: 1, turns: 1, peer: 0 })
  await act('task', { worker: 'QA', title: 'Review release', requireCheck: true })
  const [task] = p.tasks
  const [worker] = p.workers

  // Seed a passed check, then suspend only the final pre-dispatch verification.
  const stream = { bytes: 0, digest: '0'.repeat(64) }
  const receipt = {
    id: 'check',
    generation: task.checkGeneration,
    worker: worker.id,
    cwd: p.cwd,
    branch: p.branch,
    revision,
    name: 'lint',
    source: 'relay.json',
    identity: 'checkout',
    fingerprint: 'command',
    startedAt: 1,
    endedAt: 2,
    status: 'passed',
    code: 0,
    stdout: stream,
    stderr: stream,
  }
  task.checkRuns = [receipt]
  delete task.checkReason
  const verification = Promise.withResolvers()
  const verify = t.mock.method(c.checks, 'verify', () => verification.promise)
  c.save(p)
  c.pump(p)
  await flush()
  assert.equal(verify.mock.callCount(), 1)
  assert.equal(worker.run.checking, true)

  signedIn = false
  await act('reconnect')
  assert.ok(client.online && !client.signedIn)
  verification.resolve(receipt)
  await flush()
  assert.deepEqual(starts, [])
  assert.deepEqual(usage().roots, [])
  assert.equal(usage().workers[0].active, false)
  assert.equal(db.load()[0].tasks[0].status, 'queued')
  assert.equal(task.attempts?.length ?? 0, 0)

  signedIn = true
  await act('reconnect')
  await flush()
  assert.equal(verify.mock.callCount(), 2)
  assert.deepEqual(starts, ['thread'])
  assert.equal(worker.run.turn, 'confirmed')
  assert.deepEqual(
    task.attempts.map((a) => a.checkRunId),
    [receipt.id],
  )
  assert.equal(usage().roots[0].total, 1)
})
