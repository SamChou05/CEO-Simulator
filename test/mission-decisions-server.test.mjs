import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { launchMission } from '../server/missions/index.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

const policy = { id: 'policy', revision: 2 }
const legacy = { id: 'legacy', revision: 1 }
const plan = {
  missionId: 'release',
  goal: 'Ship',
  steps: [
    { id: 'verify', worker: 'B', title: 'Verify', deps: ['build'] },
    { id: 'build', worker: 'A', title: 'Build', deps: [] },
  ],
  decisionRefs: [legacy, policy],
}

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Decisions', '/fixture', 'main')
  seed.paused = true
  seed.workers = ['A', 'B'].map((id) => ({ id, name: id, role: 'Developer', chat: [] }))
  seed.notes = [
    { ...policy, decision: true, text: 'Use the blue theme', at: 2 },
    { id: 'legacy', decision: true, text: 'Keep shortcuts', at: 1 },
  ]
  db.save(seed)
  const starts = []
  function connect() {
    const client = Object.assign(new EventEmitter(), {
      signedIn: true,
      online: true,
      async rpc(method, args) {
        if (method === 'turn/start') {
          starts.push(args)
          return { turn: { id: id() } }
        }
        return {}
      },
    })
    const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async (_, worker) => {
      worker.codex = worker.id
    }
    const p = c.projects[0]
    async function act(type, fields) {
      const result = await c.action({ type, project: p.id, key: id(), ...fields })
      await flush()
      return result
    }
    return { db, c, p, act, starts, restart: connect }
  }
  return connect()
}

test('only explicit current decisions can enter the batch, before staging or persistence', (t) => {
  const { c, p, db } = fixture(t)
  p.notes.push(
    { ...policy, id: 'gone', withdrawn: true, decision: true, text: 'Old' },
    { ...policy, id: 'finding', text: 'Finding' },
    { ...policy, id: 'empty', decision: true, text: ' ' },
    ...Array(2).fill({ ...policy, id: 'ambiguous', decision: true, text: 'Which?' }),
  )
  const before = structuredClone(p)
  const stage = t.mock.method(c, 'createTask')
  const write = t.mock.method(db, 'save')
  const pump = t.mock.method(c, 'pump')
  for (const decisionRefs of [
    null,
    {},
    'policy',
    [null],
    [policy, policy],
    [legacy, { id: 'policy' }],
    [{ ...policy, text: 'unreviewed' }],
    ...['missing', 'finding', 'gone', 'empty', 'ambiguous'].map((id) => [legacy, { ...policy, id }]),
    ...['2', 0, 1, 3, 1.5, 2 ** 53].map((revision) => [legacy, { ...policy, revision }]),
  ]) {
    assert.throws(() => launchMission(p, { ...plan, decisionRefs }, c), /decision/i)
  }
  for (const decisionRefs of [[], [policy]]) {
    const steps = plan.steps.map((step) => ({ ...step, decisionRefs }))
    assert.throws(() => launchMission(p, { ...plan, steps }, c), /entire mission/)
  }
  assert.equal(stage.mock.callCount(), 0)
  assert.equal(write.mock.callCount(), 0)
  assert.equal(pump.mock.callCount(), 0)
  assert.deepEqual(p, before)
})

test('scheduled reviews, proposals, GitHub, demo and other projects cannot silently accept pins', async (t) => {
  const { c, p, act } = fixture(t)
  const github = { repo: 'example/fixture', kind: 'issue', number: 7 }
  for (const extra of [
    { source: { github, stepId: 'build' } },
    { proposal: { task: 'planner', id: 'idea' } },
    { project: 'other' },
  ]) {
    assert.throws(() => launchMission(p, { ...plan, ...extra }, c), /manual mission/)
  }
  assert.throws(() => launchMission({ ...p, demo: true }, plan, c), /manual mission/)
  for (const type of ['reviewMissionSchedule', 'launchScheduledMission']) {
    await assert.rejects(act(type, { decisionRefs: plan.decisionRefs }), /unexpected scheduled/i)
  }
  assert.equal(p.missions?.length ?? 0, 0)
  assert.equal(p.tasks.length, 0)
})

test('empty decision lists preserve existing unpinned receipts and cannot be added later', (t) => {
  const { c, p } = fixture(t)
  const { decisionRefs, ...plain } = plan
  launchMission(p, plain, c)
  assert.equal(launchMission(p, { ...plain, decisionRefs: [] }, c), plan.missionId)
  assert.equal(Object.hasOwn(p.missions[0], 'decisionRefs'), false)
  assert.throws(() => launchMission(p, plan, c), /different plan/)
})

