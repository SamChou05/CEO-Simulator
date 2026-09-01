import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as drain } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { recipientKey } from '../server/delegation-target.mjs'
import { actionReceipt } from '../server/request-digest.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function setup(t, options = {}) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Create ceiling', '/fixture', 'main')
  project.workers = ['Lead', 'Docs', 'API'].map((name) => ({
    id: name,
    name,
    codex: name,
    lead: name === 'Lead',
    chat: [],
  }))
  db.save(Object.assign(project, options))
  const request = { type: 'task', project: project.id, key: id(), worker: 'Lead', title: 'Release' }
  const binds = []
  const starts = []
  function restart() {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method) => {
      if (method === 'turn/start') starts.push(db.load()[0])
      return { turn: { id: id() } }
    }
    const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    // Observe the persisted transaction at the very first preflight await.
    c.bind = async () => {
      binds.push(db.load()[0])
    }
    return c
  }
  return { db, c: restart(), request, root: 'task:' + request.key, binds, starts, restart }
}

test('the first bind already sees the durable task, ceiling and receipt, including on a lead', async (t) => {
  const { c, request, root, binds, starts } = setup(t)
  const create = { ...request, turnCeiling: 1 }
  assert.deepEqual(await Promise.all([c.action(create), c.action({ ...create })]), [request.key, request.key])
  await drain()
  assert.equal(binds.length, 1)
  assert.equal(binds[0].tasks[0].id, request.key)
  assert.deepEqual(binds[0].calls['action:' + request.key], {
    ...actionReceipt(create, request.key),
    creationCeiling: 1,
  })
  assert.equal(binds[0].usage.limitRevision, 1)
  assert.equal(binds[0].usage.ceilings[root], 1)
  assert.equal(binds[0].usage.roots[root], undefined)
  assert.equal(starts.length, 1)
  assert.equal(starts[0].usage.roots[root].total, 1)

  const [p] = c.projects
  const [lead] = p.workers
  const child = { ...request, key: id(), parent: request.key, worker: 'Docs', title: 'Docs' }
  await assert.rejects(c.action({ ...child, turnCeiling: 9 }))
  await c.action(child)
  c.agent(p, lead, 'relay_send', { to: 'API', kind: 'message', text: 'Check the interface' })
  await drain()
  assert.deepEqual(
    c
      .snapshot()
      .projects[0].usage.waits.map((w) => [w.worker, w.kind, w.root])
      .sort(),
    [
      ['API', 'ceiling', root],
      ['Docs', 'ceiling', root],
    ],
  )
  assert.deepEqual(p.usage.ceilings, { [root]: 1 })
  assert.equal(lead.run.task, request.key)
  assert.equal(starts.length, 1)
})

test('a rejected task and ceiling write cannot leak into the queue or change another budget', async (t) => {
  const usage = { limitRevision: 4, roots: {}, workers: {}, waits: {}, ceilings: { 'task:old': 5 } }
  const { db, c, request, root, starts, binds } = setup(t, { usage })
  const create = { ...request, worker: 'Docs', turnCeiling: 1_000_000 }
  const before = db.load()
  db.db.exec(`CREATE TEMP TRIGGER reject_task BEFORE INSERT ON history
    BEGIN SELECT RAISE(ABORT, 'history unavailable'); END`)
  await assert.rejects(c.action(create), /history unavailable/)
  db.db.exec('DROP TRIGGER reject_task')
  assert.deepEqual(c.projects, before)
  assert.deepEqual(db.load(), before)
  assert.deepEqual(db.history(c.projects[0]), [])
  c.client.emit('ready')
  await drain()
  assert.equal(binds.length, 0)
  assert.equal(await c.action(create), create.key)
  await drain()
  assert.equal(starts.length, 1)
  assert.equal(starts[0].usage.limitRevision, 5)
  assert.deepEqual(starts[0].usage.ceilings, { ...usage.ceilings, [root]: 1_000_000 })
})

test('a capped lead keeps its shortlist and project renewal cannot release extra lifetime starts', async (t) => {
  const { c, request, root, starts } = setup(t, { paused: true })
  const [p] = c.projects
  const [lead, docs] = p.workers
  const act = (type, data) => c.action({ project: p.id, key: id(), type, ...data })
  await act('usageLimits', { expectedRevision: 0, turns: 1 })
  const create = {
    ...request,
    turnCeiling: 2,
    delegation: { mode: 'shortlist', recipients: [docs.id] },
    expectedDelegates: [recipientKey(p, docs)],
  }
  await c.action(create)
  assert.equal(await c.action(create), request.key)
  await assert.rejects(act('usageLimits', { expectedRevision: 1, turns: 0 }), /changed/)
  await act('pause', { paused: false })
  await drain()
  c.agent(p, lead, 'relay_delegate', { to: docs.name, goal: 'Write documentation' })
  await drain()
  const hold = () => c.snapshot().projects[0].usage.waits[0].kind
  assert.equal(hold(), 'turns')
  await act('usageRenew', { root, total: 1 })
  await drain()
  c.agent(p, lead, 'relay_send', { to: 'API', kind: 'message', text: 'Check the interface' })
  await drain()
  assert.equal(hold(), 'ceiling')
  await assert.rejects(act('usageRenew', { root, total: 2 }), /changed/)
  assert.equal(starts.length, 2)
  assert.deepEqual(p.usage.roots[root], { total: 2, turns: 1, peer: 0 })
})

