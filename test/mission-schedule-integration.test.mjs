import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const worker = id()
const launch = (schedule, goal = 'Verify release') => ({
  type: 'launchScheduledMission',
  schedule,
  missionId: 'scheduled_' + id(),
  goal,
  steps: [{ id: id(), title: goal, worker, deps: [] }],
})
const skip = (schedule) => ({ type: 'skipMissionSchedule', schedule })

// Keep the RPC count across actual SQLite and coordinator restarts. Every
// action gets a new key so the request cache cannot hide a duplicate decision.
async function fixture(t, frequency = 'daily', studio) {
  let now = Date.parse('2030-06-01T08:59:00Z')
  t.mock.method(Date, 'now', () => now)
  const dir = mkdtempSync(join(tmpdir(), 'relay-schedule-'))
  const file = join(dir, 'workspace.sqlite')
  const p = makeProject('Releases', dir, 'main')
  p.workers.push({ id: worker, name: 'Ada', role: 'Engineer', chat: [], imported: true, codex: worker })
  if (studio) p.workers.push({ id: 'qa', name: 'Bo', role: 'Tester', chat: [], accountId: 'studio' })
  let store = new Store(file)
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  store.save(p)
  let c
  let starts = 0
  function connect() {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method) => {
      assert.equal(method, 'turn/start')
      starts++
      return { turn: { id: id() } }
    }
    const transport = studio
      ? new CodexPool([
          { id: 'default', name: 'Default', client },
          { id: 'studio', name: 'Studio', client: studio },
        ])
      : client
    c = new Coordinator(store, transport, undefined, {
      observeCheckout: () => ({ branch: 'main', dirty: false, revision: 'base' }),
    })
    c.bind = async () => {}
    client.emit('ready')
  }
  connect()
  const act = (action) => c.action({ ...action, project: p.id, key: id() })
  const scheduleId = await act({
    type: 'createMissionSchedule',
    templateId: id(),
    fingerprint: 'f'.repeat(64),
    rule: { frequency, start: '2030-06-01', time: '09:00', timeZone: 'UTC' },
  })
  const snapshot = () => c.snapshot().projects[0]
  const row = () => snapshot().missionSchedules[0]
  const owners = () => snapshot().workers.map((w) => ({ id: w.id, version: w.scheduleVersion }))
  assert.equal(row().id, scheduleId)
  now = row().next.instant
  return {
    act,
    row,
    owners,
    review: (workers = owners()) =>
      act({ type: 'reviewMissionSchedule', id: scheduleId, expectedRevision: row().revision, workers }),
    advance(days) {
      now += days * 86_400_000
    },
    get db() {
      return store.db
    },
    saved: () => store.load()[0],
    async restart() {
      store.close()
      store = new Store(file)
      connect()
      await flush()
    },
    async checkWork(n, tasks = n) {
      await flush()
      const [saved] = store.load()
      assert.equal(saved.missions?.length ?? 0, n)
      assert.equal(saved.tasks.length, tasks)
      assert.equal(saved.tasks[0]?.attempts?.length ?? 0, n)
      const events = store
        .history(saved)
        .filter((e) => e.kind === 'mission' && e.ref === saved.missions?.[0]?.id)
      assert.equal(events.length, n)
      assert.equal(starts, n)
      const roots = Object.values(saved.usage?.roots ?? {})
      assert.equal(
        roots.reduce((sum, root) => sum + root.total, 0),
        n,
      )
    },
  }
}

for (const order of ['ABS', 'ASB', 'BAS', 'BSA', 'SAB', 'SBA']) {
  test('competing reviewed launches A, B and skip S settle once in order ' + order, async (t) => {
    const f = await fixture(t)
    f.advance(2)
    await f.restart()
    const before = f.saved()
    const a = await f.review()
    const options = {
      A: launch(a, 'Verify release'),
      B: launch(await f.review(), 'Review pricing'),
      S: skip(await f.review([])),
    }
    assert.deepEqual(f.saved(), before)
    await f.checkWork(0)
    const [winner, ...losers] = Array.from(order, (key) => options[key])
    const outcomes = await Promise.allSettled([winner, ...losers].map(f.act))
    assert.deepEqual(
      outcomes.map((result) => result.status),
      ['fulfilled', 'rejected', 'rejected'],
    )
    assert.equal(outcomes[0].value, winner.missionId ?? a.id)
    const count = winner.missionId ? 1 : 0
    await f.checkWork(count)
    await f.restart()
    assert.equal(f.row().revision, a.revision + 1)
    assert.equal(f.row().through, '2030-06-03')
    assert.equal(f.row().next.date, '2030-06-04')
    for (const stale of losers) await assert.rejects(f.act(stale))
    if (count) {
      const [mission] = f.saved().missions
      assert.equal(mission.goal, winner.goal)
      assert.deepEqual(mission.schedule, {
        id: a.id,
        revision: a.revision,
        first: '2030-06-01',
        through: '2030-06-03',
      })
      assert.equal(f.saved().tasks[0].status, 'interrupted')
      // The launch receipt survives removal of the schedule that authorized it.
      await f.act({
        type: 'removeMissionSchedule',
        id: a.id,
        expectedRevision: f.row().revision,
        expectedThrough: null,
      })
      await f.restart()
      assert.equal(await f.act(winner), winner.missionId)
      await assert.rejects(f.act({ ...winner, goal: 'Changed intent' }))
    }
    await f.checkWork(count)
  })
}

