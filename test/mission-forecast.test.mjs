import test from 'node:test'
import assert from 'node:assert/strict'
import { capacityPreview } from '../src/missions/capacityPreview.mjs'
import { scopePreview } from '../src/missions/scopePreview.mjs'
import { firstTurns, forecastInputs, launchQueue } from '../src/missions/firstTurns.mjs'

const project = (...ids) => ({
  cwd: '/work',
  workers: ids.map((id) => ({ id, name: id })),
  tasks: [],
  messages: [],
  issues: [],
  usage: { limits: { concurrent: 2 }, workers: ids.map((worker) => ({ worker, active: false })), waits: [] },
})
function stage(id, worker = id, extra = {}) {
  return { id, title: id, worker, files: id, deps: [], codeDeps: [], review: false, ...extra }
}
function trial(p, steps, limit, turnLimit, snapshot = { online: true, signedIn: true }) {
  return firstTurns(
    launchQueue(p),
    steps,
    capacityPreview(p, steps, snapshot),
    scopePreview(p, steps),
    limit,
    turnLimit,
  )
}
const reasons = (result) => result.rows.map((row) => row.reason)

test('one pass uses worker order, one root per worker, and the actual graph even for forward links', () => {
  const p = project('a', 'b', 'c')
  const steps = [
    stage('ship', 'c', { deps: ['test'], codeDeps: ['test'] }),
    stage('docs', 'b'),
    stage('test', 'a', { review: true }),
    stage('extra', 'a'),
    stage('manual', 'c'),
  ]
  const copy = structuredClone({ p, steps })
  assert.deepEqual(reasons(trial(p, steps, 1)), [
    'After stage 3 · review 3 · verify commit',
    'Needs a free slot',
    'Could start',
    'Owner shared with stage 3',
    'Needs a free slot',
  ])
  assert.equal(trial(p, steps).possible, 2)
  assert.equal(trial(p, steps, 0).possible, 3)
  assert.equal(trial(p, steps, Number.MAX_SAFE_INTEGER).possible, 3)
  assert.equal(trial(p, steps, 0, 1).rows[1].reason, 'Mission turn limit')
  assert.deepEqual({ p, steps }, copy)
})

test('queued owners outside the plan compete for slots, held queues and already active owners do not double count', () => {
  const p = project('active', 'prior', 'new', 'later')
  p.usage.workers[0].active = true
  p.tasks = ['active', 'prior', 'prior', 'later'].map((worker, i) => ({
    worker,
    id: String(i),
    status: 'queued',
  }))
  const steps = [stage('new'), stage('prior'), stage('active')]
  const actual = trial(p, steps)
  assert.deepEqual(reasons(actual), ['Needs a free slot', 'Queued work ahead', 'Owner busy'])
  assert.equal(actual.ahead, 1)
  assert.equal(actual.free, 1)
  assert.equal(trial(p, steps, 1).free, 0)
  assert.equal(trial(p, steps, 3).possible, 1)
  p.tasks[1].delegatedWait = { task: 'running', worker: 'active' }
  assert.equal(trial(p, steps).possible, 1)
  assert.match(trial(p, steps).rows[1].reason, /checkout/)
  delete p.tasks[1].delegatedWait
  p.usage.waits = [{ worker: 'prior', kind: 'mission' }]
  assert.equal(trial(p, steps).possible, 1)
  assert.match(trial(p, steps).rows[1].reason, /budget decision/)
  p.usage.waits[0].kind = 'capacity'
  assert.equal(trial(p, steps).possible, 0)
})