test('replay after restart confirms only the original intent and never reinstates an old ceiling', async (t) => {
  const { db, c, request, restart, root } = setup(t, { paused: true })
  const create = { ...request, turnCeiling: 12 }
  const saves = t.mock.method(db, 'save')
  await c.action(create)
  assert.equal(saves.mock.callCount(), 1)
  assert.match(db.history(c.projects[0]).find((e) => e.ref === request.key).text, /12/)
  const [task] = c.snapshot().projects[0].tasks
  await c.action({
    type: 'usageCeiling',
    project: request.project,
    key: id(),
    root,
    expectedRevision: 1,
    expectedWorker: task.worker,
    expectedAssignmentVersion: task.assignmentVersion,
    total: 0,
    turnLimit: 12,
    nextLimit: 0,
  })
  const restored = restart()
  const before = db.load()
  assert.equal(await restored.action(create), request.key)
  for (const a of [request, { ...create, turnCeiling: 6 }, { ...create, worker: 'API' }])
    await assert.rejects(restored.action(a))
  assert.deepEqual(db.load(), before)
  assert.equal(restored.projects[0].usage.ceilings, undefined)
  assert.equal(restored.projects[0].usage.limitRevision, 2)
})

test('legacy receipts cannot certify a ceiling even if the old server hashed an ignored field', async (t) => {
  const { c, db, request, restart } = setup(t, { paused: true })
  await c.action(request)
  const create = { ...request, turnCeiling: 3 }
  await assert.rejects(c.action(create))
  const [p] = c.projects
  for (const receipt of [{ result: request.key }, actionReceipt(create, request.key)]) {
    p.calls['action:' + request.key] = receipt
    db.save(p)
    const restored = restart()
    await assert.rejects(restored.action(create))
    assert.equal(restored.projects[0].usage?.ceilings, undefined)
  }
})

test('invalid, planning, demo and edit submissions cannot acquire a creation ceiling', async (t) => {
  const { db, c, request, starts } = setup(t, { paused: true })
  const before = db.load()
  for (const turnCeiling of [0, -1, null, false, '12', 1.5, 1_000_001])
    await assert.rejects(c.action({ ...request, turnCeiling }))
  await assert.rejects(c.action({ ...request, turnCeiling: 1, planOnly: true }))
  await assert.rejects(c.action({ ...request, turnCeiling: 1, worker: 'lead' }))
  await assert.rejects(c.action({ ...request, turnCeiling: 1, key: ' ' + request.key }))
  assert.deepEqual(db.load(), before)
  assert.equal(await c.action(request), request.key)
  const uncapped = db.load()
  assert.equal(uncapped[0].usage?.ceilings, undefined)
  await assert.rejects(
    c.action({ ...request, type: 'editTask', key: id(), id: request.key, title: 'Changed', turnCeiling: 2 }),
  )
  assert.deepEqual(db.load(), uncapped)
  assert.equal(starts.length, 0)
  const demo = setup(t, { demo: true, paused: true })
  await assert.rejects(demo.c.action({ ...demo.request, turnCeiling: 2 }))
  assert.equal(demo.db.load()[0].tasks.length, 0)
})

test('a stale task key cannot replace an existing ceiling or claim previous starts', async (t) => {
  const usage = {
    limitRevision: 2,
    workers: {},
    waits: {},
    roots: { 'task:old': { total: 4, turns: 1, peer: 0 } },
    ceilings: { 'task:reserved': 2 },
  }
  const { db, c, request } = setup(t, { usage, paused: true })
  const before = db.load()
  for (const key of ['old', 'reserved']) await assert.rejects(c.action({ ...request, key, turnCeiling: 12 }))
  assert.deepEqual(db.load(), before)
  assert.deepEqual(c.projects, before)
})

test('resume, resolution and reassignment reject ignored creation ceilings before another start', async (t) => {
  const { c, db, request, starts } = setup(t)
  await c.action(request)
  await drain()
  const [p] = c.projects
  const [lead] = p.workers
  await c.finish(p, lead, { id: lead.run.turn, status: 'interrupted' })
  const before = db.load()
  for (const fields of [
    { type: 'resume', id: request.key },
    { type: 'resolve', id: p.issues[0].id, answer: 'Resume' },
    { type: 'reassign', id: request.key, worker: 'Docs' },
  ]) {
    const invalid = { project: p.id, key: id(), turnCeiling: 1, ...fields }
    await assert.rejects(c.action(invalid), /ceiling/i)
    await assert.rejects(c.action(invalid), /ceiling/i)
  }
  await drain()
  assert.equal(starts.length, 1)
  assert.deepEqual(db.load(), before)
})

test('a mission cannot discard a creation ceiling on the launch or a single step', async (t) => {
  const { c, db, request, starts } = setup(t)
  const step = { id: 'docs', worker: 'Docs', title: 'Check the guide', deps: [] }
  const launch = {
    type: 'launchMission',
    project: request.project,
    key: id(),
    missionId: 'release',
    goal: 'Prepare release',
    steps: [step],
  }
  const before = db.load()
  await assert.rejects(c.action({ ...launch, turnCeiling: 1 }), /ceiling/i)
  await assert.rejects(c.action({ ...launch, steps: [{ ...step, turnCeiling: 1 }] }), /ceiling/i)
  assert.deepEqual(db.load(), before)
  assert.equal(starts.length, 0)
  assert.equal(await c.action({ ...launch, turnLimit: 1 }), launch.missionId)
  await drain()
  assert.equal(starts.length, 1)
})
