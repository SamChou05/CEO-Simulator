import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { missionStalls } from '../src/missions/ProgressStalls.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/missions/missionPinStatus.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { missionPinStatus } = await import('data:text/javascript,' + encodeURIComponent(outputFiles[0].text))

const policy = (revision) => ({ id: 'policy', revision })
const format = { id: 'format', revision: 1 }
const step = (id, worker, deps = []) => ({ id, title: id, worker, deps })
const checks = Array.from({ length: 8 }, (_, i) => step('verify-' + i, i % 2 ? 'A' : 'B', ['merge']))
const plan = {
  missionId: 'release',
  goal: 'Ship',
  turnLimit: 12,
  decisionRefs: [policy(1), format],
  // Deliberately use launch order (shown in Progress), not dispatch order.
  steps: [
    step(
      'publish',
      'D',
      checks.map((s) => s.id),
    ),
    step('merge', 'C', ['build', 'copy']),
    step('build', 'A'),
    step('copy', 'B'),
    ...checks,
  ],
}

function fixture(t) {
  const cwd = temporaryRepository(t)
  const file = join(cwd, 'release.sqlite')
  let db = new Store(file)
  t.after(() => db.close())
  const seed = makeProject('Release', cwd, 'main')
  seed.paused = true
  seed.workers = ['A', 'B', 'C', 'D'].map((id) => ({ id, name: id, role: 'Developer', chat: [] }))
  seed.notes = plan.decisionRefs.map((ref) => ({ ...ref, decision: true, text: ref.id, at: 1 }))
  db.save(seed)
  const starts = []
  let c, p
  function connect() {
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method, args) {
        if (method === 'turn/start') {
          starts.push(p.workers.find((w) => w.codex === args.threadId).run.task)
          return { turn: { id: id() } }
        }
        if (method === 'thread/start' || method === 'thread/resume')
          return { thread: { id: args.threadId || id() } }
        assert.equal(method, 'thread/name/set')
        return {}
      },
    })
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    p = c.projects[0]
    client.emit('ready')
  }
  connect()
  async function act(type, fields) {
    const result = await c.action({ type, project: p.id, key: id(), ...fields })
    await flush()
    return result
  }
  const snapshot = () => c.snapshot().projects[0]
  const task = (step) => snapshot().tasks.find((t) => t.step === step)
  const pins = () => missionPinStatus(snapshot(), plan.missionId)
  const stalls = () => missionStalls(snapshot(), p.missions[0])
  function confirmation({ id, assignmentVersion }) {
    return { task: id, expectedAssignmentVersion: assignmentVersion, ...policy(2), previousRevision: 1 }
  }
  async function finish(owner) {
    const worker = p.workers.find((w) => w.id === owner)
    assert.ok(worker.run?.turn)
    worker.run.output = 'Verified.'
    await c.finish(p, worker, { id: worker.run.turn, status: 'completed' })
    await flush()
  }
  async function restart() {
    db.close()
    db = new Store(file)
    connect()
    await flush()
  }
  return { act, restart, task, pins, stalls, confirmation, finish, starts, snapshot }
}

test('a confirmed stage still waits for an interruption on its owner’s queue after restart', async (t) => {
  const { act, restart, task, pins, stalls, confirmation, starts, snapshot } = fixture(t)
  await act('launchMission', {
    ...plan,
    steps: [step('one', 'A'), step('two', 'A'), step('three', 'B', ['two'])],
  })
  await act('pause', { paused: false })
  await act('note', { id: 'policy', expectedRevision: 1, text: 'Changed' })
  await restart()
  const issue = snapshot().issues.find((i) => i.kind === 'interrupted' && !i.closed)
  assert.equal(issue.task, task('one').id)
  await act('confirmDecision', confirmation(task('two')))
  await act('confirmDecision', confirmation(task('three')))
  assert.equal(task('two').status, 'queued')
  assert.equal(task('three').status, 'waiting')
  assert.deepEqual(starts, [issue.task])
  assert.equal(pins().affected, 1)
  const held = stalls()
  assert.equal(held.items.length, 1)
  assert.deepEqual(held.items[0].stages, [1, 2, 3])
  assert.deepEqual(
    held.threads.get(task('two').id).map((i) => i.id),
    [issue.id],
  )
  assert.deepEqual(held.items[0].panel, { kind: 'issue', id: issue.id })
  await act('resolve', { id: issue.id, answer: 'Dismiss' })
  assert.deepEqual(starts, [issue.task, task('two').id])
  assert.equal(stalls().threads.size, 0)
  assert.equal(stalls().affected, 1)
  assert.equal(task('one').status, 'interrupted')
})

