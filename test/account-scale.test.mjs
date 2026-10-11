import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { usageSnapshot } from '../server/usage/index.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

// All ten servers use the same native IDs, including the approval ID
// reused after reconnect. Only the per-connection token amounts differ.
const threadId = '11111111-1111-4111-8111-111111111111'
class Connection extends EventEmitter {
  online = true
  signedIn = true
  starts = []
  answers = []
  resumes = []

  constructor(load) {
    super()
    this.load = load
  }
  async rpc(method, params) {
    if (method === 'thread/resume') this.resumes.push(params.threadId)
    if (method === 'thread/start' || method === 'thread/resume')
      return { thread: { id: threadId, status: { type: 'idle' } } }
    if (method === 'turn/start') {
      this.load.peak = Math.max(this.load.peak, ++this.load.active)
      this.starts.push(params)
      this.turnId = 'turn-' + this.starts.length
      return { turn: { id: this.turnId, status: 'inProgress' } }
    }
    return {}
  }
  async refreshAccount() {}
  disconnect() {
    this.load.active--
    this.online = false
    this.emit('offline', 'Lost connection')
  }
  async connect() {
    this.online = true
    this.emit('ready')
  }
  answer(id, result) {
    if (id === 'lookup') {
      assert.equal(result.success, true)
      this.lookups = (this.lookups ?? 0) + 1
      return
    }
    this.answers.push({ id, result })
  }
  request(tokens, command) {
    const params = { threadId, turnId: this.turnId }
    const tokenUsage = { total: { totalTokens: tokens * this.starts.length }, last: { totalTokens: tokens } }
    this.emit('event', { method: 'thread/tokenUsage/updated', params: { ...params, tokenUsage } })
    this.emit('request', {
      method: 'item/commandExecution/requestApproval',
      id: 7,
      params: { ...params, command, itemId: 'command' },
    })
  }
  finish(text) {
    const item = { type: 'agentMessage', id: 'reply', phase: 'final_answer', text }
    this.emit('event', { method: 'item/completed', params: { threadId, turnId: this.turnId, item } })
    const turn = { id: this.turnId, status: 'completed' }
    this.load.active--
    this.emit('event', { method: 'turn/completed', params: { threadId, turn } })
  }
}

