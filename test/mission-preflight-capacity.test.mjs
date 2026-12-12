import assert from 'node:assert/strict'
import test from 'node:test'
import { usageSnapshot } from '../server/usage/index.mjs'
import { capacityPreview } from '../src/missions/capacityPreview.mjs'

const stage = (worker, ...deps) => ({ worker, deps })
function project(extra = {}) {
  return {
    workerLimit: 99,
    workers: [{ id: 'a' }, { id: 'b' }, { id: 'old', archived: true }],
    tasks: [],
    issues: [],
    messages: [],
    ...extra,
  }
}

test('independence is structural, with repeated owners grouped once in plan order', () => {
  const p = project()
  const steps = [
    stage('b', 'later'),
    stage('a'),
    stage('old'),
    stage('b'),
    stage(''),
    stage('missing', 'later'),
  ]
  const before = structuredClone({ p, steps })
  const preview = capacityPreview(p, steps)
  assert.deepEqual(preview.roots, [2, 3, 4, 5])
  assert.deepEqual(preview.unassigned, [3, 5, 6])
  assert.deepEqual(
    preview.owners.map((o) => [o.worker.id, o.stages]),
    [
      ['b', [1, 4]],
      ['a', [2]],
    ],
  )
  assert.deepEqual({ p, steps }, before)
})

test('turn slots cover the project, while a review can occupy an owner without taking a slot', () => {
  const p = project({
    tasks: [{ id: 'review', worker: 'b', status: 'blocked' }],
    issues: [{ kind: 'review', task: 'review', worker: 'b' }],
    usage: { workers: {}, waits: {}, roots: {}, limits: { concurrent: 3, turns: 5, peer: 2 } },
  })
  p.workers[0].run = { checking: true }
  p.usage = usageSnapshot(p)
  p.usage.workers.reverse()
  const result = capacityPreview(p, [stage('b')])
  assert.equal(result.active, 1)
  assert.equal(result.limit, 3)
  assert.equal(result.free, 2)
  assert.equal(result.turns, 5)
  assert.equal(result.peer, 2)
  assert.equal(result.owners[0].issue, p.issues[0])
  assert.ok(result.owners[0].busy)
})

test('zero means uncapped, lower caps cannot create negative free slots and demo activity comes from usage', () => {
  const p = project({ demo: true })
  p.usage = usageSnapshot(p)
  p.usage.workers[0].active = p.usage.workers[1].active = true
  const open = capacityPreview(p, [stage('a')])
  assert.equal(open.active, 2)
  assert.ok(open.owners[0].busy)
  assert.equal(open.limit, 0)
  assert.equal(open.free, undefined)
  p.usage.limits.concurrent = 1
  assert.equal(capacityPreview(p, []).free, 0)
})

test('missing or inconsistent snapshots never infer slots from agent counts or team limits', () => {
  const p = project()
  const unknown = capacityPreview(p, [])
  assert.equal(unknown.limit, undefined)
  assert.equal(unknown.active, undefined)
  const rows = usageSnapshot(p).workers
  for (const workers of [
    undefined,
    {},
    rows.slice(1),
    [rows[0], rows[0], rows[2]],
    [...rows.slice(1), { worker: 'extra', active: false }],
    [...rows.slice(1), { worker: 'a', active: 'yes' }],
    rows,
  ]) {
    p.workers[0].run = { task: 'now' }
    p.usage = { workers, limits: { concurrent: 4, turns: -1, peer: '2' } }
    const result = capacityPreview(p, [stage('a')])
    assert.equal(result.limit, 4)
    assert.equal(result.active, undefined)
    assert.equal(result.free, undefined)
    assert.equal(result.turns, undefined)
    assert.equal(result.peer, undefined)
    assert.ok(result.owners[0].busy)
  }
})

test('open owner issues, unanswered outbound questions and queued work remain distinct', () => {
  const question = { kind: 'question', from: 'b', to: 'a', state: 'received' }
  const p = project({
    tasks: [
      { worker: 'a', status: 'working' },
      ...['queued', 'queued', 'waiting', 'completed', 'cancelled'].map((status) => ({ worker: 'b', status })),
    ],
    issues: [
      { worker: 'b', closed: 'answered' },
      { worker: 'a', kind: 'permission' },
    ],
    messages: [{ ...question, state: 'acted' }, { ...question, dismissed: true }, question],
  })
  const [a, b] = capacityPreview(p, [stage('a'), stage('b')]).owners
  assert.ok(a.busy)
  assert.equal(a.queued, 0)
  assert.equal(a.issue, p.issues[1])
  assert.equal(a.question, undefined)
  assert.equal(b.busy, false)
  assert.equal(b.queued, 2)
  assert.equal(b.issue, undefined)
  assert.equal(b.question, question)
})

test('connection is project-wide and an absent sign-in flag cannot confirm readiness', () => {
  const p = project()
  for (const [snapshot, state] of [
    [undefined, 'unknown'],
    [{ online: true }, 'unknown'],
    [{ online: false, signedIn: true }, 'offline'],
    [{ online: true, signedIn: false }, 'signed-out'],
    [{ online: true, signedIn: true }, 'online'],
  ])
    assert.equal(capacityPreview(p, [], snapshot).connection, state)
  assert.equal(capacityPreview(project({ demo: true }), [], { online: false }).connection, 'demo')
})

test('inactive rows never release a submitted or confirmed turn in a contradictory snapshot', () => {
  const p = project()
  const owner = p.workers[0]
  owner.queuePaused = true
  p.usage = usageSnapshot(p)
  p.usage.limits.concurrent = 1
  owner.run = { key: 'bind', task: 'work' }
  const info = () => capacityPreview(p, [stage('a')])
  assert.equal(info().active, 0)
  assert.ok(info().owners[0].busy)
  assert.equal(info().owners[0].slot, false)
  owner.run.turn = 'confirmed'
  assert.equal(info().active, undefined)
  delete owner.run.turn
  owner.run.settings = {}
  assert.equal(info().active, undefined)
  delete owner.run.settings
  p.usage.workers[0].startedAt = 0
  assert.equal(info().active, undefined)
  p.usage.workers[0].active = true
  assert.equal(info().free, 0)
})
