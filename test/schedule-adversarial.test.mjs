import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const instant = (day) => Date.parse('2030-04-' + day + 'T12:00:00Z')

// Only the calendar clock, transport and local checkout are simulated.
// Exercise the action router, SQLite commits, queue, receipts and restart.
function fixture(t, { paused = true, lostStart = false } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: instant('01') })
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Releases', '/fixture', 'main')
  project.paused = paused
  project.workers = ['Ada', 'Ben'].map((name) => ({
    id: name.toLowerCase(),
    name,
    role: 'Engineer',
    codex: name,
    chat: [],
  }))
  db.save(project)
  const starts = []
  let c
  const restart = async () => {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, args) => {
      if (method === 'thread/archive' || method === 'thread/name/set') return {}
      assert.equal(method, 'turn/start')
      starts.push(args.threadId)
      if (lostStart) return new Promise(() => {})
      return { turn: { id: id() } }
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {}
    client.emit('ready')
    await flush()
  }
  const view = () => JSON.parse(JSON.stringify(c.snapshot().projects[0]))
  const owners = () => view().workers.map((w) => ({ id: w.id, version: w.scheduleVersion }))
  const act = async (type, data) => {
    const result = await c.action({ project: project.id, key: id(), ...data, type })
    await flush()
    return result
  }
  const counts = () => {
    const [saved] = db.load()
    return {
      missions: saved.missions?.length ?? 0,
      tasks: saved.tasks.length,
      launches: db
        .history(saved)
        .filter((e) => e.kind === 'mission' && saved.missions?.some((m) => m.id === e.ref)).length,
      attempts: saved.tasks.flatMap((task) => task.attempts || []).length,
      charged: Object.values(saved.usage?.roots || {}).reduce((n, root) => n + root.total, 0),
      starts: starts.length,
    }
  }
  return { db, view, owners, act, starts, restart, counts, day: (day) => t.mock.timers.setTime(instant(day)) }
}

const totals = (missions, starts = 0) => ({
  missions,
  tasks: missions * 2,
  launches: missions,
  attempts: starts,
  charged: starts,
  starts,
})

// Independent loads of one template receive fresh stage and mission IDs.
function plan() {
  const root = id()
  return {
    missionId: 'scheduled_' + id(),
    goal: 'Verify weekly release readiness',
    turnLimit: 4,
    steps: [
      {
        id: id(),
        worker: 'ben',
        title: 'Check published interface',
        context: '',
        expected: 'No drift',
        files: 'api.md',
        deps: [root],
        codeDeps: [root],
        review: true,
      },
      {
        id: root,
        worker: 'ada',
        title: 'Review API',
        context: '',
        expected: 'Prove compatibility',
        files: 'api.ts',
        deps: [],
        codeDeps: [],
        review: false,
      },
    ],
  }
}

const create = (frequency = 'weekly') => ({
  rule: { frequency, start: '2030-04-02', time: '12:00', timeZone: 'UTC' },
  templateId: id(),
  fingerprint: 'ab'.repeat(32),
})

async function due(t, options) {
  const f = fixture(t, options)
  await f.restart()
  const settings = create(options?.frequency)
  const key = await f.act('createMissionSchedule', settings)
  const row = () => f.view().missionSchedules.find((x) => x.id === key)
  const ref = () => ({ id: key, expectedRevision: row().revision })
  const review = (workers = f.owners()) => f.act('reviewMissionSchedule', { ...ref(), workers })
  f.day('02')
  assert.ok(f.owners().every((w) => typeof w.version === 'string' && w.version.length))
  const window = await review([])
  assert.equal(window.first, '2030-04-02')
  assert.equal(window.through, window.first)
  const launch = (a) => f.act('launchScheduledMission', a)
  const approval = async (draft = plan()) => ({ ...draft, schedule: await review() })
  const skip = (schedule = window) => f.act('skipMissionSchedule', { schedule })
  return { ...f, settings, row, ref, window, review, approval, launch, skip }
}