test('a shared decision holds a fan-in across reassignment, review, withdrawal and restart', async (t) => {
  const { act, restart, task, pins, stalls, confirmation, finish, starts, snapshot } = fixture(t)
  async function restartAndReplay(count) {
    await restart()
    assert.equal(await act('launchMission', plan), plan.missionId)
    const p = snapshot()
    assert.equal(p.missions.length, 1)
    assert.equal(p.tasks.length, 12)
    assert.equal(p.events.filter((e) => e.kind === 'mission').length, 1)
    assert.deepEqual(p.missions[0].decisionRefs, plan.decisionRefs)
    assert.equal(starts.length, count)
    assert.equal(new Set(starts).size, count)
    assert.equal(snapshot().usage.missions[0].total, count)
  }

  await Promise.all([act('launchMission', plan), act('launchMission', plan)])
  await act('note', { id: 'policy', expectedRevision: 1, text: 'Updated' })
  await act('pause', { paused: false })
  assert.equal(starts.length, 0)
  assert.equal(pins().affected, 12)
  assert.equal(stalls().breakdown, 'Decision ×12')
  const build = { ...confirmation(task('build')), key: id() }
  await act('confirmDecision', build)
  await act('confirmDecision', build)
  assert.deepEqual(starts, [task('build').id])
  assert.equal(pins().affected, 11)
  assert.equal(stalls().affected, 11)
  await finish('A')

  const old = task('copy')
  await act('reassign', {
    id: old.id,
    worker: 'D',
    expectedAssignmentVersion: old.assignmentVersion,
    expectedWorker: 'B',
    expectedTurnId: null,
    expectedStatus: old.status,
  })
  await assert.rejects(act('confirmDecision', confirmation(old)), /assignment changed/i)
  assert.deepEqual(task('copy').decisionRefs, plan.decisionRefs)
  await act('confirmDecision', confirmation(task('merge')))
  const held = stalls()
  assert.equal(pins().affected, 10)
  assert.equal(held.affected, 11)
  assert.equal(held.gates.get(task('merge').id).direct, false)
  assert.deepEqual(
    held.items.find((i) => i.owner === 'D' && i.panel.id === old.id).stages,
    [1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  )
  await restartAndReplay(1)

  await act('confirmDecision', confirmation(task('copy')))
  assert.deepEqual(starts, [task('build').id, old.id])
  await act('note', { id: 'policy', expectedRevision: 2, text: 'Final' })
  await finish('D')
  const review = () => snapshot().issues.find((i) => i.task === old.id && i.kind === 'review' && !i.closed)
  const prior = review()
  assert.deepEqual(prior.reviewChanges, [policy(3)])
  assert.deepEqual(pins().groups[0].rows[3].panel, { kind: 'issue', id: prior.id })
  await act('deleteNote', { id: 'policy', expectedRevision: 3 })
  await restartAndReplay(2)
  const accept = { id: prior.id, answer: 'Accept result' }
  await assert.rejects(act('resolve', { ...accept, reviewChanges: prior.reviewChanges }), /changed/)
  assert.equal(task('merge').status, 'waiting')
  assert.equal(pins().affected, 11)
  assert.equal(stalls().affected, 11)
  assert.deepEqual(review().reviewChanges, [policy(4)])
  await act('resolve', { ...accept, reviewChanges: review().reviewChanges })
  assert.equal(pins().affected, 10)
  assert.equal(pins().groups[0].rows[3].category, 'historical')
  assert.equal(starts.length, 2)

  // Remove only the withdrawn pin, upstream last. Updating dependents
  // must never bypass the remaining hold or release a stale assignment.
  for (const s of [plan.steps[0], ...checks, plan.steps[1]]) {
    const { id, worker, title, deps, decisionRefs, assignmentVersion } = task(s.id)
    assert.equal(starts.length, 2)
    await act('editTask', {
      id,
      worker,
      title,
      deps,
      decisionRefs: [format],
      expectedDecisionRefs: decisionRefs,
      expectedAssignmentVersion: assignmentVersion,
    })
  }
  assert.equal(pins().affected, 0)
  assert.equal(stalls().affected, 0)
  assert.equal(task('merge').status, 'working')
  for (let i = 0; i < 10; i++) {
    const active = snapshot().workers.find((w) => w.run?.turn)
    assert.ok(active, 'Expected another dispatch after completing ' + (i + 2) + ' stages')
    await finish(active.id)
  }
  await restartAndReplay(12)
  assert.equal(pins().open, 0)
  assert.equal(starts.at(-1), task('publish').id)
  for (const t of snapshot().tasks) {
    assert.equal(t.status, 'completed')
    assert.equal(t.attempts.length, 1)
    assert.deepEqual(
      t.attempts[0].decisionRefs,
      ['build', 'copy'].includes(t.step) ? [policy(2), format] : [format],
    )
  }
})
