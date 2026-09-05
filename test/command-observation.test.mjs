import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const command = 'printf "🧭"\nnode --test'
const item = { type: 'commandExecution', id: 'cmd', command, status: 'completed' }

async function fixture(t, early) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Inspect', '/fixture', 'main')
  project.workers.push({ id: 'dev', codex: 'thread', name: 'Dev', role: 'Engineer', chat: [] })
  db.save(project)
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.rpc = async (method, args) => {
    if (method !== 'turn/start') return {}
    const turn = { id: id() }
    early?.(client, args.threadId, turn.id)
    return { turn }
  }
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async () => {}
  const [p] = c.projects
  const [worker] = p.workers
  const assign = async () => {
    await c.action({ type: 'task', project: p.id, key: id(), worker: worker.id, title: 'Verify tests' })
    await flush()
    assert.ok(worker.run?.turn)
  }
  await assign()
  const emit = (fields, scope = {}, method = 'item/completed') =>
    client.emit('event', {
      method,
      params: { threadId: worker.codex, turnId: worker.run?.turn, item: { ...item, ...fields }, ...scope },
    })
  const commands = () => db.history(p).filter((event) => event.kind === 'command')
  return { c, p, worker, db, emit, assign, commands }
}

test('command completion persists one receipt on the existing event and keeps multiline boundaries', async (t) => {
  const { p, worker, db, commands, emit, c } = await fixture(t)
  const [task] = p.tasks
  const [attempt] = task.attempts
  emit({}, {}, 'item/started')
  const output = 'not stored' + 'z'.repeat(2998) + '🧭'
  emit({ aggregatedOutput: output, exitCode: 2, status: 'failed' })
  const [finished, started, ...rest] = commands()
  assert.deepEqual(rest, [])
  assert.equal(started.detail, command)
  assert.equal(started.text, 'Running command')
  assert.ok(!('commandReceipt' in started))
  assert.equal(finished.worker, worker.id)
  assert.equal(finished.ref, item.id)
  assert.equal(finished.text, 'Command failed')
  assert.deepEqual(finished.commandReceipt, {
    task: task.id,
    attempt: attempt.id,
    turn: attempt.turn,
    exitCode: 2,
    commandLength: command.length,
    truncated: true,
  })
  assert.equal(finished.detail, command + '\n' + output.slice(-3000))
  assert.equal(finished.detail.slice(0, finished.commandReceipt.commandLength), command)
  assert.doesNotMatch(JSON.stringify(finished), /not stored/)
  assert.deepEqual(c.snapshot().projects[0].events[0], finished)
  assert.deepEqual(db.load()[0].events[0], finished)
})

test('only explicit integer exit codes count, and missing or non-text output is incomplete', async (t) => {
  const { emit, commands } = await fixture(t)
  for (const [exitCode, aggregatedOutput, code, truncated] of [
    [0, 'x'.repeat(3000), 0, false],
    [1, '', 1, false],
    [undefined, 'All tests passed. Exit code 0.', null, false],
    ['0', 'passed', null, false],
    [0.5, undefined, null, true],
    [null, null, null, true],
    [0, 123, 0, true],
  ]) {
    emit({ id: id(), exitCode, aggregatedOutput })
    const [event] = commands()
    assert.equal(event.commandReceipt.exitCode, code)
    assert.equal(event.commandReceipt.truncated, truncated)
    assert.equal(event.detail, command + '\n' + String(aggregatedOutput ?? ''))
  }
})

test('legacy or malformed command activity never acquires a task receipt', async (t) => {
  const { emit, worker, commands } = await fixture(t)
  const legacy = (fields, scope) => {
    const before = commands().length
    emit(fields, scope)
    const events = commands()
    assert.equal(events.length, before + 1)
    assert.ok(!('commandReceipt' in events[0]))
  }
  for (const scope of [
    { turnId: undefined },
    { turnId: null },
    { turnId: '', turn: { id: worker.run.turn } },
  ])
    legacy({}, scope)
  for (const bad of [undefined, null, 0, '', '  ', 'id\n', 'x'.repeat(513), '\ud800']) legacy({ id: bad })
  for (const bad of [undefined, 0, {}, '', '  ']) legacy({ command: bad })
  const run = worker.run
  for (const bad of [{ key: undefined }, { task: undefined }, { key: 4 }, { task: '  ' }]) {
    worker.run = { ...run, ...bad }
    legacy({})
  }
})

test('a delivery turn on the same worker cannot add receipts to its previous assignment', async (t) => {
  const { c, p, worker, emit, commands } = await fixture(t)
  await c.finish(p, worker, { id: worker.run.turn, status: 'completed' })
  await c.action({
    type: 'message',
    project: p.id,
    key: id(),
    to: worker.id,
    kind: 'message',
    text: 'An update',
  })
  await flush()
  assert.ok(worker.run?.turn && worker.run.delivery)
  assert.equal(worker.run.task, undefined)
  emit({ exitCode: 0, aggregatedOutput: 'ok' })
  const [activity] = commands()
  assert.equal(activity.text, 'Command finished')
  assert.ok(!('commandReceipt' in activity))
})

test('early command notifications require confirmation and stale events cannot follow the next task', async (t) => {
  const { c, p, worker, commands, emit, assign } = await fixture(t, (client, threadId, turnId) => {
    for (const token of ['stale', turnId])
      client.emit('event', {
        method: 'item/completed',
        params: { threadId, turnId: token, item: { ...item, exitCode: 0, aggregatedOutput: 'ok' } },
      })
  })
  const first = worker.run
  assert.equal(commands().length, 1)
  await c.finish(p, worker, { id: first.turn, status: 'completed' })
  emit({}, { turnId: first.turn })
  await assign()
  for (const scope of [
    { turnId: first.turn },
    { turn: { id: first.turn } },
    { threadId: undefined },
    { threadId: 'different' },
  ])
    emit({}, scope)
  assert.deepEqual(
    commands().map(({ commandReceipt: r }) => [r.task, r.attempt, r.turn]),
    [worker.run, first].map((r) => [r.task, r.key, r.turn]),
  )
})