// A and B come from independently edited drafts. Lowercase a retries
// the exact A plan with a fresh request key. S skips the same three dates.
for (const order of ['AaBS', 'ABSa', 'BaSA', 'SABa']) {
  test('only the winning plan and its exact retries can succeed (' + order + ')', async (t) => {
    const f = await due(t, { paused: false })
    f.day('16')
    const a = await f.approval()
    const b = await f.approval({ ...plan(), goal: 'Different approval' })
    const skip = await f.review([])
    const submit = (key) => (key === 'S' ? f.skip(skip) : f.launch(key === 'B' ? b : a))
    const actions = [...order]
    const results = await Promise.allSettled(actions.map(submit))
    for (const [i, result] of results.entries()) {
      const wins = actions[i].toUpperCase() === order[0]
      assert.equal(result.status, wins ? 'fulfilled' : 'rejected', result.reason?.message)
    }
    const accepted = order[0] === 'A' ? a : order[0] === 'B' ? b : undefined
    assert.deepEqual(f.counts(), accepted ? totals(1, 1) : totals(0))
    if (accepted) {
      const { missions, tasks } = f.view()
      assert.equal(missions[0].id, accepted.missionId)
      const [root, child] = tasks
      assert.equal(root.step, accepted.steps[1].id)
      assert.equal(child.step, accepted.steps[0].id)
      assert.deepEqual(child.deps, [root.id])
      assert.deepEqual(child.codeDeps, [root.id])
      assert.equal(child.review, true)
      assert.equal(child.status, 'waiting')
    }
    await f.restart()
    assert.equal(f.row().next.date, '2030-04-23')
    if (accepted) assert.equal(await f.launch(accepted), accepted.missionId)
    await assert.rejects(submit(order[0] === 'A' ? 'B' : 'A'))
    assert.deepEqual(f.counts(), accepted ? totals(1, 1) : totals(0))
  })
}

test('a SQLite history failure releases the entire occurrence and exact launch for retry', async (t) => {
  const f = await due(t, { paused: false })
  const a = { ...(await f.approval()), key: id() }
  const before = f.view(),
    disk = f.db.load(),
    history = f.db.history(before)
  // This runs after the projects row and earlier history inserts in the same transaction.
  f.db.db.exec(`CREATE TEMP TRIGGER fail_launch BEFORE INSERT ON history
    WHEN json_extract(NEW.event, '$.kind') = 'mission'
    BEGIN SELECT RAISE(ABORT, 'simulated storage error'); END;`)
  await assert.rejects(f.launch(a), /simulated storage error/)
  assert.deepEqual(f.view(), before)
  assert.deepEqual(f.db.load(), disk)
  assert.deepEqual(f.db.history(before), history)
  assert.deepEqual(f.starts, [])
  f.db.db.exec('DROP TRIGGER fail_launch')
  await f.launch(a)
  assert.deepEqual(f.counts(), totals(1, 1))
})

test('unconfirmed starts remain interrupted and charged once after replay with no action cache', async (t) => {
  const f = await due(t, { paused: false, lostStart: true })
  const a = { ...(await f.approval()), key: id() }
  await f.launch(a)
  assert.deepEqual(f.counts(), totals(1, 1))
  const [stored] = f.db.load()
  delete stored.calls['action:' + a.key]
  f.db.save(stored)
  await f.restart()
  assert.equal(f.view().tasks.find((task) => task.worker === 'ada').status, 'interrupted')
  await f.launch(a)
  await f.launch({ ...a, key: id() })
  await assert.rejects(f.launch({ ...a, goal: 'Changed plan under a reused request key' }))
  assert.deepEqual(f.counts(), totals(1, 1))
})