test('four slots serve ten accounts through one disconnect, approval expiry and explicit resume', async (t) => {
  const root = temporaryRepository(t)
  const db = new Store(join(root, '.git', 'relay.sqlite'))
  t.after(() => db.close())
  db.save(makeProject('Scale', root, 'main'))
  // Measure concurrent starts at the transport, independently of Relay's counters.
  const load = { active: 0, peak: 0 }
  const accounts = Array.from({ length: 10 }, (_, i) => ({
    id: i ? 'work-' + i : 'default',
    name: 'Account ' + i,
    client: new Connection(load),
  }))
  const c = new Coordinator(db, new CodexPool(accounts), undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  const [p] = c.projects
  const act = (type, data) => c.action({ type, project: p.id, key: id(), ...data })
  await act('usageLimits', { concurrent: 4, turns: 2, peer: 0 })
  const jobs = []
  for (const { id: accountId, name, client } of accounts) {
    const worker = await act('worker', { name, accountId, role: 'Developer' })
    const request = { worker, title: 'Check ' + name, key: id() }
    const task = await act('task', request)
    jobs.push({ accountId, client, worker, task, request })
  }
  const taskAt = (i) => p.tasks.find((t) => t.id === jobs[i].task)
  const starts = () => jobs.reduce((n, job) => n + job.client.starts.length, 0)
  async function slots(...indices) {
    await flush()
    const { usage } = c.snapshot().projects[0]
    assert.deepEqual(load, { active: indices.length, peak: 4 })
    assert.deepEqual(
      usage.workers.filter((w) => w.active).map((w) => w.worker),
      indices.map((i) => jobs[i].worker),
    )
    assert.equal(
      usage.workers.reduce((n, w) => n + w.turns, 0),
      starts(),
    )
    assert.ok(usage.waits.every((wait) => wait.kind === 'capacity'))
    assert.deepEqual(
      usage.waits.map((wait) => wait.task).sort(),
      p.tasks
        .filter((task) => task.status === 'queued')
        .map((task) => task.id)
        .sort(),
    )
  }
  function ask(i) {
    const { client, worker, task } = jobs[i]
    client.emit('request', {
      id: 'lookup',
      method: 'item/tool/call',
      params: {
        threadId,
        turnId: client.turnId,
        callId: 'lookup',
        tool: 'relay_lookup',
        arguments: { query: 'absent' },
      },
    })
    const attempt = taskAt(i).attempts.at(-1)
    const read = p.events.find((e) => e.kind === 'lookup')
    assert.equal(read.worker, worker)
    assert.deepEqual(read.lookupOwner, {
      task,
      attempt: attempt.id,
      turn: client.turnId,
      accountId: jobs[i].accountId,
    })
    assert.equal(client.lookups, client.starts.length)
    const command = 'Verify ' + i
    client.request(i + 1, command)
    const issue = p.issues.find((x) => x.kind === 'permission' && x.worker === worker && !x.closed)
    assert.equal(issue?.task, task)
    assert.equal(issue.reason, command)
    assert.equal(taskAt(i).status, 'blocked')
    return issue.id
  }
  async function finish(i) {
    const { client, approval } = jobs[i]
    await act('resolve', { id: approval, answer: i % 2 ? 'Decline' : 'Allow once' })
    assert.deepEqual(client.answers, [{ id: 7, result: { decision: i % 2 ? 'decline' : 'accept' } }])
    client.finish('Result ' + i)
    await flush()
    assert.equal(taskAt(i).result, 'Result ' + i)
  }

  await slots(0, 1, 2, 3)
  assert.equal(starts(), 4)
  for (const i of [0, 1, 2, 3]) jobs[i].approval = ask(i)
  const lost = jobs[2]
  const expired = lost.approval
  lost.client.disconnect()
  await slots(0, 1, 3, 4)
  assert.equal(taskAt(2).status, 'interrupted')
  assert.equal(p.issues.find((i) => i.id === expired).closed, 'Expired')

  // Leave three approvals open throughout. The released slot alone must
  // drain every other eligible queue without a manual pump or reconnect.
  for (let i = 4; i < 9; i++) {
    jobs[i].approval = ask(i)
    await finish(i)
    await slots(0, 1, 3, i + 1)
  }
  jobs[9].approval = ask(9)
  await act('reconnect')
  assert.equal(await act('task', lost.request), lost.task)
  await slots(0, 1, 3, 9)
  assert.equal(taskAt(2).status, 'interrupted')
  assert.equal(starts(), 10)
  const resume = { id: lost.task, key: id() }
  await act('resume', resume)
  await slots(0, 1, 3, 9)
  assert.equal(taskAt(2).status, 'queued')
  await finish(9)
  await slots(0, 1, 2, 3)
  assert.deepEqual(lost.client.resumes, [threadId])
  lost.approval = ask(2)
  await assert.rejects(act('resolve', { id: expired, answer: 'Decline' }))
  assert.deepEqual(lost.client.answers, [])
  for (const i of [3, 2, 1, 0]) await finish(i)
  await act('resume', resume)
  await slots()

  const [saved] = db.load()
  const usage = usageSnapshot(saved)
  assert.equal(saved.tasks.length, 10)
  assert.equal(starts(), 11)
  assert.equal(saved.issues.filter((i) => !i.closed).length, 0)
  assert.deepEqual(usage.waits, [])
  assert.equal(usage.roots.length, 10)
  for (const [i, { client, worker, task, accountId }] of jobs.entries()) {
    const turns = i === 2 ? 2 : 1
    const record = saved.tasks.find((t) => t.id === task)
    const meter = usage.workers.find((w) => w.worker === worker)
    assert.equal(record.status, 'completed')
    assert.equal(record.result, 'Result ' + i)
    assert.equal(client.answers.length, 1)
    assert.deepEqual(
      record.attempts.map((attempt) => attempt.status),
      i === 2 ? ['interrupted', 'completed'] : ['completed'],
    )
    assert.ok(client.starts.every((start) => start.threadId === threadId))
    assert.deepEqual(
      record.attempts.map((a) => a.id),
      client.starts.map((s) => s.clientUserMessageId),
    )
    assert.ok(
      record.attempts.every((a) => (a.accountId ?? 'default') === accountId && a.meter.tokens === i + 1),
    )
    assert.equal(usage.roots.find((r) => r.task === task).total, turns)
    assert.deepEqual([meter.turns, meter.tokens], [turns, turns * (i + 1)])
  }
})
