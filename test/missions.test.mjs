import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { launchMission } from '../server/missions/index.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Missions', null, 'main')
  project.demo = true
  project.defaultReview = true
  project.workers = ['API', 'Web', 'QA', 'Former'].map((name, i) => ({
    id: 'w' + i,
    name,
    role: name,
    skin: i,
    chat: [],
    archived: i === 3,
  }))
  db.save(project)
  const c = new Coordinator(db, new EventEmitter())
  const p = c.projects[0]
  const action = (type, data) => c.action({ type, key: id(), project: p.id, ...data })
  return { db, c, p, action }
}

function plan() {
  return {
    type: 'launchMission',
    key: id(),
    missionId: id(),
    goal: 'Add the profile page',
    steps: [
      { id: 'check', worker: 'w2', title: 'Verify both changes', deps: ['api', 'web'] },
      {
        id: 'api',
        worker: 'w0',
        title: 'Provide endpoint',
        context: 'Use existing routes',
        files: 'server/routes',
        expected: 'Return profile JSON',
        deps: [],
      },
      { id: 'web', worker: 'w1', title: 'Build page', review: false, deps: [] },
    ],
  }
}

test('a single saved batch maps forward references before the scheduler starts either root', async (t) => {
  const { db, c, p, action } = fixture(t)
  const a = plan()
  const writes = t.mock.method(db, 'save')
  const pump = t.mock.method(c, 'pump', () => {
    assert.equal(writes.mock.callCount(), 1)
    const [stored] = db.load()
    assert.equal(stored.missions[0].id, a.missionId)
    assert.equal(stored.tasks.length, 3)
    assert.equal(stored.tasks.find((task) => task.worker === 'w2').status, 'waiting')
    const history = db.history(p)
    assert.ok(history.some((event) => event.kind === 'mission' && event.ref === a.missionId))
    for (const task of stored.tasks)
      assert.ok(history.some((event) => event.kind === 'task' && event.ref === task.id))
    Coordinator.prototype.pump.call(c, p)
  })
  assert.equal(await launchMission(p, a, c), a.missionId)
  assert.equal(pump.mock.callCount(), 1)
  pump.mock.restore()

  const [mission] = p.missions
  assert.equal(mission.goal, a.goal)
  assert.deepEqual(
    mission.steps.map((s) => s.id),
    ['check', 'api', 'web'],
  )
  const [check, api, web] = mission.steps.map((step) => p.tasks.find((task) => task.id === step.task))
  assert.deepEqual(check.deps, [api.id, web.id])
  assert.deepEqual([check.status, api.status, web.status], ['waiting', 'working', 'working'])
  assert.deepEqual([check.worker, api.worker, web.worker], ['w2', 'w0', 'w1'])
  assert.equal(api.title, a.steps[1].title)
  assert.ok(api.context.includes(a.goal))
  assert.ok(api.context.includes(a.steps[1].context))
  assert.equal(api.files, a.steps[1].files)
  assert.equal(api.expected, a.steps[1].expected)
  assert.equal(web.expected, 'Complete the goal, verify the result and summarize changes.')
  assert.equal(api.review, true)
  assert.equal(web.review, false)
  await action('complete', { id: web.id })
  assert.equal(check.status, 'waiting')
  await action('complete', { id: api.id })
  assert.equal(api.status, 'blocked')
  assert.equal(check.status, 'waiting')
  await action('resolve', { id: p.issues.find((issue) => issue.task === api.id).id, answer: 'Accept result' })
  assert.equal(check.status, 'working')
})

test('invalid plans leave both the workspace and the scheduler untouched', async (t) => {
  const { db, c, p } = fixture(t)
  c.archiving.add(p.workers.find((w) => w.id === 'w2'))
  const writes = t.mock.method(db, 'save')
  const pump = t.mock.method(c, 'pump')
  const before = structuredClone(p)
  const a = plan()
  const [check, api, web] = a.steps
  const invalid = {
    'empty goal': { goal: '   ' },
    'oversized goal': { goal: 'a'.repeat(4001) },
    'invalid operation ID': { missionId: 'bad:id' },
    'missing operation ID': { missionId: undefined },
    'empty workflow': { steps: [] },
    'too many steps': { steps: Array.from({ length: 51 }, (_, i) => ({ ...api, id: String(i) })) },
    'malformed step': { steps: [api, null] },
    'duplicate step': { steps: [api, { ...web, id: api.id }] },
    'invalid step ID': { steps: [api, { ...web, id: 'a:b' }] },
    'missing prerequisite': { steps: [api, { ...web, deps: ['absent'] }] },
    'duplicate prerequisite': { steps: [api, { ...web, deps: ['api', 'api'] }] },
    'invalid prerequisites': { steps: [api, { ...web, deps: 'api' }] },
    'self dependency': { steps: [api, { ...web, deps: ['web'] }] },
    'cycle away from a valid root': {
      steps: [
        { ...api, id: 'start' },
        { ...check, worker: 'w0', deps: ['api'] },
        { ...api, deps: ['web'] },
        { ...web, deps: ['check'] },
      ],
    },
    'missing worker': { steps: [api, { ...web, worker: 'unknown' }] },
    'name in place of worker ID': { steps: [api, { ...web, worker: 'Web' }] },
    'archived worker': { steps: [api, { ...web, worker: 'w3' }] },
    'archiving worker': { steps: [api, check, web] },
    'empty task goal': { steps: [api, { ...web, title: '  ' }] },
    'invalid review': { steps: [api, { ...web, review: 'false' }] },
    'invalid context': { steps: [api, { ...web, context: {} }] },
    'invalid scope': { steps: [api, { ...web, files: [] }] },
    'invalid criteria': { steps: [api, { ...web, expected: false }] },
    'demo code dependency': { steps: [api, { ...web, deps: ['api'], codeDeps: ['api'] }] },
  }
  for (const [reason, change] of Object.entries(invalid)) {
    await assert.rejects(async () => launchMission(p, { ...a, ...change }, c), Error, reason)
    assert.deepEqual(p, before, reason)
    assert.equal(writes.mock.callCount(), 0, reason)
    assert.equal(pump.mock.callCount(), 0, reason)
  }
})