test('future and malformed management requests cannot install prompt data or approve work', async (t) => {
  const f = fixture(t)
  await f.restart()
  const settings = create()
  for (const invalid of [
    { templateId: 'template' },
    { fingerprint: 'hello' },
    { templateName: 'Private workflow' },
    { goal: 'Private prompt' },
    { steps: plan().steps },
    { paused: true },
    { id: id() },
    ...[
      { frequency: 'hourly' },
      { start: '2030-02-30' },
      { start: '2030-04-01' },
      { time: '25:00' },
      { timeZone: 'Mars/Olympus' },
      { prompt: 'Private prompt' },
    ].map((patch) => ({ rule: { ...settings.rule, ...patch } })),
  ])
    await assert.rejects(f.act('createMissionSchedule', { ...settings, ...invalid }))
  assert.equal(f.view().missionSchedules?.length ?? 0, 0)
  const key = await f.act('createMissionSchedule', settings)
  await assert.rejects(f.act('createMissionSchedule', settings))
  const row = f.view().missionSchedules[0]
  const review = { id: key, expectedRevision: row.revision, workers: f.owners() }
  await assert.rejects(f.act('reviewMissionSchedule', review))
  f.day('02')
  await f.restart()
  for (const patch of [
    { id: id() },
    { expectedRevision: row.revision + 1 },
    { workers: ['Ada'] },
    { workers: [{ ...review.workers[0], id: 'Ada' }] },
    { workers: [review.workers[0], review.workers[0]] },
    { goal: 'Private prompt' },
  ])
    await assert.rejects(f.act('reviewMissionSchedule', { ...review, ...patch }))
  const before = f.db.load()
  await f.act('reviewMissionSchedule', review)
  assert.deepEqual(f.db.load(), before)
  assert.doesNotMatch(JSON.stringify([before, f.db.history(f.view())]), /Private prompt|Private workflow/)
  assert.deepEqual(f.counts(), totals(0))
})

test('a review cannot be bypassed by a malformed graph, wrong owner set or ordinary mission route', async (t) => {
  const f = await due(t)
  const a = await f.approval()
  const before = f.view()
  const wrong = await f.review([f.owners()[0]])
  const [child, root] = a.steps
  for (const bad of [
    { schedule: undefined },
    { schedule: f.window },
    { schedule: wrong },
    { missionId: id() },
    { source: {} },
    { proposal: {} },
    { turnLimit: -1 },
    { steps: [child, { ...root, deps: [child.id] }] },
    { steps: [{ ...child, codeDeps: ['missing'] }, root] },
    { steps: [{ ...child, worker: 'Ben' }, root] },
    { steps: [child, { ...root, handoff: {} }] },
    ...[
      { approval: 'bad' },
      { templateId: id() },
      { fingerprint: 'ef'.repeat(32) },
      { revision: a.schedule.revision + 1 },
      { id: id() },
      { first: '2030-03-01' },
      { through: '2030-04-03' },
    ].map((patch) => ({ schedule: { ...a.schedule, ...patch } })),
  ])
    await assert.rejects(f.launch({ ...a, ...bad }), Error, JSON.stringify(bad))
  await assert.rejects(f.skip({ ...f.window, approval: 'ef'.repeat(32) }))
  await assert.rejects(f.act('launchMission', { ...a, missionId: id() }))
  await assert.rejects(f.act('launchMission', { ...a, schedule: undefined }))
  assert.deepEqual(f.view(), before)
  assert.equal(await f.launch(a), a.missionId)
  assert.deepEqual(f.counts(), totals(1))
})

test('owner or project defaults changed after preview invalidate only the old authorization', async (t) => {
  const f = await due(t)
  for (const [type, change] of [
    ['editWorker', { id: 'ben', name: 'Ben', role: 'Engineer', instructions: 'Review API docs only' }],
    ['limits', { workerLimit: 0, defaultReview: true }],
    ['pauseWorker', { worker: 'ada', paused: true, expectedRevision: 0 }],
  ]) {
    const workers = f.owners()
    const a = await f.approval()
    await f.act(type, change)
    await assert.rejects(f.review(workers))
    await assert.rejects(f.launch(a))
    assert.deepEqual(f.counts(), totals(0))
    assert.equal(f.row().revision, f.window.revision)
  }
  const latest = await f.approval()
  await f.launch(latest)
  await f.act('pause', { paused: false })
  assert.deepEqual(f.counts(), totals(1))
  await f.act('pauseWorker', { worker: 'ada', paused: false, expectedRevision: 1 })
  assert.deepEqual(f.counts(), totals(1, 1))
})

