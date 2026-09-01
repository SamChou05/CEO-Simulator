import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { usageGate, usageSnapshot, usageStarted } from '../server/usage/index.mjs'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/overview/budgets.ts', import.meta.url))],
  format: 'esm',
  bundle: true,
  write: false,
})
const { budgetOverview, workspaceWaiting } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)

const task = (id, worker, status = 'queued') => ({ id, worker, title: id, status, deps: [] })
function project() {
  return {
    id: 'docs',
    name: 'Docs',
    workers: ['Ada', 'Ben'].map((name) => ({ id: name, name })),
    tasks: [task('docs', 'Ada'), task('tests', 'Ben')],
    messages: [],
    issues: [],
    usage: {
      limits: { concurrent: 2, turns: 10, peer: 4 },
      workers: {},
      waits: {},
      roots: { 'task:docs': { turns: 8, peer: 3, total: 18 } },
    },
  }
}
const snapshot = (p) => ({ ...p, usage: usageSnapshot(p) })
const overview = (p) => budgetOverview([snapshot(p)])[0]

test('workspace waits count ready workers once per real project, separately from local waits', () => {
  const live = snapshot(project())
  const wait = {
    kind: 'capacity',
    workspace: true,
    worker: 'Ada',
    reason: 'Waiting for a workspace turn slot.',
  }
  live.usage.waits = [
    { ...wait, root: 'task:docs', task: 'docs' },
    { ...wait, root: 'message:ping', message: 'ping' },
    { kind: 'capacity', worker: 'Ben', root: 'task:tests', task: 'tests' },
  ]
  const [row] = budgetOverview([live])
  assert.deepEqual([row.workspaceWaiting, row.waiting, row.holds.length], [1, 1, 0])
  const other = { ...live, id: 'api', paused: true, workers: [] }
  const demo = { ...live, id: 'demo', demo: true }
  assert.equal(workspaceWaiting([live, live, other, demo, { id: 'empty' }]), 2)
  assert.equal(workspaceWaiting([demo]), 0)
})

test('reservations, capacity and charged starts follow the server even across pauses', () => {
  const p = project()
  const [ada, ben] = p.workers
  p.usage.limits.concurrent = 1
  ada.run = { task: 'docs', key: 'connecting' }
  usageGate(p, ben, p.tasks[1])
  const reserved = overview(p)
  assert.deepEqual([reserved.active, reserved.limit, reserved.connecting, reserved.waiting], [1, 1, 1, 1])
  assert.deepEqual(reserved.holds, [])
  assert.equal(reserved.rows.length, 1)
  assert.deepEqual(
    reserved.rows[0].counters.map((c) => [c.used, c.cap]),
    [
      [8, 10],
      [3, 4],
    ],
  )
  ada.queuePaused = true
  const displaced = overview(p)
  assert.equal(displaced.unreserved, 1)
  assert.deepEqual([displaced.active, displaced.connecting, displaced.waiting], [0, 0, 0])
  assert.match(displaced.rows[0].source, /Ada .*queue paused/)
  ada.queuePaused = false
  usageStarted(p, ada, { now: 100 })
  ada.queuePaused = p.paused = true
  const charged = overview(p)
  assert.deepEqual([charged.active, charged.connecting, charged.rows[0].counters[0].used], [1, 0, 9])
})

test('a connecting mission stage can reserve the final allowance while a project slot remains', () => {
  const p = project()
  p.missions = [{ id: 'ship', goal: 'Ship', steps: [{ task: 'docs' }, { task: 'tests' }], turnLimit: 19 }]
  p.workers[0].run = { key: 'binding', task: 'docs' }
  assert.equal(usageGate(p, p.workers[1], p.tasks[1]).kind, 'capacity')
  const info = overview(p)
  assert.deepEqual([info.active, info.limit, info.connecting, info.waiting], [1, 2, 1, 1])
  assert.deepEqual(info.holds, [])
  const mission = info.rows.find((row) => row.key === 'mission:ship')
  assert.deepEqual(mission.counters, [{ label: 'lifetime turns', used: 18, cap: 19 }])
  assert.equal(mission.atLimit, false)
})

test('mission lifetime survives renewal and follows delegated work and immediate replies only', () => {
  const p = project()
  p.missions = [{ id: 'ship', goal: 'Ship', steps: [{ task: 'docs' }], turnLimit: 20 }]
  p.tasks[0].status = 'completed'
  Object.assign(p.usage.roots['task:docs'], { turns: 0, peer: 0 })
  assert.deepEqual(overview(p).rows, [])
  p.tasks[1].parent = 'docs'
  const [mission] = overview(p).rows
  assert.equal(mission.key, 'mission:ship')
  assert.match(mission.source, /Ben/)
  assert.equal(mission.counters[0].used, 18)
  p.tasks[1].status = 'cancelled'
  p.messages = [{ id: 'msg', state: 'sent', to: 'Ben', usageRoot: 'task:docs' }]
  assert.deepEqual(overview(p).rows, [mission])
  p.messages[0].defer = true
  assert.deepEqual(overview(p).rows, [])
})

