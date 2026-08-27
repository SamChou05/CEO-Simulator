import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const owners = ['Lead', 'Docs', 'Web', 'API', 'QA']

// Docs has already spent its turn but the transport has not acknowledged it.
// Keep that request live across rollback, retry and the next sibling's start.
function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Siblings', '/fixture', 'main')
  project.workers = owners.map((name) => ({ id: name, name, lead: name === 'Lead', chat: [] }))
  db.save(project)
  const pending = Promise.withResolvers()
  const starts = []
  const connect = () => {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, args) => {
      if (method !== 'turn/start') return {}
      starts.push(args.threadId)
      return args.threadId === 'Docs' ? pending.promise : { turn: { id: id() } }
    }
    const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async (_, w) => {
      w.codex = w.id
    }
    return c
  }
  const c = connect()
  const p = c.projects[0]
  const act = async (type, data) => {
    const result = await c.action({ type, project: p.id, key: id(), ...data })
    await flush()
    return result
  }
  return { db, pending, starts, connect, c, p, act }
}

for (const type of ['usageRenew', 'usageMissionIncrease']) {
  test(type + ' releases one eligible sibling only after committing the decision and receipt', async (t) => {
    const { db, pending, starts, connect, c, p, act } = fixture(t)
    const [lead, docs] = p.workers
    const mission = type === 'usageMissionIncrease'
    let root
    if (mission) {
      await act('launchMission', {
        missionId: 'release',
        goal: 'Ship',
        turnLimit: 2,
        steps: owners.map((worker) => ({ id: worker, worker, title: 'Check ' + worker, deps: [] })),
      })
      root = 'mission:release'
    } else {
      await act('usageLimits', { concurrent: 0, turns: 0, peer: 1 })
      root = 'task:' + (await act('task', { worker: lead.id, title: 'Coordinate' }))
      for (const to of owners.slice(1))
        c.agent(p, lead, 'relay_send', { to, kind: 'message', text: 'Review' })
      await flush()
    }
    await act('pauseWorker', { worker: 'Web', paused: true, expectedRevision: 0 })
    const waits = () => c.snapshot().projects[0].usage.waits.map((w) => w.worker)
    assert.deepEqual(waits(), ['API', 'QA'])
    const run = docs.run
    assert.equal(run.turn, undefined)
    const request = {
      type,
      project: p.id,
      key: id(),
      total: 2,
      ...(mission ? { missionId: 'release', turnLimit: 2, additional: 1 } : { root }),
    }

    const live = structuredClone(p)
    const disk = db.load()
    const history = db.history(p)
    for (const table of ['projects', 'history']) {
      db.db.exec(`CREATE TEMP TRIGGER abort_write BEFORE INSERT ON ${table}
        BEGIN SELECT RAISE(ABORT, 'blocked write'); END`)
      try {
        await assert.rejects(c.action(request), /blocked write/)
      } finally {
        db.db.exec('DROP TRIGGER abort_write')
      }
      c.pump(p)
      await flush()
      assert.deepEqual(starts, ['Lead', 'Docs'])
      assert.deepEqual(waits(), ['API', 'QA'])
      assert.deepEqual(p, live)
      assert.deepEqual(db.load(), disk)
      assert.deepEqual(db.history(p), history)
    }

    // Inspect the first durable snapshot before the released turn can mask
    // a missing receipt or charge the newly available allowance.
    const save = db.save.bind(db)
    let committed, event
    db.save = (...args) => {
      save(...args)
      db.save = save
      committed = db.load()[0]
      event = db.history(p)[0]
    }
    await Promise.all([c.action(request), c.action(request)])
    await flush()
    assert.ok(committed.calls['action:' + request.key])
    assert.deepEqual(event, committed.events[0])
    assert.deepEqual(event.usage, { action: type, root })
    assert.equal(committed.usage.workers['worker:API'], undefined)
    if (mission) assert.equal(committed.missions[0].turnLimit, 3)
    else {
      assert.deepEqual(committed.usage.roots[root], { turns: 0, peer: 0, total: 2 })
      assert.deepEqual(committed.usage.waits, {})
    }
    assert.deepEqual(starts, ['Lead', 'Docs', 'API'])
    assert.deepEqual(waits(), ['QA'])
    assert.equal(
      c.projects[0].workers.find((w) => w.id === 'Docs'),
      docs,
    )
    assert.equal(docs.run, run)
    pending.resolve({ turn: { id: 'confirmed' } })
    await flush()
    assert.equal(run.turn, 'confirmed')
    await act('pauseWorker', { worker: 'Web', paused: false, expectedRevision: 1 })
    assert.deepEqual(waits().sort(), ['QA', 'Web'])
    const restored = connect()
    await restored.action(request)
    // The new totals are valid for another decision, but require a fresh key.
    const next = { ...request, total: 3, ...(mission && { turnLimit: 3 }) }
    await assert.rejects(restored.action(next), /request key/)
    await flush()
    assert.deepEqual(starts, ['Lead', 'Docs', 'API'])
    assert.equal(db.history(p).filter((e) => e.usage?.action === type).length, 1)
    const usage = restored.snapshot().projects[0].usage
    assert.equal(
      usage.workers.reduce((n, w) => n + w.turns, 0),
      3,
    )
    if (mission) assert.deepEqual([usage.missions[0].turnLimit, usage.missions[0].total], [3, 3])
    else assert.deepEqual(restored.projects[0].usage.roots[root], { turns: 1, peer: 1, total: 3 })
  })
}