test('pausing a running owner keeps its current slot and files but prevents new starts at every trial cap', () => {
  const p = project('a', 'b', 'c', 'd')
  p.workers[0].queuePaused = true
  p.workers[0].run = { task: 'live' }
  p.usage.workers[0].active = true
  p.tasks.push({ id: 'live', worker: 'a', status: 'working', files: 'web' })
  const steps = [stage('a'), stage('b', 'b', { files: 'web/auth' }), stage('c'), stage('d')]
  const current = trial(p, steps)
  assert.equal(current.free, 1)
  assert.deepEqual(reasons(current), [
    'Agent queue paused',
    'Files in use · overlap review',
    'Could start',
    'Needs a free slot',
  ])
  assert.equal(trial(p, steps, 0).possible, 2)
  delete p.workers[0].run
  p.usage.workers[0].active = false
  p.tasks[0].status = 'completed'
  assert.equal(trial(p, steps, 0).possible, 3)
  p.workers[0].queuePaused = false
  assert.equal(trial(p, steps, 0).possible, 4)
})

test('paused deliveries and assignments outside the plan do not take trial slots or reserve queued files', () => {
  const p = project('task', 'mail', 'free')
  p.workers[0].queuePaused = p.workers[1].queuePaused = true
  p.tasks.push({ id: 'prior', worker: 'task', status: 'queued', files: 'web' })
  p.messages.push({ id: 'msg', to: 'mail', state: 'sent' })
  p.usage.waits = [
    { kind: 'capacity', worker: 'task' },
    { kind: 'capacity', worker: 'mail' },
  ]
  const steps = [stage('free', 'free', { files: 'web/auth' })]
  const info = capacityPreview(p, steps, { online: true, signedIn: true })
  const { queue, scope } = forecastInputs(p, steps, scopePreview(p, steps))
  const preview = firstTurns(queue, steps, info, scope, 1)
  assert.equal(preview.ahead, 0)
  assert.deepEqual(reasons(preview), ['Could start'])
  assert.equal(scope.conflicts.length, 0)
})

test('paused queues remain explicit alongside shared owners, dependencies and global holds', () => {
  const p = project('a', 'b')
  p.workers[0].queuePaused = true
  const steps = [
    stage('a'),
    stage('other', 'a'),
    stage('after', 'a', { deps: ['b'], codeDeps: ['b'] }),
    stage('b', 'b', { review: true }),
  ]
  assert.deepEqual(reasons(trial(p, steps, 0, 1)), [
    'Agent queue paused',
    'Owner shared with stage 1 · Agent queue paused',
    'After stage 4 · review 4 · verify commit · Agent queue paused',
    'Could start',
  ])
  p.paused = true
  assert.equal(trial(p, steps, 0).rows[0].reason, 'Needs project resume · Agent queue paused')
})

test('holds are attached to a worker or delivery, including parked questions and deferred messages', () => {
  const p = project('a', 'b', 'c', 'd')
  const steps = p.workers.map(({ id }) => stage(id))
  p.messages = [
    { id: 'q', from: 'a', to: 'b', kind: 'question', state: 'sent' },
    { to: 'd', state: 'sent', defer: true },
    { to: 'd', state: 'sent', resume: 'missing' },
  ]
  p.issues = [{ kind: 'review', worker: 'c' }]
  assert.deepEqual(reasons(trial(p, steps)), [
    'Awaiting a reply',
    'Message ahead',
    'Review pending',
    'Could start',
  ])
  p.issues.push({ kind: 'exchange', worker: 'b', deliveries: ['q'] })
  assert.equal(trial(p, steps, 0).possible, 3)
  p.issues[0].closed = 'Accepted'
  assert.equal(trial(p, steps, 0).possible, 4)
})

test('same checkout overlap holds follow the selected owners, not editor order', () => {
  const p = project('a', 'b', 'c')
  const steps = [stage('child', 'c', { files: 'web/src' }), stage('parent', 'b', { files: 'web' })]
  assert.deepEqual(reasons(trial(p, steps)), ['Overlaps stage 2', 'Could start'])
  p.tasks = [{ id: 't', worker: 'a', status: 'working', files: 'web/docs' }]
  assert.deepEqual(reasons(trial(p, steps)), ['Overlaps stage 2', 'Files in use · overlap review'])
  p.tasks[0].status = 'waiting'
  p.workers[0].run = { checking: true, task: 't' }
  p.usage.workers[0].active = true
  assert.deepEqual(reasons(trial(p, steps)), ['Could start', 'Checkout check in progress'])
  p.workers[1].cwd = '/other'
  p.tasks[0].checkRuns = [{ status: 'running' }]
  assert.deepEqual(reasons(trial(p, steps)), ['Checkout check running', 'Could start'])
})