test('a real mission hold replaces its root and cumulative advisories even under project pause', () => {
  const p = project()
  p.missions = [{ id: 'ship', goal: 'Ship', steps: [{ task: 'docs' }, { task: 'tests' }], turnLimit: 18 }]
  p.paused = true
  const [at, near] = overview(p).rows
  assert.ok(at.atLimit && !near.atLimit)
  assert.equal(usageGate(p, p.workers[0], p.tasks[0]).kind, 'mission')
  assert.equal(usageGate(p, p.workers[1], p.tasks[1]).kind, 'mission')
  const current = overview(p)
  assert.deepEqual(current.rows, [])
  assert.deepEqual(
    current.holds.map((h) => h.key),
    ['mission:ship'],
  )
  assert.deepEqual(current.holds[0].counter, { label: 'lifetime turns', used: 18, cap: 18 })
  p.workers[0].queuePaused = true
  assert.equal(overview(p).holds.length, 1)
  p.workers[1].queuePaused = true
  assert.deepEqual(overview(p).holds, [])
  assert.equal(overview(p).rows.length, 2)
})

test('unlimited, inactive, unknown and demo usage never inflate cross-project totals', () => {
  const p = project()
  p.tasks[0].status = 'completed'
  p.usage.roots['task:unknown'] = { turns: 12, peer: 5, total: 12 }
  p.usage.roots['message:docs'] = { turns: 7, peer: 4, total: 7 }
  assert.deepEqual(overview(p).rows, [])
  p.messages = [{ id: 'docs', to: 'Ada', text: 'Question', state: 'sent' }]
  const [peer] = overview(p).rows
  assert.deepEqual([peer.key, peer.counters[0].label, peer.title], ['message:docs', 'peer turns', 'Question'])
  p.issues.push({ id: 'budget:message:docs', kind: 'budget' })
  assert.deepEqual(overview(p).rows, [])
  assert.deepEqual(overview(p).holds, [])
  p.issues = []
  p.usage.limits = { concurrent: 0, turns: 0, peer: 0 }
  const live = snapshot(p)
  live.usage.workers.pop()
  const demo = { ...live, id: 'demo', demo: true }
  const before = structuredClone(live)
  assert.deepEqual(budgetOverview([demo]), [])
  const [row] = budgetOverview([demo, live])
  assert.equal(row.active, undefined)
  assert.deepEqual(row.rows, [])
  assert.deepEqual(live, before)
})

test('same-named task and message budgets have separate holds, never additional warnings', () => {
  const p = project()
  p.usage.roots['task:docs'].turns = 10
  p.usage.roots['message:docs'] = { turns: 7, peer: 4, total: 7 }
  const message = { id: 'docs', from: 'Ada', to: 'Ben', text: 'Question', state: 'sent' }
  p.messages.push(message)
  assert.equal(usageGate(p, p.workers[0], p.tasks[0]).kind, 'turns')
  assert.equal(usageGate(p, p.workers[1], undefined, message).kind, 'peer')
  const live = snapshot(p)
  live.issues = live.usage.waits.map((w) => ({ kind: 'budget', id: 'budget:' + w.root }))
  const [view] = budgetOverview([live])
  assert.deepEqual(view.rows, [])
  assert.deepEqual(
    view.holds.map(({ key, counter }) => [key, counter.label, counter.used, counter.cap]),
    [
      ['task:docs', 'turns', 10, 10],
      ['message:docs', 'peer turns', 4, 4],
    ],
  )
  // A missing counter does not erase an actual decision or invent usage.
  live.usage.roots = []
  const [partial] = budgetOverview([live])
  assert.deepEqual(
    partial.holds.map((h) => h.limit),
    ['Turn limit', 'Peer limit'],
  )
  assert.ok(partial.holds.every((h) => !h.counter))
})

test('a single lifetime counter follows the assignment even if a peer reaches the hold first', () => {
  const p = project()
  const root = 'task:docs'
  p.tasks[0].status = 'completed'
  p.tasks[1].parent = 'docs'
  p.usage.ceilings = { [root]: 19 }
  delete p.usage.limits
  const [row] = overview(p).rows
  assert.equal(row.key, root)
  assert.deepEqual(row.counters, [{ label: 'lifetime turns', used: 18, cap: 19 }])
  p.usage.limits = { concurrent: 1, turns: 8, peer: 3 }
  p.usage.ceilings[root] = 18
  const reply = { id: 'reply', from: 'Ben', to: 'Ada', kind: 'message', state: 'sent', usageRoot: root }
  p.messages.push(reply)
  usageGate(p, p.workers[0], undefined, reply)
  usageGate(p, p.workers[1], p.tasks[1])
  const { holds, rows } = overview(p)
  assert.deepEqual(rows, [])
  assert.deepEqual(holds, [
    {
      key: root,
      scope: 'Assignment ceiling',
      limit: 'Assignment ceiling',
      source: 'Ada, Ben',
      counter: { label: 'lifetime turns', used: 18, cap: 18 },
    },
  ])
  delete p.usage.ceilings
  assert.deepEqual(overview(p).holds[0].counter, { label: 'turns', used: 8, cap: 8 })
})
