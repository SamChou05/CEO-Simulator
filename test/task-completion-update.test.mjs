// Coordinator, SQLite and local transports. No provider calls.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { deferredFor } from '../server/deferred-messages.mjs'
import { nextDelivery } from '../server/delivery.mjs'
import { requestDigest } from '../server/request-digest.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

const off = { mode: 'off' }
const job = { worker: 'rio', title: 'Fix the regression' }

function fixture(t, { demo = false } = {}) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Tasks', demo ? null : '/fixture', 'main')
  project.demo = demo
  project.paused = !demo
  project.workers = ['rio', 'scout', 'other'].map((key, skin) => ({
    id: key,
    name: ['Rio', 'Scout', 'Tester'][skin],
    role: 'Developer',
    skin,
    chat: [],
  }))
  db.save(project)
  function boot() {
    const client = new EventEmitter()
    const c = new Coordinator(db, client)
    const [p] = c.projects
    const act = (type, data) => c.action({ type, key: id(), project: p.id, ...data })
    const worker = (key) => p.workers.find((w) => w.id === key)
    const address = (from, to) => ({
      from,
      to,
      endpoints: [worker(from), worker(to)].map((w) => [w.id, w.name, w.role, w.accountId ?? 'default']),
    })
    const choice = (from = 'rio', to = 'scout') => ({
      mode: 'once',
      ...address(from, to),
      note: '  Check the result.  ',
      defer: true,
      includeResult: false,
    })
    const rule = (to = 'other') =>
      act('completionRule', {
        ...address('rio', to),
        note: 'Standing rule',
        expectedRule: null,
        includeResult: true,
        defer: false,
      })
    const create = async (completionUpdate, data) => {
      const key = await act('task', { ...job, completionUpdate, ...data })
      return p.tasks.find((row) => row.id === key)
    }
    const edit = (task, data) =>
      act('editTask', {
        worker: task.worker,
        id: task.id,
        title: task.title,
        expectedAssignmentVersion: assignmentVersion(task),
        ...data,
      })
    const finish = (task, result = 'Private report') => c.complete(p, worker(task.worker), task, result)
    return { c, db, p, client, boot, act, worker, choice, rule, create, edit, finish }
  }
  return boot()
}

test('one assignment overrides every standing destination, including later rules and identical titles', async (t) => {
  const { p, db, create, rule, finish, choice } = fixture(t)
  const first = await rule()
  const once = await create(choice(), { files: 'private.txt', context: 'Internal details' })
  const silent = await create(off)
  const ordinary = await create()
  const second = await rule('scout')
  assert.equal(p.completionRules.length, 2)
  assert.deepEqual(once.completionUpdate, {
    mode: 'once',
    id: once.completionUpdate.id,
    from: 'rio',
    to: 'scout',
    fromAccount: 'default',
    toAccount: 'default',
    note: 'Check the result.',
    includeResult: false,
    defer: true,
  })
  finish(silent)
  assert.deepEqual(p.messages, [])
  finish(once)
  finish(once, 'Duplicate')
  assert.equal(p.messages.length, 1)
  const [m] = p.messages
  assert.ok(m.oneTime && m.defer && m.completionRule && m.id)
  assert.equal(new Set([m.id, once.id, once.completionUpdate.id, first, second]).size, 5)
  assert.deepEqual(
    [m.task, m.completionRule, m.from, m.to, m.usageRoot],
    [once.id, once.completionUpdate.id, 'rio', 'scout', 'task:' + once.id],
  )
  assert.deepEqual([m.fromAccount, m.toAccount], ['default', 'default'])
  assert.match(m.text, /Fix the regression.*Check the result\./s)
  assert.doesNotMatch(m.text, /Private report|Standing rule|Internal details|private.txt/)
  finish(ordinary)
  const later = db.load()[0].messages.filter((row) => row.task === ordinary.id)
  assert.deepEqual(
    later.map((row) => row.completionRule),
    [first, second],
  )
  assert.ok(later.every((row) => !row.oneTime && row.text.includes('Private report')))
  assert.equal(p.tasks.length, 3)
})