test('failed limit lift cannot dispatch another worker while a bind is pending', async (t) => {
  const { db, starts, c, p, act } = fixture(t)
  const gate = Promise.withResolvers()
  const bind = c.bind
  c.bind = async (p, w) => {
    if (w.id === 'Lead') await gate.promise
    return bind(p, w)
  }
  await act('usageLimits', { concurrent: 1, turns: 0, peer: 0 })
  await act('task', { worker: 'Lead', title: 'Connecting' })
  await act('task', { worker: 'QA', title: 'Independent work' })
  const run = p.workers[0].run
  const before = structuredClone(c.snapshot())
  const disk = db.load()
  const history = db.history(p)
  const notices = []
  c.changed = () => notices.push(db.load()[0])
  const pump = t.mock.method(c, 'pump')
  const lift = { key: id(), expectedRevision: 1, concurrent: 2, turns: 3, peer: 1 }
  db.db.exec(`CREATE TEMP TRIGGER fail_settings BEFORE INSERT ON history
    WHEN json_extract(NEW.event, '$.kind') = 'settings'
    BEGIN SELECT RAISE(ABORT, 'settings unavailable'); END`)
  await assert.rejects(act('usageLimits', lift), /settings unavailable/)
  db.db.exec('DROP TRIGGER fail_settings')
  assert.equal(pump.mock.callCount(), 0)
  assert.deepEqual(notices, [])
  assert.deepEqual(c.snapshot(), before)
  assert.deepEqual(db.load(), disk)
  assert.deepEqual(db.history(p), history)
  c.client.emit('ready')
  await flush()
  assert.deepEqual(starts, [])

  notices.length = 0
  await act('usageLimits', lift)
  assert.ok(notices[0].calls['action:' + lift.key])
  assert.deepEqual(notices[0].usage.limits, { concurrent: 2, turns: 3, peer: 1 })
  assert.deepEqual(notices[0].events[0].usage, { action: 'usageLimits' })
  assert.deepEqual(starts, ['QA'])
  assert.equal(p.workers[0].run, run)
  gate.resolve()
  await flush()
  assert.deepEqual(starts, ['QA', 'Lead'])
})

test('first limits, settings event and receipt are inseparable and retries survive later changes', async (t) => {
  const { db, c, p, connect } = fixture(t)
  const request = { type: 'usageLimits', project: p.id, key: id(), concurrent: 3, turns: 5, peer: 2 }
  // A split transaction could have already accepted the settings here.
  db.db.exec(`CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON projects
    WHEN instr(NEW.data, '"action:${request.key}"') > 0
    BEGIN SELECT RAISE(ABORT,'receipt unavailable'); END`)
  await assert.rejects(c.action(request), /receipt unavailable/)
  db.db.exec('DROP TRIGGER fail_receipt')
  assert.equal(p.usage, undefined)
  assert.deepEqual(p.events, [])
  assert.deepEqual(p.calls, {})
  assert.deepEqual(db.load(), [p])
  assert.deepEqual(db.history(p), [])

  const save = t.mock.method(db, 'save')
  await Promise.all([c.action(request), c.action(request)])
  assert.equal(save.mock.callCount(), 1)
  await c.action({ ...request, key: id(), expectedRevision: 1, concurrent: 1 })
  const before = db.load()
  const restored = connect()
  await restored.action(request)
  await assert.rejects(restored.action({ ...request, turns: 6 }), /request key/)
  await assert.rejects(
    restored.action({ ...request, type: 'usageRenew', root: 'task:Lead', total: 0 }),
    /request key/,
  )
  await assert.rejects(
    restored.action({ ...request, type: 'task', worker: 'Lead', title: 'Collision' }),
    /request key/,
  )
  assert.deepEqual(db.load(), before)
  assert.equal(restored.snapshot().projects[0].usage.limits.concurrent, 1)
  assert.equal(db.history(p).length, 2)
})

test('budget requests cannot take over in-flight or completed mutation keys', async (t) => {
  const { c, p, act } = fixture(t)
  await act('pause', { paused: true })
  const key = id()
  const budget = { type: 'usageLimits', project: p.id, key, concurrent: 3, turns: 0, peer: 0 }
  const adding = c.action({ type: 'task', project: p.id, key, worker: 'Lead', title: 'Waiting' })
  await assert.rejects(c.action(budget), /using this request key/)
  await adding
  await assert.rejects(c.action(budget), /request key/)
  assert.equal(p.usage, undefined)
})

test('a later queue warning failure reports that the budget was already saved', async (t) => {
  const { db, c, p, act, starts } = fixture(t)
  await act('usageLimits', { concurrent: 1, turns: 0, peer: 0 })
  await act('task', { worker: 'Lead', title: 'Coordinate' })
  c.agent(p, p.workers[0], 'relay_send', { to: 'QA', kind: 'message', text: 'Review' })
  assert.equal(c.snapshot().projects[0].usage.waits[0].kind, 'capacity')
  const change = { key: id(), expectedRevision: 1, concurrent: 1, turns: 1, peer: 0 }
  db.db.exec(`CREATE TEMP TRIGGER fail_warning BEFORE INSERT ON history
    WHEN json_extract(NEW.event, '$.usage.action') = 'hold'
    BEGIN SELECT RAISE(ABORT, 'warning unavailable'); END`)
  await assert.rejects(act('usageLimits', change), /Budget saved/)
  db.db.exec('DROP TRIGGER fail_warning')
  const [committed] = db.load()
  assert.equal(committed.usage.limits.turns, 1)
  assert.ok(committed.calls['action:' + change.key])
  await act('usageLimits', change)
  assert.deepEqual(db.load(), [committed])
  assert.equal(db.history(p).filter((e) => e.usage?.action === 'usageLimits').length, 2)
  assert.deepEqual(starts, ['Lead'])
})
