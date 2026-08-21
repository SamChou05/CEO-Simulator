import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const rule = { frequency: 'daily', start: '2030-04-02', time: '09:00', timeZone: 'UTC' }
const source = () => ({ templateId: id(), fingerprint: 'a'.repeat(64) })
const plan = (schedule) => ({
  missionId: 'scheduled_' + id(),
  schedule,
  goal: 'Check release',
  turnLimit: 3,
  steps: [{ id: 'build', worker: 'w', title: 'Compile', deps: [], review: true }],
})

function fixture(t) {
  let now = Date.parse('2030-04-02T08:59:59Z')
  t.mock.method(Date, 'now', () => now)
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Synthetic', '/fixture', 'main')
  project.workers = [
    { id: 'w', name: 'Ada', role: 'Engineer', chat: [] },
    { id: 'b', name: 'w', role: 'Designer', chat: [] },
  ]
  db.save(project)
  const client = new EventEmitter()
  const c = new Coordinator(db, client)
  const p = c.projects[0]
  const act = (type, data, key = id()) => c.action({ project: p.id, type, key, ...data })
  const row = () => p.missionSchedules[0]
  const ref = () => ({ id: row().id, expectedRevision: row().revision })
  const owners = () => {
    const w = c.snapshot().projects[0].workers[0]
    return [{ id: w.id, version: w.scheduleVersion }]
  }
  return {
    c,
    p,
    db,
    client,
    act,
    row,
    ref,
    owners,
    create: (settings = {}) => act('createMissionSchedule', { ...source(), rule, ...settings }),
    review: (workers = owners()) => act('reviewMissionSchedule', { ...ref(), workers }),
    at: (instant) => (now = instant),
    day: (day) => (now = Date.parse('2030-04-' + day + 'T09:00:00Z')),
  }
}

test('management accepts only real project metadata and never pumps, logs or saves a review read', async (t) => {
  const f = fixture(t)
  const pump = t.mock.method(f.c, 'pump')
  const spec = { ...source(), rule }
  f.p.demo = true
  await assert.rejects(f.create(spec), /real project/)
  delete f.p.demo
  for (const invalid of [
    { name: 'private' },
    { steps: [] },
    { goal: 'private' },
    { autoLaunch: true },
    { turnLimit: 4 },
    { rule: { ...rule, name: 'private' } },
    { fingerprint: 'Z'.repeat(64) },
    { templateId: 'invalid' },
    { rule: { ...rule, time: '08:59' } },
  ])
    await assert.rejects(f.create(invalid))
  assert.equal(f.p.missionSchedules, undefined)
  const key = id()
  const saved = await f.act('createMissionSchedule', spec, key)
  assert.equal(await f.act('createMissionSchedule', spec, key), saved)
  await assert.rejects(f.act('createMissionSchedule', { ...spec, ...source() }, key), /key/)
  await assert.rejects(f.act('pause', { paused: true }, key), /key/)
  await assert.rejects(f.create(spec), /already/)
  assert.deepEqual(f.row(), {
    id: saved,
    revision: 1,
    ...spec,
    state: 'active',
    next: { date: rule.start, instant: Date.parse('2030-04-02T09:00Z'), repeated: false },
  })
  await assert.rejects(f.review(), /not due/)
  f.day('02')
  const before = f.db.load()
  await f.review()
  assert.deepEqual(f.db.load(), before)
  assert.equal(f.p.workers[0].scheduleVersion, undefined)
  assert.equal(f.db.history(f.p).length, 0)
  assert.equal(pump.mock.callCount(), 0)
  assert.doesNotMatch(JSON.stringify(before), /private|scheduleVersion/)
})