test('a larger catch-up window requires new consent, then advances once despite clock rollback', async (t) => {
  const f = await due(t, { paused: false })
  const a = await f.approval()
  f.day('16')
  await f.restart()
  await assert.rejects(f.launch(a))
  await assert.rejects(f.skip())
  assert.deepEqual(f.counts(), totals(0))
  const expanded = await f.review([])
  assert.equal(expanded.first, f.window.first)
  assert.equal(expanded.through, '2030-04-16')
  await f.skip(expanded)
  assert.equal(f.row().through, expanded.through)
  assert.equal(f.row().next.date, '2030-04-23')
  f.day('09')
  await f.restart()
  await assert.rejects(f.review())
  await assert.rejects(f.skip(expanded))
  assert.deepEqual(f.counts(), totals(0))
})

test('discarding a pending review requires the latest date even when the revision is unchanged', async (t) => {
  const f = await due(t, { paused: false })
  const a = await f.approval()
  f.day('09')
  for (const [type, extra] of [
    ['pauseMissionSchedule', {}],
    ['removeMissionSchedule', {}],
    ['editMissionSchedule', { rule: { ...f.settings.rule, start: '2030-04-29' } }],
  ]) {
    for (const expectedThrough of [undefined, null, a.schedule.through])
      await assert.rejects(f.act(type, { ...f.ref(), ...extra, expectedThrough }))
    assert.equal(f.row().revision, a.schedule.revision)
  }
  const expanded = await f.review()
  await f.act('pauseMissionSchedule', { ...f.ref(), expectedThrough: expanded.through })
  assert.equal(f.row().state, 'paused')
  assert.equal(f.row().next, null)
  await assert.rejects(f.review())
  await assert.rejects(f.skip(expanded))
  await f.restart()
  await f.act('resumeMissionSchedule', f.ref())
  assert.equal(f.row().next.date, '2030-04-16')
  f.day('16')
  assert.equal((await f.review()).first, '2030-04-16')
  await assert.rejects(f.launch(a))
  assert.deepEqual(f.counts(), totals(0))
})

test('an edited and removed reminder cannot reopen a completed run under a new ID', async (t) => {
  const f = await due(t, { frequency: 'once' })
  const old = await f.approval()
  const ref = f.ref()
  await f.act('editMissionSchedule', { ...ref, templateId: id(), fingerprint: 'cd'.repeat(32) })
  assert.equal(f.row().next.date, old.schedule.first)
  await assert.rejects(f.launch(old))
  await assert.rejects(f.act('removeMissionSchedule', { ...ref, expectedThrough: old.schedule.through }))
  const a = await f.approval()
  await f.launch(a)
  assert.equal(f.row().state, 'completed')
  assert.equal(f.row().revision, a.schedule.revision + 1)
  assert.equal(f.row().next, null)
  const { id: key, revision, first, through } = a.schedule
  assert.deepEqual(f.view().missions[0].schedule, { id: key, revision, first, through })
  await f.act('removeMissionSchedule', { ...f.ref(), expectedThrough: null })
  await f.restart()
  for (const task of f.view().tasks.reverse()) await f.act('cancel', { id: task.id })
  await f.act('archive', { id: 'ben' })
  assert.equal(await f.launch(a), a.missionId)
  for (const change of [
    { turnLimit: 8 },
    { goal: 'Changed' },
    { missionId: 'scheduled_' + id() },
    { schedule: old.schedule },
  ])
    await assert.rejects(f.launch({ ...a, ...change }))
  assert.deepEqual(f.counts(), totals(1))
  assert.ok(f.view().tasks.every((task) => task.status === 'cancelled'))
})