test('reloaded one-time receipts stay bound to the exact approved task and agents on a shared profile', async (t) => {
  const { db, create, choice, finish, boot } = fixture(t)
  for (const defer of [true, false]) finish(await create({ ...choice(), defer, includeResult: true }))
  const [saved] = db.load()
  for (const w of saved.workers) w.queuePaused = true
  const [direct, later] = saved.messages
  for (const change of [
    (m) => (m.to = 'other'),
    (m) => (m.from = 'other'),
    (m) => (m.completionRule = id()),
    (m) => delete m.oneTime,
    (m, source) => (source.worker = 'other'),
    (m, source) => (source.completionUpdate.toAccount = 'work'),
    (m, source) => delete source.completionUpdate,
    (m, source, tasks) => tasks.push({ ...source }),
  ]) {
    const state = structuredClone(saved)
    for (const m of state.messages) {
      const source = state.tasks.find((task) => task.id === m.task)
      change(m, source, state.tasks)
    }
    db.save(state)
    const { p, c } = boot()
    for (const recipient of ['scout', 'other']) {
      assert.equal(nextDelivery(p, recipient), undefined)
      assert.deepEqual(deferredFor(p, recipient), [])
    }
    const snapshot = c.snapshot().projects[0]
    assert.equal(snapshot.messages.length, 2)
    assert.ok(snapshot.messages.every((m) => !m.resumeVersion && !m.separateDeliveryVersion))
    assert.ok(snapshot.workers.every((w) => !w.resumeQueue?.next))
  }
  db.save(saved)
  const { p, c, act } = boot()
  const view = c.snapshot().projects[0]
  assert.deepEqual(view.workers[1].resumeQueue.next, [direct.id])
  assert.ok(view.messages[0].resumeVersion && view.messages[1].separateDeliveryVersion)
  assert.equal(nextDelivery(p, 'scout').id, direct.id)
  assert.deepEqual(deferredFor(p, 'scout'), [later])
  await act('archive', { id: 'rio' })
  const restored = boot()
  assert.equal(nextDelivery(restored.p, 'scout').id, direct.id)
  assert.deepEqual(deferredFor(restored.p, 'scout'), [later])
})

test('one-time acceptance is durable without a standing rule and never shares superseded work', async (t) => {
  const { db, p, act, create, boot, choice, finish } = fixture(t)
  const task = await create({ ...choice(), defer: false, includeResult: true }, { review: true })
  finish(task)
  await act('resolve', { id: p.issues[0].id, answer: 'Fix it', revise: true })
  finish(task, 'Revised result')
  assert.deepEqual(p.messages, [])
  const accept = { id: p.issues[0].id, answer: 'Accept result', key: id() }
  const failure = t.mock.method(db, 'save', () => {
    throw Error('No disk')
  })
  await assert.rejects(act('resolve', accept), /No disk/)
  failure.mock.restore()
  assert.equal(task.status, 'blocked')
  assert.deepEqual(p.messages, [])
  const next = boot()
  await next.act('resolve', accept)
  const retry = boot()
  await retry.act('resolve', accept)
  retry.finish(retry.p.tasks[0])
  const [saved] = db.load()
  assert.equal(saved.messages.length, 1)
  const [m] = saved.messages
  assert.ok(m.oneTime && !m.defer && !m.attempt)
  assert.equal(m.completionRule, task.completionUpdate.id)
  assert.match(m.text, /Revised result/)
  assert.doesNotMatch(m.text, /Private report/)
  assert.ok(!saved.completionRules?.length)
  await assert.rejects(
    retry.act('message', { key: m.id, from: 'rio', to: 'scout', kind: 'message', text: 'Copy' }),
    /new request key/,
  )
})