test('incomplete snapshots and invalid limits cannot advertise capacity, pause and offline override cap increases', () => {
  const p = project('a', 'b')
  p.workers[1].archived = true
  const steps = [stage('a'), stage('b')]
  assert.equal(trial(p, steps).rows[1].reason, 'Choose an owner')
  for (const n of ['x', -1, 1_000_001]) assert.equal(trial(p, steps, 0, n).possible, undefined)
  assert.equal(trial(p, steps, 0, 0, {}).possible, undefined)
  assert.equal(trial(p, steps, 0, 0, { online: false }).possible, 0)
  assert.equal(trial(p, steps, 0, 0, { online: true, signedIn: false }).possible, 0)
  p.demo = true
  assert.equal(trial(p, steps, 0, 0, {}).possible, 1)
  p.usage.workers.pop()
  assert.equal(trial(p, steps, 0).possible, undefined)
  p.paused = true
  assert.equal(trial(p, steps, 0).possible, 0)
})

const snapshot = (limit, occupied, connecting = 0) => ({
  online: true,
  signedIn: true,
  workspaceCapacity: { limit, occupied, connecting, revision: 1 },
})

test('a stale connection or storage hold cannot advertise starts from an earlier signed-in snapshot', () => {
  const p = project('a', 'b')
  const steps = [stage('a'), stage('b')]
  const live = snapshot(3, 0)
  for (const hold of [{ activityStale: true }, { storageHold: { id: 'save', since: 1 } }]) {
    const unavailable = { ...p, ...hold }
    const info = capacityPreview(unavailable, steps, live)
    assert.equal(info.free, undefined)
    assert.equal(info.workspace, null)
    const estimate = trial(unavailable, steps, 3, 0, live)
    assert.equal(estimate.possible, undefined)
    assert.deepEqual(reasons(estimate), ['Availability unknown', 'Availability unknown'])
  }
  assert.equal(trial(p, steps, 3, 0, live).possible, 2)
})

test('text work competes for launch slots independently of Codex checkout locks and sign-in changes', () => {
  const p = project('analyst', 'gate', 'shared', 'isolated')
  const primary = { id: 'default', provider: 'codex', name: 'Default', online: true, signedIn: true }
  const text = { ...primary, id: 'text', provider: 'claude', name: 'Text' }
  Object.assign(p.workers[0], { provider: 'claude', accountId: text.id })
  p.workers[3].cwd = '/branch'
  const queued = { id: 'summary', worker: 'analyst', status: 'queued', files: '' }
  const run = { id: 'run', worker: 'gate', cwd: p.cwd, status: 'running' }
  p.tasks = [queued, { id: 'lint', worker: 'gate', status: 'waiting', requireCheck: true, checkRuns: [run] }]
  const steps = [stage('shared', 'shared', { files: 'src' }), stage('isolated', 'isolated', { files: 'src' })]
  const estimate = (slots, occupied, accounts = [primary, text]) =>
    trial(p, steps, undefined, 0, { ...snapshot(slots, occupied), accounts })
  const planned = estimate(1, 0)
  assert.equal(planned.ahead, 1)
  assert.deepEqual(reasons(planned), ['Checkout check running', 'Needs a workspace slot'])
  const signedOut = estimate(1, 0, [primary, { ...text, signedIn: false }])
  assert.equal(signedOut.ahead, 0)
  assert.deepEqual(reasons(signedOut), ['Checkout check running', 'Could start'])
  const changed = estimate(2, 0, [{ ...primary, accountChanged: true }, text])
  assert.equal(changed.ahead, 1)
  assert.deepEqual(reasons(changed), ['Default · Sign-in changed', 'Default · Sign-in changed'])

  queued.status = 'working'
  p.workers[0].run = { key: 'attempt', task: queued.id, turn: 'turn' }
  Object.assign(p.usage.workers[0], { active: true, startedAt: 1 })
  const active = estimate(2, 1)
  assert.equal(active.free, 1)
  assert.equal(active.ahead, 0)
  assert.deepEqual(reasons(active), ['Checkout check running', 'Could start'])
  assert.equal(estimate(1, 1).possible, 0)
  run.status = 'passed'
  p.tasks[1].status = 'completed'
  assert.deepEqual(reasons(estimate(3, 1)), ['Could start', 'Needs a free slot'])
  p.usage.limits.concurrent = 3
  assert.deepEqual(reasons(estimate(3, 1)), ['Could start', 'Could start'])
  delete p.workers[3].cwd
  assert.deepEqual(reasons(estimate(3, 1)), ['Could start', 'Overlaps stage 1'])
})