test('even a future confirmation is stale if a review becomes due in transit', async (t) => {
  const f = fixture(t)
  await f.create()
  const request = { ...f.ref(), expectedThrough: null }
  const later = { ...rule, start: '2030-04-15' }
  f.day('02')
  for (const action of ['pauseMissionSchedule', 'removeMissionSchedule', 'editMissionSchedule']) {
    const fields = action === 'editMissionSchedule' ? { rule: later } : {}
    for (const expectedThrough of [undefined, null, '2030-04-01'])
      await assert.rejects(f.act(action, { ...request, ...fields, expectedThrough }), /dates/)
  }
  const old = await f.review()
  const newSource = source()
  await f.act('editMissionSchedule', { ...f.ref(), ...newSource })
  const fresh = await f.review()
  assert.equal(fresh.first, old.first)
  assert.equal(fresh.templateId, newSource.templateId)
  await assert.rejects(f.act('skipMissionSchedule', { schedule: old }))
  await assert.rejects(f.act('launchScheduledMission', plan(old)))
  await f.act('editMissionSchedule', { ...f.ref(), expectedThrough: fresh.through, rule: later })
  assert.equal(f.row().next.date, later.start)
  assert.equal(f.row().revision, 3)
  assert.equal(f.row().through, undefined)
  await assert.rejects(f.act('removeMissionSchedule', request), /changed/)
})

test('pause and resume discard elapsed dates once, including across a clock rollback', async (t) => {
  const f = fixture(t)
  await f.create()
  f.day('03')
  await f.act('pauseMissionSchedule', { ...f.ref(), expectedThrough: '2030-04-03' })
  assert.equal(f.row().next, null)
  f.day('02')
  await f.act('resumeMissionSchedule', f.ref())
  assert.equal(f.row().next.date, '2030-04-04')
  await f.act('pauseMissionSchedule', { ...f.ref(), expectedThrough: null })
  f.day('12')
  await f.act('resumeMissionSchedule', f.ref())
  assert.equal(f.row().next.date, '2030-04-13')
  f.day('10')
  await assert.rejects(f.review())
  f.day('13')
  assert.equal((await f.review()).first, '2030-04-13')
})

test('an expired once reminder can be edited, a completed one removed, and retired IDs cannot authorize a replacement', async (t) => {
  const f = fixture(t)
  const spec = { ...source(), rule: { ...rule, frequency: 'once' } }
  const old = await f.create(spec)
  await f.act('pauseMissionSchedule', { ...f.ref(), expectedThrough: null })
  f.day('03')
  await assert.rejects(f.act('resumeMissionSchedule', f.ref()), /future/)
  const nextRule = { ...spec.rule, start: '2030-04-04' }
  await f.act('editMissionSchedule', { ...f.ref(), rule: nextRule, expectedThrough: null })
  f.day('04')
  const schedule = await f.review([])
  const key = id()
  await f.act('skipMissionSchedule', { schedule }, key)
  assert.equal(f.row().state, 'completed')
  assert.equal(await f.act('skipMissionSchedule', { schedule }, key), old)
  await f.act('removeMissionSchedule', { ...f.ref(), expectedThrough: null })
  const fresh = await f.create({ ...spec, rule: { ...nextRule, start: '2030-04-05' } })
  assert.notEqual(fresh, old)
  f.day('05')
  await assert.rejects(f.act('skipMissionSchedule', { schedule }))
  assert.equal(f.row().revision, 1)
  assert.equal(f.p.tasks.length, 0)
})