test('assignment and edit requests bind the complete choice, including legacy and lost response retries', async (t) => {
  const { db, p, boot, act, choice, edit } = fixture(t)
  const request = { ...job, key: id(), completionUpdate: choice() }
  const failure = t.mock.method(db, 'save', () => {
    throw Error('Disk failed')
  })
  await assert.rejects(act('task', request), /Disk failed/)
  failure.mock.restore()
  assert.ok(!p.tasks.length && !p.calls['action:' + request.key])
  await act('task', request)
  const [task] = p.tasks
  const version = assignmentVersion(task)
  const original = task.completionUpdate
  assert.equal(await boot().act('task', request), task.id)
  await assert.rejects(act('task', { ...request, completionUpdate: off }), /different action/)
  const legacy = { type: 'task', project: p.id, ...request, key: id() }
  p.calls['action:' + legacy.key] = { result: legacy.key }
  await assert.rejects(act('task', legacy), /cannot confirm/)
  p.calls['action:' + legacy.key].actionRequest = requestDigest(legacy)
  await assert.rejects(act('task', legacy), /different action/)
  await edit(task, { title: 'Revised' })
  assert.deepEqual(task.completionUpdate, original)
  const change = { key: id(), expectedAssignmentVersion: assignmentVersion(task), completionUpdate: off }
  await edit(task, change)
  assert.notEqual(change.expectedAssignmentVersion, assignmentVersion(task))
  await edit(task, change)
  await assert.rejects(edit(task, { ...change, completionUpdate: null }), /different action/)
  await assert.rejects(
    edit(task, { completionUpdate: null, expectedAssignmentVersion: version }),
    /assignment changed/,
  )
  await assert.rejects(
    edit(task, { completionUpdate: null, expectedAssignmentVersion: undefined }),
    /assignment changed/,
  )
  assert.deepEqual(task.completionUpdate, off)
  await edit(task, { completionUpdate: null })
  assert.equal(task.completionUpdate, undefined)
  assert.equal(boot().p.tasks[0].completionUpdate, undefined)
})

test('a moved assignment stays off until the new owner and address are explicitly reviewed', async (t) => {
  const { p, create, act, edit, choice, rule, finish } = fixture(t)
  await rule()
  const task = await create(choice())
  await act('reassign', { id: task.id, worker: 'other' })
  await act('reassign', { id: task.id, worker: 'rio' })
  assert.deepEqual(task.completionUpdate, off)
  finish(task)
  assert.deepEqual(p.messages, [])
  const next = await create(choice())
  await edit(next, { worker: 'other' })
  assert.deepEqual(next.completionUpdate, off)
  await assert.rejects(edit(next, { worker: 'rio', completionUpdate: choice('other', 'scout') }), /one-time/)
  await edit(next, { worker: 'rio', completionUpdate: choice() })
  finish(next)
  assert.deepEqual(
    p.messages.map((m) => [m.from, m.to, m.task]),
    [['rio', 'scout', next.id]],
  )
})

test('archiving a recipient revokes pending choices atomically and restore cannot enable fallback', async (t) => {
  const { db, p, create, act, choice, rule, boot } = fixture(t)
  const task = await create(choice())
  const version = assignmentVersion(task)
  await rule()
  const failure = t.mock.method(db, 'save', () => {
    throw Error('No disk')
  })
  await assert.rejects(act('archive', { id: 'scout' }), /No disk/)
  failure.mock.restore()
  assert.equal(assignmentVersion(task), version)
  await act('archive', { id: 'scout' })
  assert.equal(task, p.tasks[0])
  assert.deepEqual(task.completionUpdate, off)
  await act('restore', { id: 'scout' })
  const next = boot()
  assert.deepEqual(next.p.tasks[0].completionUpdate, off)
  next.finish(next.p.tasks[0])
  assert.deepEqual(next.p.messages, [])
})

test('the reviewed recipient and delivery settings cannot be inferred from stale or unsupported input', async (t) => {
  const { choice, act, create, worker, p, c } = fixture(t)
  const data = choice()
  for (const bad of [
    null,
    {},
    { ...off, to: 'other' },
    choice('rio', 'rio'),
    { ...data, to: 'other' },
    { ...data, from: 'other' },
    { ...data, endpoints: undefined },
    { ...data, note: 'x'.repeat(501) },
    { ...data, note: '\ud800' },
    { ...data, includeResult: 1 },
    { ...data, defer: null },
    { ...data, id: id() },
  ])
    await assert.rejects(create(bad))
  await assert.rejects(create(data, { worker: 'Rio' }))
  await assert.rejects(create(data, { mission: 'm' }))
  await assert.rejects(create(data, { evidence: { kind: 'check' } }))
  await assert.rejects(act('message', { completionUpdate: off }), /standalone/)
  const target = worker('scout')
  worker('other').name = 'Scout'
  await assert.rejects(create({ ...data, to: 'other' }), /agents changed/)
  target.name = 'New scout'
  await assert.rejects(create(data), /agents changed/)
  target.name = 'Scout'
  target.provider = 'claude'
  await assert.rejects(create(data))
  delete target.provider
  c.archiving.add(target)
  await assert.rejects(create(data))
  c.archiving.delete(target)
  p.workers.push({ ...target })
  await assert.rejects(create(data))
  assert.deepEqual(p.tasks, [])
})