test('project trials respect the workspace cap and count connecting runs exactly once', () => {
  const p = project('x', 'y', 'z', 'w')
  p.usage.limits.concurrent = 1
  p.usage.workers[0].active = true
  for (const w of p.workers.slice(0, 2)) w.run = { key: w.id, task: w.id }
  const steps = [stage('z'), stage('w')]
  const before = structuredClone(p)
  for (const limit of [1, 2, 3, 0]) {
    const current = snapshot(limit, 2, 2)
    const result = trial(p, steps, 3, 0, current)
    assert.equal(result.restored, 1)
    assert.equal(result.possible, limit === 0 ? 1 : Math.max(0, limit - 2))
    assert.equal(result.free, result.possible)
    assert.equal(result.rows[1].reason, limit === 0 ? 'Needs a free slot' : 'Needs a workspace slot')
    assert.equal(trial(p, steps, 0, 0, current).possible, limit === 0 ? 2 : result.possible)
    assert.equal(trial(p, steps, undefined, 0, current).possible, 0)
  }
  assert.deepEqual(p, before)
})

test('explicit workspace waits never become connecting holds or reserve nonexistent slots', () => {
  const p = project('first', 'next')
  p.usage.limits.concurrent = 0
  const steps = [stage('first'), stage('next')]
  for (const key of ['task', 'message']) {
    p.tasks = key === 'task' ? [{ id: 'old', worker: 'first', status: 'queued' }] : []
    p.messages = key === 'message' ? [{ id: 'old', to: 'first', state: 'sent' }] : []
    p.usage.waits = [{ kind: 'capacity', worker: 'first', [key]: 'old', workspace: true }]
    const full = trial(p, steps, 0, 0, snapshot(3, 3, 2))
    assert.deepEqual(reasons(full), ['Earlier work needs a workspace slot', 'Needs a workspace slot'])
    assert.equal(full.ahead, 0)
    assert.equal(full.possible, 0)
    assert.equal(trial(p, steps, 0).possible, undefined)
    p.usage.waits = []
    const available = trial(p, steps, 0, 0, snapshot(3, 2, 1))
    assert.equal(available.ahead, 1)
    assert.equal(available.rows[1].reason, 'Needs a workspace slot')
    assert.equal(available.possible, 0)
  }
})

test('missing, unlimited, inconsistent and demo workspace snapshots stay distinct', () => {
  const p = project('a', 'b')
  const steps = [stage('a'), stage('b')]
  assert.equal(trial(p, steps).possible, 2)
  assert.equal(trial(p, steps, 1, 0, snapshot(0, 20)).possible, 1)
  assert.equal(trial(p, steps, 0, 1, snapshot(0, 20)).possible, 1)
  assert.equal(trial({ ...p, demo: true }, steps, 0, 0, snapshot(1, 1)).possible, 2)
  for (const bad of [snapshot(-1, 1), snapshot(2, 0, 1), snapshot(2, 1.5)]) {
    const result = trial(p, steps, 0, 0, bad)
    assert.equal(result.possible, undefined)
    assert.equal(result.free, undefined)
    assert.equal(result.rows[0].state, 'unknown')
  }
  p.usage.workers[1].active = true
  assert.equal(trial(p, steps, 0, 0, snapshot(3, 0)).possible, undefined)
})