test('one immutable receipt survives a restart and drift while stages re-confirm independently', async (t) => {
  const first = fixture(t)
  const request = structuredClone({ ...plan, key: id(), turnLimit: 5 })
  const launch = () => first.act('launchMission', request)
  assert.deepEqual(await Promise.all([launch(), launch()]), [plan.missionId, plan.missionId])
  const { missions, tasks } = first.p
  assert.equal(missions.length, 1)
  assert.equal(tasks.length, 2)
  assert.deepEqual(missions[0].decisionRefs, plan.decisionRefs)
  assert.notEqual(missions[0].decisionRefs[0], request.decisionRefs[0])
  for (const task of tasks) {
    assert.deepEqual(task.decisionRefs, plan.decisionRefs)
    assert.notEqual(task.decisionRefs[0], missions[0].decisionRefs[0])
  }
  assert.notEqual(tasks[0].decisionRefs[0], tasks[1].decisionRefs[0])
  await first.act('note', { id: policy.id, expectedRevision: 2, text: 'Use the red theme' })
  const { c, p, act, starts } = first.restart()
  const updated = [legacy, { ...policy, revision: 3 }]
  const payload = { ...plan, turnLimit: 5 }
  // New transport key and reversed JSON property order, same reviewed versions.
  assert.equal(
    await act('launchMission', { ...payload, decisionRefs: [legacy, { revision: 2, id: 'policy' }] }),
    plan.missionId,
  )
  for (const decisionRefs of [updated, [legacy], [], undefined]) {
    await assert.rejects(act('launchMission', { ...payload, decisionRefs }), /different plan/)
  }
  await assert.rejects(act('launchMission', { ...payload, missionId: 'another' }), /decision changed/)
  assert.equal(p.missions.length, 1)
  assert.equal(p.tasks.length, 2)
  assert.equal(p.events.filter((e) => e.kind === 'mission').length, 1)

  await act('pause', { paused: false })
  const snapshot = () => c.snapshot().projects[0]
  const alerts = () => snapshot().issues.filter((i) => i.kind === 'decision change' && !i.closed)
  const confirm = (task) =>
    act('confirmDecision', {
      id: policy.id,
      previousRevision: 2,
      revision: 3,
      task: task.id,
      expectedAssignmentVersion: snapshot().tasks.find((t) => t.id === task.id).assignmentVersion,
    })
  const [build, verify] = p.tasks
  assert.deepEqual(verify.deps, [build.id])
  assert.equal(alerts().length, 2)
  assert.equal(starts.length, 0)
  await confirm(build)
  assert.equal(starts.length, 1)
  assert.deepEqual(build.attempts[0].decisionRefs, updated)
  assert.deepEqual(verify.decisionRefs, plan.decisionRefs)
  const worker = p.workers[0]
  worker.run.output = 'Built'
  await c.finish(p, worker, { id: worker.run.turn, status: 'completed' })
  await flush()
  assert.equal(verify.status, 'waiting')
  assert.deepEqual(
    alerts().map((i) => i.task),
    [verify.id],
  )
  assert.equal(starts.length, 1)
  await confirm(verify)
  assert.equal(starts.length, 2)
  assert.deepEqual(verify.attempts[0].decisionRefs, updated)
  assert.deepEqual(alerts(), [])
  assert.deepEqual(p.missions[0].decisionRefs, plan.decisionRefs)
  assert.equal(snapshot().usage.missions.find((m) => m.id === plan.missionId).total, 2)
})

test('withdrawal while the first stage connects stops the turn without losing its launch receipt', async (t) => {
  const { c, p, act, starts } = fixture(t)
  const barrier = Promise.withResolvers()
  const limited = { ...plan, turnLimit: 5 }
  c.bind = async (_, worker) => {
    worker.codex = worker.id
    await barrier.promise
  }
  await act('pause', { paused: false })
  await act('launchMission', limited)
  assert.equal(p.workers[0].run.task, p.tasks[0].id)
  await act('deleteNote', { id: policy.id, expectedRevision: 2 })
  barrier.resolve()
  await flush()
  assert.equal(await act('launchMission', limited), plan.missionId)
  await assert.rejects(act('launchMission', { ...plan, missionId: 'next' }), /withdrawn/)
  assert.equal(p.missions.length, 1)
  assert.equal(p.workers[0].run, null)
  assert.deepEqual(
    p.tasks.map((task) => task.status),
    ['waiting', 'waiting'],
  )
  assert.equal(starts.length, 0)
  assert.equal(c.snapshot().projects[0].usage.missions[0].total, 0)
})
