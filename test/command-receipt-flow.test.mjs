import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

test('reviewers can inspect the right command after a revision, event rollover and SQLite restart', async (t) => {
  let db
  t.after(() => db?.close())
  const cwd = temporaryRepository(t)
  const file = join(cwd, '.git', 'review.sqlite')
  const project = makeProject('Receipts', cwd, 'main')
  const worker = id()
  project.workers.push({ id: worker, name: 'Iris', role: 'Developer', chat: [] })
  db = new Store(file)
  db.save(project)
  const calls = []
  let c, client
  function connect() {
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      calls.push({ method, params })
      if (method === 'thread/start') return { thread: { id: id() } }
      if (method === 'turn/start') return { turn: { id: id() } }
      return {}
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    client.emit('ready')
  }
  connect()
  const snapshot = () => c.snapshot().projects[0]
  const review = () => snapshot().issues.find((i) => i.kind === 'review' && !i.closed)
  async function act(type, data) {
    const result = await c.action({ project: project.id, key: id(), type, ...data })
    await flush()
    return result
  }
  const task = await act('task', { worker, title: 'Check the patch', review: true })
  // A provider may reuse an item ID in another turn on the same thread.
  const itemId = 'cmd-1'
  const command = 'cd app\nnode --test'
  async function submitResult(exitCode, aggregatedOutput, result) {
    const [{ codex: threadId, run }] = snapshot().workers
    assert.ok(run.turn)
    const turnId = run.turn
    const emit = (method, data) => client.emit('event', { method, params: { threadId, turnId, ...data } })
    const item = { id: itemId, type: 'commandExecution', command }
    emit('item/started', { item: { ...item, status: 'inProgress' } })
    emit('item/completed', { item: { ...item, status: 'completed', exitCode, aggregatedOutput } })
    emit('item/completed', { item: { type: 'agentMessage', id: id(), text: result } })
    emit('turn/completed', { turn: { id: turnId, status: 'completed' } })
    await flush()
    assert.equal(review().result, result)
    return { task, worker, turn: turnId, attempt: run.key }
  }
  const first = await submitResult(1, 'First attempt failed', 'Needs another fix')
  await act('resolve', { id: review().id, answer: 'Correct the dependency check.', revise: true })
  const output = 'Ignored prefix' + 'x'.repeat(2994) + 'Passed'
  const second = await submitResult(0, output, 'Ready for review')
  assert.notEqual(first.attempt, second.attempt)
  assert.notEqual(first.turn, second.turn)
  const issue = review()
  const history = () => db.history(project).filter((event) => event.commandReceipt)
  const [latest, earlier] = history()
  assert.equal(history().length, 2)
  assert.equal(latest.kind, 'command')
  assert.equal(latest.worker, worker)
  assert.equal(latest.ref, itemId)
  assert.equal(latest.detail, command + '\n' + output.slice(-3000))
  assert.deepEqual(latest.commandReceipt, {
    task,
    attempt: second.attempt,
    turn: second.turn,
    exitCode: 0,
    commandLength: command.length,
    truncated: true,
  })
  assert.equal(earlier.commandReceipt.exitCode, 1)
  assert.equal(earlier.detail, command + '\nFirst attempt failed')
  assert.equal(earlier.commandReceipt.truncated, false)
  const turns = calls.filter((row) => row.method === 'turn/start')
  assert.equal(turns.length, 2)
  assert.doesNotMatch(groupText(turns[1].params.additionalContext), /First attempt failed/)

  // Evict both commands from the live snapshot before recreating the host.
  c.observe(
    c.projects[0],
    ...Array.from({ length: 200 }, () => ({
      id: id(),
      at: Date.now(),
      worker,
      kind: 'task',
      text: 'Newer activity',
      ref: task,
    })),
  )
  db.close()
  db = new Store(file)
  connect()
  const before = structuredClone(snapshot())
  assert.equal(before.events.length, 200)
  assert.ok(before.events.every((row) => row.text === 'Newer activity'))
  const changes = () => db.db.prepare('SELECT total_changes() AS n').get().n
  const writes = changes()
  const rpcCount = calls.length
  for (const [scope, receipt] of [
    [second, latest],
    [first, earlier],
    [second, latest],
  ]) {
    assert.deepEqual(await act('attemptCommands', scope), { ...scope, commands: [receipt], more: false })
  }
  assert.equal(changes(), writes)
  assert.equal(calls.length, rpcCount)
  assert.deepEqual(history(), [latest, earlier])
  assert.deepEqual(snapshot(), before)
  assert.equal(review().id, issue.id)
  await act('resolve', { id: issue.id, answer: 'Accept result', reviewChanges: issue.reviewChanges })
  const [saved] = db.load()
  assert.equal(saved.tasks[0].status, 'completed')
  assert.equal(saved.issues.find((row) => row.id === issue.id).acceptance.attempt, second.attempt)
  assert.equal(calls.filter((row) => row.method === 'turn/start').length, 2)
  assert.deepEqual(history(), [latest, earlier])
})