test('a failed history write rolls back the one-time review with its mission before dispatch', async (t) => {
  const f = await fixture(t, 'once')
  const plan = launch(await f.review())
  const before = f.saved()
  f.db.exec("CREATE TRIGGER fail BEFORE INSERT ON history BEGIN SELECT RAISE(ABORT,'write failed'); END")
  await assert.rejects(f.act(plan), /write failed/)
  await f.checkWork(0)
  assert.deepEqual(f.saved(), before)
  assert.deepEqual(f.row(), before.missionSchedules[0])
  f.db.exec('DROP TRIGGER fail')
  assert.equal(await f.act(plan), plan.missionId)
  await f.checkWork(1)
  await f.restart()
  assert.equal(f.row().state, 'completed')
  assert.equal(f.row().next, null)
  assert.equal(await f.act(plan), plan.missionId)
  await f.checkWork(1)
})

test('a failed skip stays pending, and retry never consumes the next weekly review', async (t) => {
  const f = await fixture(t, 'weekly')
  const decision = skip(await f.review([]))
  const before = f.saved()
  f.db.exec("CREATE TRIGGER fail BEFORE INSERT ON projects BEGIN SELECT RAISE(ABORT,'write failed'); END")
  await assert.rejects(f.act(decision), /write failed/)
  assert.deepEqual(f.saved(), before)
  assert.deepEqual(f.row(), before.missionSchedules[0])
  f.db.exec('DROP TRIGGER fail')
  assert.equal(await f.act(decision), decision.schedule.id)
  f.advance(7)
  await f.restart()
  await assert.rejects(f.act(decision))
  assert.equal((await f.review()).first, '2030-06-08')
  await f.checkWork(0)
})

test('a newly due day or changed owner goal requires fresh review, including after restart', async (t) => {
  const f = await fixture(t)
  const plan = launch(await f.review())
  f.advance(1)
  await assert.rejects(f.act(plan))
  await assert.rejects(f.act(skip(plan.schedule)))
  const current = await f.review()
  assert.equal(current.through, '2030-06-02')
  const staleOwners = f.owners()
  await f.act({ type: 'workerGoal', worker, text: 'Review migration risks', expectedRevision: 0 })
  await f.restart()
  await assert.rejects(f.review(staleOwners))
  await assert.rejects(f.act({ ...plan, schedule: current }))
  await f.checkWork(0)
  assert.equal(await f.act({ ...plan, schedule: await f.review() }), plan.missionId)
  await f.checkWork(1)
})

test('ordinary launch never accepts a schedule review or a stripped scheduled draft ID', async (t) => {
  const f = await fixture(t)
  const { schedule, ...plan } = launch(await f.review())
  await assert.rejects(f.act({ ...plan, type: 'launchMission' }))
  await assert.rejects(f.act({ ...plan, type: 'launchMission', missionId: id(), schedule }))
  assert.equal(f.row().revision, schedule.revision)
  await f.checkWork(0)
})

test('a changed sign-in on a dependent stage preserves the entire scheduled review', async (t) => {
  const studio = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  const f = await fixture(t, 'once', studio)
  const plan = launch(await f.review())
  plan.steps.push({ id: id(), title: 'Check results', worker: 'qa', deps: [plan.steps[0].id] })
  const before = f.saved()

  studio.accountChanged = true
  await assert.rejects(f.act(plan), /sign-in changed/i)
  await f.checkWork(0)
  assert.deepEqual(f.saved(), before)
  assert.deepEqual(f.row(), before.missionSchedules[0])

  studio.accountChanged = false
  assert.equal(await f.act(plan), plan.missionId)
  await f.checkWork(1, 2)
  assert.equal(f.row().state, 'completed')

  // A lost response must replay the committed receipt, even if the hold returns.
  studio.accountChanged = true
  assert.equal(await f.act(plan), plan.missionId)
  await f.checkWork(1, 2)
})