test('owner approval pins effective settings and exact IDs, ignoring unrelated turn activity', async (t) => {
  const f = fixture(t)
  await f.create()
  f.day('02')
  for (const change of [
    () => (f.client.accountDefault = 'new-model'),
    () => (f.p.workers[0].cwd = '/other'),
    () => (f.p.workers[0].instructions = 'New instructions'),
    // A pause and resume can leave the original boolean unchanged.
    () => (f.p.queueRevision = 2),
    () => (f.p.workers[0].queueRevision = 2),
    () => (f.p.usage = { limits: { turns: 5, concurrent: 1, peer: 1 }, roots: {}, waits: {}, workers: {} }),
  ]) {
    const owners = f.owners()
    const launch = plan(await f.review(owners))
    change()
    await assert.rejects(f.review(owners), /changed/)
    await assert.rejects(f.act('launchScheduledMission', launch), /changed/)
  }
  const schedule = await f.review()
  const w = f.p.workers[0]
  w.chat.push({ role: 'user', text: 'Hello' })
  assert.deepEqual(await f.review(), schedule)
  f.c.archiving.add(w)
  await assert.rejects(f.act('launchScheduledMission', plan(schedule)))
  f.c.archiving.delete(w)
  w.archived = true
  await assert.rejects(f.act('launchScheduledMission', plan(schedule)))
  // The other worker's name is exactly the archived ID. No fallback to it.
  assert.equal(f.p.tasks.length, 0)
  await f.act('skipMissionSchedule', { schedule })
  assert.equal(f.row().through, rule.start)
})

test('a scheduled lead stage rechecks the eligible recipients at review and launch', async (t) => {
  const f = fixture(t)
  f.p.workers[0].lead = true
  const peer = f.p.workers[1]
  peer.receiveDelegation = false
  await f.create()
  f.day('02')
  const owners = f.owners()
  const old = plan(await f.review(owners))
  peer.receiveDelegation = true
  await assert.rejects(f.review(owners), /changed/)
  await assert.rejects(f.act('launchScheduledMission', old), /changed/)
  assert.equal(f.row().revision, 1)
  assert.equal(f.p.tasks.length, 0)
  const fresh = { ...old, schedule: await f.review() }
  assert.equal(await f.act('launchScheduledMission', fresh), old.missionId)
})

test('a damaged scope, ownerless review or hidden source never consumes the occurrence', async (t) => {
  const f = fixture(t)
  await f.create()
  f.day('02')
  const schedule = await f.review()
  const launch = plan(schedule)
  const forged = { ...schedule, approval: schedule.approval.slice(0, -2) + 'ab' }
  if (forged.approval === schedule.approval) forged.approval = forged.approval.slice(0, -2) + 'cd'
  await assert.rejects(f.act('skipMissionSchedule', { schedule: forged }))
  for (const fields of [
    { schedule: forged },
    { schedule: await f.review([]) },
    { proposal: {} },
    { source: {} },
    { steps: [{ ...launch.steps[0], requireCheck: true }] },
    { steps: [{ ...launch.steps[0], deps: ['build'] }] },
    { steps: [{ ...launch.steps[0], worker: 'b' }] },
  ])
    await assert.rejects(f.act('launchScheduledMission', { ...launch, ...fields }))
  assert.equal(f.row().revision, 1)
  assert.equal(f.p.tasks.length, 0)
  assert.equal(await f.act('launchScheduledMission', launch), launch.missionId)
  assert.equal(f.p.missions[0].turnLimit, 3)
  assert.equal(f.p.tasks[0].review, true)
})

test('a vanished one-time wall minute blocks launches but allows confirmed repair', async (t) => {
  const f = fixture(t)
  const once = { frequency: 'once', start: '2031-03-09', time: '02:30', timeZone: 'America/Phoenix' }
  await f.create({ rule: once })
  f.at(f.row().next.instant)
  const schedule = await f.review()
  // Simulate a time-zone database change that now puts this minute in a gap.
  f.row().rule.timeZone = 'America/Los_Angeles'
  await assert.rejects(f.act('launchScheduledMission', plan(schedule)), /does not exist/)
  await assert.rejects(f.act('removeMissionSchedule', { ...f.ref(), expectedThrough: null }))
  await f.act('editMissionSchedule', {
    ...f.ref(),
    expectedThrough: once.start,
    rule: { ...once, start: '2031-03-10' },
  })
  assert.equal(f.row().next.date, '2031-03-10')
  assert.equal(f.p.tasks.length, 0)
})
