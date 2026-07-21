import test from 'node:test'
import assert from 'node:assert/strict'
import { capacityPreview } from '../src/missions/capacityPreview.mjs'
import { scopePreview } from '../src/missions/scopePreview.mjs'
import { firstTurns, launchQueue } from '../src/missions/firstTurns.mjs'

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
