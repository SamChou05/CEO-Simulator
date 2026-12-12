import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id } from '../server/store.mjs'

test('queue changes persist without preempting a turn, another queue or a dependency', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  let c = new Coordinator(db, new EventEmitter())
  const act = (type, args) => c.action({ type, project: 'demo', key: id(), ...args })
  const project = () => c.projects.find((p) => p.demo)
  const current = project().tasks.find((t) => t.worker === 'Nova')
  const first = await act('task', { worker: 'Nova', title: 'First' })
  const other = await act('task', { worker: 'Fern', title: 'Other queue' })
  const waiting = await act('task', { worker: 'Nova', title: 'Waiting for first', deps: [first] })
  const urgent = await act('task', { worker: 'Nova', title: 'Urgent' })
  await assert.rejects(act('prioritize', { id: waiting, worker: 'Nova' }), /ready tasks/)
  await assert.rejects(act('prioritize', { id: current.id, worker: 'Nova' }), /ready tasks/)
  await assert.rejects(act('prioritize', { id: first, worker: 'Fern' }), /changed owners/)
  const request = { id: urgent, worker: 'Nova', key: id() }
  await act('prioritize', request)
  await act('prioritize', request)
  assert.equal(current.status, 'working')
  assert.equal(project().events.filter((e) => e.text.includes('front of the queue')).length, 1)
  c = new Coordinator(db, new EventEmitter())
  assert.deepEqual(
    project()
      .tasks.slice(-4)
      .map((x) => x.id),
    [urgent, other, waiting, first],
  )
  await act('complete', { id: current.id })
  assert.equal(project().tasks.find((t) => t.id === urgent).status, 'working')
  assert.equal(project().tasks.find((t) => t.id === waiting).status, 'waiting')
  assert.equal(project().tasks.find((t) => t.id === first).status, 'queued')
})

test('moveQueued checks the displayed queue, preserves unrelated slots and starts the new head only once', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  let c = new Coordinator(db, new EventEmitter())
  const act = (type, data) => c.action({ type, key: id(), project: 'demo', ...data })
  const project = () => c.projects.find((p) => p.demo)
  const worker = 'Nova'
  const running = project().tasks.find((task) => task.worker === worker && task.status === 'working').id
  const add = (title, extra) => act('task', { title, worker, ...extra })
  const first = await add('First')
  const other = await add('Other', { worker: 'Fern' })
  const second = await add('Second')
  const waiting = await add('After first', { deps: [first] })
  const third = await add('Third')
  const fourth = await add('Fourth')
  const order = () =>
    project()
      .tasks.slice(-6)
      .map((task) => task.id)
  const queue = () =>
    c
      .snapshot()
      .projects.find((p) => p.demo)
      .tasks.filter((task) => task.worker === worker && task.status === 'queued')
      .map((task) => [task.id, task.assignmentVersion])
  const request = (id, position) => ({ id, worker, position, expectedQueue: queue() })
  const move = (data) => act('moveQueued', data)
  const old = request(first, 4)
  const key = id()
  const moveThird = { ...request(third, 2), key }
  await move(moveThird)
  assert.deepEqual(order(), [first, other, third, waiting, second, fourth])
  await assert.rejects(move(old), /queue changed/)
  const beforeEdit = request(first, 3)
  await act('editTask', { id: second, worker, title: 'Revised second', deps: [] })
  await assert.rejects(move(beforeEdit), /queue changed/)
  await move(request(first, 3))
  assert.deepEqual(order(), [third, other, second, waiting, first, fourth])
  await move(request(third, 1))
  c = new Coordinator(db, new EventEmitter())
  await move(moveThird)
  assert.deepEqual(order(), [third, other, second, waiting, first, fourth])
  assert.equal(project().events.filter((e) => e.text.includes('to queue position')).length, 2)
  const stale = request(second, 1)
  await act('complete', { id: running })
  await assert.rejects(move(stale), /queue changed/)
  assert.deepEqual(
    project()
      .tasks.filter((v) => v.worker === worker && v.status === 'working')
      .map((v) => v.id),
    [third],
  )
  assert.equal(project().tasks.find((v) => v.id === waiting).status, 'waiting')
})

test('moveQueued rejects malformed snapshots, invalid positions and a queue reserved for checkout verification', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const c = new Coordinator(db, new EventEmitter())
  const act = (type, data) => c.action({ type, key: id(), project: 'demo', worker: 'Nova', ...data })
  const a = await act('task', { title: 'First' })
  const b = await act('task', { title: 'Second' })
  const p = c.projects.find((p) => p.demo)
  const order = () => p.tasks.map((v) => v.id)
  const untouched = order()
  const expectedQueue = c
    .snapshot()
    .projects.find((p) => p.demo)
    .tasks.filter((v) => v.worker === 'Nova' && v.status === 'queued')
    .map((v) => [v.id, v.assignmentVersion])
  const move = (data) => act('moveQueued', { id: b, position: 1, expectedQueue, ...data })
  for (const position of [0, -1, 1.1, '2', true, 3, undefined])
    await assert.rejects(move({ position }), /valid queue position/)
  for (const stale of [
    undefined,
    [],
    true,
    'queue',
    [a, b],
    [expectedQueue[0], null],
    [...expectedQueue].reverse(),
    [
      [a, null],
      [b, null],
    ],
  ])
    await assert.rejects(move({ expectedQueue: stale }), /queue changed/)
  await assert.rejects(move({ worker: 'Fern' }), /changed owners/)
  p.workers.find((w) => w.id === 'Nova').run = { task: a, checking: true }
  await assert.rejects(move({}), /current start/)
  assert.deepEqual(order(), untouched)
})