test('code prerequisites must be a unique subset and resolve to task IDs', async (t) => {
  const { c, p } = fixture(t)
  p.demo = false
  p.paused = true
  const a = plan()
  const [check, api, web] = a.steps
  for (const codeDeps of ['api', ['missing'], ['api', 'api'], ['web']]) {
    const steps = [api, web, { ...check, deps: ['api'], codeDeps }]
    await assert.rejects(async () => launchMission(p, { ...a, steps }, c))
    assert.equal(p.tasks.length, 0)
  }
  check.codeDeps = ['web']
  await launchMission(p, a, c)
  const [verify, , frontend] = p.missions[0].steps
  assert.deepEqual(p.tasks.find((task) => task.id === verify.task).codeDeps, [frontend.task])
})

test('a retry survives a restart and a new transport key, while a fresh run gets distinct tasks', async (t) => {
  const { db, c, p } = fixture(t)
  p.paused = true
  const a = plan()
  await launchMission(p, a, c)
  const restored = new Coordinator(db, new EventEmitter())
  const [project] = restored.projects
  project.defaultReview = false
  const before = structuredClone(project)
  const pump = t.mock.method(restored, 'pump')
  const saves = t.mock.method(db, 'save')
  const retry = { ...a, key: id() }
  assert.equal(await launchMission(project, retry, restored), a.missionId)
  await assert.rejects(async () => launchMission(project, { ...retry, goal: 'Different goal' }, restored))
  const changed = structuredClone(retry)
  changed.steps[0].deps.pop()
  await assert.rejects(async () => launchMission(project, changed, restored))
  assert.deepEqual(project, before)
  assert.equal(saves.mock.callCount(), 0)
  assert.equal(pump.mock.callCount(), 0)

  const next = { ...a, missionId: id(), key: id() }
  await launchMission(project, next, restored)
  assert.deepEqual(
    project.missions.map((mission) => mission.id),
    [next.missionId, a.missionId],
  )
  assert.equal(new Set(project.tasks.map((task) => task.id)).size, 6)
  for (const mission of project.missions) {
    const [check, api, web] = mission.steps
    assert.deepEqual(project.tasks.find((task) => task.id === check.task).deps, [api.task, web.task])
  }
})

test('a failed store transaction leaves no partial mission and permits a clean retry', async (t) => {
  const { db, c, p } = fixture(t)
  const a = plan()
  p.paused = true
  await launchMission(p, plan(), c)
  // Scheduling runs before the SQLite commit and may change existing tasks.
  Object.assign(p.tasks[0], { status: 'interrupted', waitReason: 'Waiting on a prior check' })
  p.tasks[1].status = 'waiting'
  const before = structuredClone(p)
  const pump = t.mock.method(c, 'pump')
  const save = t.mock.method(db, 'save', () => {
    throw new Error('Simulated storage failure')
  })
  await assert.rejects(async () => launchMission(p, a, c), /Simulated storage failure/)
  assert.deepEqual(p, before)
  assert.equal(pump.mock.callCount(), 0)
  save.mock.restore()
  assert.equal(await launchMission(p, a, c), a.missionId)
  assert.equal(p.tasks.length, 6)
  assert.equal(p.missions.length, 2)
})

test('an owner ID wins even when another worker has the same display name', async (t) => {
  const { c, p } = fixture(t)
  const a = plan()
  const target = p.workers[1]
  p.workers[0].name = target.id
  await launchMission(p, { ...a, steps: [a.steps[2]] }, c)
  assert.equal(p.tasks[0].worker, target.id)
  assert.equal(target.chat.length, 1)
  assert.equal(p.workers[0].chat.length, 0)
})

test('a duplicate task ID cannot overwrite an assignment outside the mission', async (t) => {
  const { db, c, p, action } = fixture(t)
  const a = plan()
  p.paused = true
  await action('task', { key: 'mission:' + a.missionId + ':check', worker: 'w1', title: 'Existing task' })
  const before = structuredClone(p)
  const writes = t.mock.method(db, 'save')
  const pump = t.mock.method(c, 'pump')
  await assert.rejects(async () => launchMission(p, a, c))
  assert.deepEqual(p, before)
  assert.equal(writes.mock.callCount(), 0)
  assert.equal(pump.mock.callCount(), 0)
})

test('Coordinator dispatch deduplicates concurrent launches across request keys', async (t) => {
  const { c, db, p, action } = fixture(t)
  const a = plan()
  const pump = t.mock.method(c, 'pump')
  const results = await Promise.all(
    [a, a, { ...a, key: id() }].map((request) => action('launchMission', request)),
  )
  assert.deepEqual(results, [a.missionId, a.missionId, a.missionId])
  assert.equal(pump.mock.callCount(), 1)
  const [snapshot] = c.snapshot().projects
  assert.equal(snapshot.missions.length, 1)
  assert.equal(snapshot.tasks.length, 3)
  assert.equal(p.workers.flatMap((w) => w.chat).length, 2)
  assert.equal(db.history(p).filter((event) => event.kind === 'mission').length, 1)
})
