import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { CodexPool } from '../server/accounts/pool.mjs'
import { newTask } from '../server/assignments.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { authorizedTextTask } from '../server/providers/claude/dispatch.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { until } from './helpers/codex-loopback.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const selection = { model: 'claude-sonnet-4-6', effort: 'medium' }

function boot(db) {
  const calls = []
  const binding = {
    ...selection,
    cwd: '/private/empty',
    threadId: null,
    status: 'signed-in',
    version: '2.1.169',
    retired: false,
    busy: false,
  }
  const client = Object.assign(new EventEmitter(), {
    provider: 'claude',
    online: true,
    signedIn: true,
    models: [{ id: selection.model, efforts: [selection.effort], defaultEffort: selection.effort }],
    claudeBinding: () => ({ ...binding }),
    async rpc(method) {
      calls.push(method)
      if (method === 'thread/start') {
        binding.threadId = 'private-handle'
        return { thread: { id: binding.threadId, status: { type: 'idle' } } }
      }
      if (method === 'turn/start') {
        binding.busy = true
        return { turn: { id: id(), status: 'inProgress' } }
      }
      throw Error(method)
    },
  })
  const primary = Object.assign(new EventEmitter(), { online: true, signedIn: true, models: [] })
  const pool = new CodexPool([
    { id: 'default', name: 'Default', client: primary },
    { id: 'text', name: 'Text', client },
  ])
  const c = new Coordinator(db, pool)
  const [p] = c.projects
  const act = (type, details) => c.action({ type, key: id(), project: p.id, ...details })
  const read = () => c.snapshot().projects[0].workers.find((w) => w.provider === 'claude')
  return { c, p, act, read, binding, calls, client }
}

async function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(makeProject('Mixed', temporaryRepository(t), 'main'))
  const host = boot(db)
  await host.act('worker', { name: 'Writer', role: 'Docs' })
  const worker = await host.act('worker', {
    ...selection,
    name: 'Analyst',
    role: 'Summarize',
    receiveDelegation: false,
    accountId: 'text',
  })
  return { ...host, db, worker, w: host.p.workers.find((w) => w.id === worker) }
}

test('snapshots use the live binding without exposing it, authorizing work or touching Codex', async (t) => {
  const { c, p, w, db, client, binding, read, calls } = await fixture(t)
  const ungranted = newTask(p, w, { title: 'Unsubmitted' })
  p.tasks.push(ungranted)
  const live = structuredClone(p)
  const stored = db.load()
  const initial = read()
  assert.equal('textAssignmentHold' in initial, false)
  client.online = false
  assert.equal(read().textAssignmentHold, 'unverified')
  client.online = true
  client.signedIn = false
  assert.equal(read().textAssignmentHold, 'unverified')
  client.signedIn = true
  for (const patch of [{ version: '2.1.1' }, { threadId: 'other' }, { model: 'other' }, { effort: 'high' }]) {
    client.claudeBinding = () => ({ ...binding, ...patch })
    assert.equal(read().textAssignmentHold, 'unverified')
  }
  client.claudeBinding = () => {
    throw Error('/private/failure')
  }
  const failed = read()
  assert.equal(failed.textAssignmentHold, 'unverified')
  assert.doesNotMatch(JSON.stringify(failed), /private\/failure/)
  client.claudeBinding = () => binding
  assert.deepEqual(read(), initial)
  const snapshot = c.snapshot()
  assert.doesNotMatch(JSON.stringify(snapshot), /private\/empty/)
  assert.equal('textAssignmentHold' in snapshot.projects[0].workers.find((x) => x.id !== w.id), false)
  assert.deepEqual(p, live)
  assert.deepEqual(db.load(), stored)
  assert.equal(authorizedTextTask(c, w, ungranted), false)
  c.pump(p)
  assert.equal(w.run, undefined)
  assert.deepEqual(calls, [])
})

test('a busy current thread accepts a queued assignment, a retired thread requires a new worker', async (t) => {
  const { c, p, w, calls, binding, read, act, worker, db, client } = await fixture(t)
  await act('task', { worker, title: 'First' })
  await until(() => w.run?.turn || p.issues.length, 'first text turn')
  assert.ok(w.run?.turn, p.issues[0]?.reason)
  assert.equal(binding.busy, true)
  assert.equal(read().textAssignmentHold, undefined)
  const second = await act('task', { worker, title: 'Second', expectedTaskOwner: read().missionVersion })
  assert.equal(p.tasks.find((row) => row.id === second).status, 'queued')
  c.loaded.delete(w.codex)
  assert.equal(read().textAssignmentHold, 'unverified')
  c.loaded.add(w.codex)
  assert.equal(read().textAssignmentHold, undefined)
  const item = { id: id(), type: 'agentMessage', phase: 'final_answer', text: 'Done' }
  binding.busy = false
  const turn = { id: w.run.turn, status: 'completed', items: [item] }
  client.emit('event', { method: 'turn/completed', params: { threadId: binding.threadId, turn } })
  await until(() => w.run?.task === second && w.run.turn, 'queued text turn')
  assert.deepEqual(calls, ['thread/start', 'turn/start', 'turn/start'])
  binding.busy = false
  binding.retired = true
  client.emit('event', {
    method: 'turn/completed',
    params: {
      threadId: binding.threadId,
      turn: {
        id: w.run.turn,
        status: 'failed',
        items: [],
        error: { code: 'CLI_ERROR', message: 'Session lost' },
      },
    },
  })
  await until(() => !w.run, 'retirement')
  assert.equal(read().textAssignmentHold, 'new-worker')
  await assert.rejects(act('task', { worker, title: 'Third' }), /independent text/)
  assert.doesNotMatch(JSON.stringify(db.load()), /textAssignmentHold/)
  assert.deepEqual(calls, ['thread/start', 'turn/start', 'turn/start'])
})

test('an identical connected profile cannot reauthorize a worker after disconnect or restart', async (t) => {
  const { db, worker, client, calls, read, act } = await fixture(t)
  assert.equal(read().textAssignmentHold, undefined)
  client.emit('offline', 'Lost connection')
  assert.equal(read().textAssignmentHold, 'new-worker')
  await assert.rejects(act('task', { worker, title: 'Offline' }), /fresh worker/)
  client.emit('ready')
  assert.equal(read().textAssignmentHold, 'new-worker')
  const restarted = boot(db)
  assert.equal(restarted.read().textAssignmentHold, 'new-worker')
  assert.deepEqual(restarted.read().nextSettings, selection)
  await assert.rejects(restarted.act('task', { worker, title: 'No restart grant' }), /fresh worker/)
  assert.equal(restarted.p.tasks.length, 0)
  assert.deepEqual([...calls, ...restarted.calls], [])
  assert.doesNotMatch(JSON.stringify(db.load()), /textAssignmentHold/)
})