test('restored malformed or mismatched choices and account changes never fall back to other agents', async (t) => {
  const { db, create, choice, rule, boot } = fixture(t)
  await rule()
  const task = await create({ ...choice(), includeResult: true })
  for (const patch of [
    { mode: 'unknown' },
    { fromAccount: undefined },
    { toAccount: 'work' },
    { id: '' },
    { from: 'other' },
    { to: 'rio' },
    { defer: undefined },
    { origin: id() },
  ]) {
    const [saved] = db.load()
    saved.tasks[0].completionUpdate = { ...task.completionUpdate, ...patch }
    db.save(saved)
    const next = boot()
    next.finish(next.p.tasks[0])
    assert.deepEqual(next.p.messages, [])
    saved.tasks[0].completionUpdate = task.completionUpdate
    db.save(saved)
  }
  const next = boot()
  next.worker('scout').accountId = 'work'
  next.finish(next.p.tasks[0])
  assert.deepEqual(next.p.messages, [])
})

test('demo simulates the chosen one-time receipt with no added tasks or automatic replies', async (t) => {
  const { p, act, create, choice } = fixture(t, { demo: true })
  const task = await create({ ...choice(), defer: false })
  const complete = { key: id(), id: task.id, result: 'Example report' }
  await act('complete', complete)
  await act('complete', complete)
  assert.equal(p.tasks.length, 1)
  assert.equal(p.messages.length, 1)
  assert.ok(p.messages[0].oneTime)
  assert.equal(p.messages[0].state, 'received')
  assert.equal(p.workers[1].chat.length, 1)
})

test('a mission cannot gain a one-time override at creation, by edit or through a malformed snapshot', async (t) => {
  const { act, p, choice, edit, finish, create } = fixture(t, { demo: true })
  await act('pause', { paused: true })
  const step = { id: 'build', worker: 'rio', title: 'Build', deps: [] }
  const mission = { missionId: 'work', goal: 'Prepare release' }
  await assert.rejects(
    act('launchMission', { ...mission, steps: [{ ...step, completionUpdate: off }] }),
    /standalone/,
  )
  await act('launchMission', { ...mission, steps: [step] })
  const [task] = p.tasks
  await assert.rejects(edit(task, { completionUpdate: choice() }), /standalone/)
  const source = await create(choice())
  task.completionUpdate = source.completionUpdate
  delete task.mission
  await assert.rejects(edit(task, { completionUpdate: off }), /standalone/)
  finish(task)
  assert.deepEqual(p.messages, [])
})

test('one full deferred queue cannot change a one-time update to immediate or to a different agent', async (t) => {
  const { act, p, rule, choice, create, finish } = fixture(t)
  await rule()
  for (let i = 0; i < 8; i++)
    await act('message', { to: 'scout', text: 'Queued ' + i, kind: 'message', defer: true })
  const task = await create(choice())
  finish(task)
  assert.equal(task.status, 'completed')
  assert.equal(p.messages.length, 8)
  assert.ok(!p.messages.some((m) => m.completionRule))
  assert.ok(p.events.some((e) => e.ref === task.id && e.text.startsWith('Skipped automatic update')))
  assert.ok(!p.events.some((e) => e.completionSkip))
})

test('a completed native archive revokes pending delivery even under a storage hold', async (t) => {
  const { p, client, db, worker, choice, create, act, c, boot } = fixture(t)
  const calls = []
  worker('scout').codex = 'scout-thread'
  client.rpc = async (method, input) => calls.push({ method, input })
  const task = await create(choice())
  const failed = t.mock.method(db, 'save', () => {
    throw Error('Write failed')
  })
  await act('archive', { id: 'scout' })
  failed.mock.restore()
  assert.deepEqual(calls, [{ method: 'thread/archive', input: { threadId: 'scout-thread' } }])
  assert.deepEqual(task.completionUpdate, off)
  assert.equal(task, p.tasks[0])
  await act('retryStorage', { id: c.runtimeWrites.hold(p).id })
  assert.deepEqual(boot().p.tasks[0].completionUpdate, off)
})
