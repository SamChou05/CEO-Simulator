import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { recipientKey } from '../server/delegation-target.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

const assignment = { worker: 'lead', title: 'Review API', expected: 'Report findings' }
const existing = { to: 'Builder', goal: 'Check API' }
const fresh = { to: 'New agent', goal: 'Check docs', role: 'Writer' }
const off = { mode: 'off' }
const limited = { mode: 'project', limit: 1 }

function fixture(t, { restored, paused, prepareWorktree, imported, demo } = {}) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Policy', '/fixture', 'main')
  p.workerLimit = 5
  p.paused = paused
  p.demo = demo
  p.isolated = !!prepareWorktree
  p.workers = ['Lead', 'Builder'].map((name, i) => ({
    id: name.toLowerCase(),
    name,
    role: name,
    codex: name,
    chat: [],
    lead: !i,
    imported: !i && imported,
  }))
  db.save(restored ?? p)
  const starts = []
  const replies = new Map()
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.answer = (key, result) => replies.set(key, result)
  client.rpc = async (method, data) => {
    if (method !== 'turn/start') return {}
    starts.push(data)
    return { turn: { id: id() } }
  }
  const c = new Coordinator(db, client, undefined, {
    prepareWorktree,
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async (_, w) => {
    w.codex ??= w.name
  }
  const [project] = c.projects
  const [lead, builder] = project.workers
  async function act(type, data) {
    const result = await c.action({ type, project: project.id, key: id(), ...data })
    await flush()
    return result
  }
  async function tool(tool, args = {}, callId = id(), w = lead) {
    const key = id()
    await c.onRequest({
      id: key,
      method: 'item/tool/call',
      params: { threadId: w.codex, turnId: w.run.turn, tool, arguments: args, callId },
    })
    await flush()
    return replies.get(key)
  }
  const team = async () => JSON.parse((await tool('relay_team')).contentItems[0].text)
  const delegate = (...args) => tool('relay_delegate', ...args)
  const finish = async (w, status) => {
    await c.finish(project, w, { id: w.run.turn, status })
    await flush()
  }
  const view = () => c.snapshot().projects[0].tasks[0]
  return { act, c, p: project, lead, builder, starts, db, delegate, team, tool, finish, view }
}

function denied(result, reason) {
  assert.equal(result.success, false)
  assert.match(result.contentItems[0].text, reason)
}

test('validate the developer policy on both writes and reject invented child provenance', async (t) => {
  const { act, p, view } = fixture(t, { paused: true })
  const key = await act('task', { ...assignment, delegation: limited })
  for (const delegation of [
    null,
    false,
    'off',
    [],
    {},
    { mode: 'other' },
    { mode: 'project', workers: 1 },
    { ...off, limit: 1 },
    ...[0, -1, 51, 1.1, '1', true, null].map((limit) => ({ mode: 'existing', limit })),
  ]) {
    const fields = { ...assignment, delegation }
    await assert.rejects(act('task', fields), /delegation mode/)
    await assert.rejects(act('editTask', { ...fields, id: key }), /delegation mode/)
  }
  for (const fields of [{ planOnly: true }, { worker: 'Lead' }, { worker: 'builder' }])
    await assert.rejects(act('task', { ...assignment, ...fields, delegation: off }), /lead/)
  await assert.rejects(act('task', { ...assignment, delegatedByLead: true }), /source/)
  await assert.rejects(act('editTask', { ...assignment, id: key, delegatedByLead: false }), /source/)
  assert.deepEqual(view().delegation, limited)
  assert.equal(p.tasks.length, 1)
  const demo = fixture(t, { paused: true, demo: true })
  await assert.rejects(demo.act('task', { ...assignment, delegation: limited }), /lead/)
})

test('omitted edits preserve policy, changes invalidate stale forms and an explicit project reset restores defaults', async (t) => {
  const { act, view, db } = fixture(t, { paused: true })
  const key = await act('task', assignment)
  const edit = { ...assignment, id: key }
  const initial = view().assignmentVersion
  await assert.rejects(act('editTask', { ...edit, delegation: limited }), /Reopen this assignment/)
  await act('editTask', { ...edit, expectedAssignmentVersion: initial, delegation: limited })
  const expectedAssignmentVersion = view().assignmentVersion
  assert.notEqual(expectedAssignmentVersion, initial)
  await act('editTask', { ...edit, expectedAssignmentVersion })
  assert.deepEqual(view().delegation, limited)
  await act('editTask', { ...edit, expectedAssignmentVersion, delegation: { mode: 'project', limit: 50 } })
  assert.notEqual(view().assignmentVersion, expectedAssignmentVersion)
  await assert.rejects(
    act('editTask', { ...edit, expectedAssignmentVersion, delegation: off }),
    /assignment changed/,
  )
  await act('editTask', {
    ...edit,
    expectedAssignmentVersion: view().assignmentVersion,
    delegation: { mode: 'project' },
  })
  assert.equal(view().assignmentVersion, initial)
  assert.equal(db.load()[0].tasks[0].delegation, undefined)
})

test('lead replacement rejects a stale policy edit and reassignment never grants a new allowance', async (t) => {
  const { act, view, p, delegate, builder } = fixture(t, { paused: true })
  const key = await act('task', { ...assignment, delegation: off })
  const stale = {
    ...assignment,
    id: key,
    expectedAssignmentVersion: view().assignmentVersion,
    delegation: limited,
  }
  await assert.rejects(act('editTask', { ...stale, worker: builder.id }), /lead/)
  await act('editWorker', {
    id: builder.id,
    name: builder.name,
    role: builder.role,
    lead: true,
    expectedLeadId: 'lead',
  })
  await assert.rejects(act('editTask', stale), /lead/)
  await assert.rejects(act('task', { ...assignment, delegation: limited }), /lead/)
  await assert.rejects(
    act('reassign', { id: key, worker: builder.id, delegation: limited }),
    /preserves delegation/,
  )
  await act('reassign', { id: key, worker: builder.id })
  assert.deepEqual(p.tasks[0].delegation, off)
  await act('pause', { paused: false })
  denied(await delegate({ ...existing, to: 'Lead' }, id(), builder), /disabled/)
  assert.equal(p.tasks.length, 1)
})

test('off revokes model delegation, leaving explicit manual work available on that same turn', async (t) => {
  const { act, starts, team, delegate, lead, p } = fixture(t)
  const parent = await act('task', { ...assignment, delegation: off })
  const entries = starts[0].additionalContext
  assert.equal(JSON.parse(entries.relayActive.value).delegate, false)
  assert.match(groupText(entries), /delegation is disabled/)
  const roster = await team()
  assert.equal(roster.delegate, false)
  assert.deepEqual(roster.delegation, off)
  assert.equal(roster.newWorkerSlots, 0)
  for (const args of [existing, fresh]) denied(await delegate(args), /disabled/)
  const manual = { worker: 'builder', title: 'Direct request', parent, expectedParentAttempt: lead.run.key }
  await assert.rejects(act('task', { ...manual, delegation: limited }), /lead/)
  await assert.rejects(act('task', { ...manual, delegatedByLead: false }), /source/)
  await act('task', manual)
  assert.equal(p.tasks[1].delegatedByLead, false)
  assert.deepEqual(
    starts.map((s) => s.threadId),
    ['Lead', 'Builder'],
  )
})

test('existing permits an eligible teammate only, even with spare project slots', async (t) => {
  let prepared = 0
  const { act, delegate, team, builder, p, starts } = fixture(t, {
    prepareWorktree: () => {
      prepared++
    },
  })
  await act('task', { ...assignment, delegation: { mode: 'existing' } })
  assert.match(groupText(starts[0].additionalContext), /only with existing eligible workers/)
  assert.equal((await team()).newWorkerSlots, 0)
  denied(await delegate(fresh), /existing workers/)
  assert.equal(prepared, 0)
  const edit = { id: builder.id, name: builder.name, role: builder.role }
  await act('editWorker', { ...edit, receiveDelegation: false })
  denied(await delegate(existing), /does not accept/)
  await act('editWorker', { ...edit, receiveDelegation: true })
  assert.equal((await delegate(existing)).success, true)
  assert.equal(p.tasks[1].delegatedByLead, true)
  assert.equal(p.workers.length, 2)
})

test('lifetime count includes cancelled and failed children, excludes explicit work and survives retries and restart', async (t) => {
  const f = fixture(t)
  const parent = await f.act('task', { ...assignment, delegation: { mode: 'project', limit: 2 } })
  const entries = f.starts[0].additionalContext
  assert.match(groupText(entries), /create up to 2 additional workers/)
  assert.equal(JSON.parse(entries.relayActive.value).delegation.remaining, 2)
  await f.act('task', { parent, worker: 'builder', title: 'Direct request' })
  await f.finish(f.builder, 'completed')
  assert.equal((await f.team()).newWorkerSlots, 2)
  const receipt = await f.delegate(existing, 'first')
  assert.equal(receipt.success, true)
  assert.deepEqual(await f.delegate(existing, 'first'), receipt)
  assert.equal((await f.team()).newWorkerSlots, 1)
  await f.act('cancel', { id: f.p.tasks[2].id })
  await f.finish(f.builder, 'interrupted')
  assert.equal(f.p.tasks[2].status, 'cancelled')
  assert.equal((await f.delegate({ ...existing, goal: 'New task' })).success, true)
  await f.finish(f.builder, 'failed')
  assert.equal(f.p.tasks[3].status, 'failed')
  assert.deepEqual(
    f.p.tasks.slice(1).map((x) => x.delegatedByLead),
    [false, true, true],
  )
  assert.deepEqual((await f.team()).delegation, { mode: 'project', limit: 2, used: 2, remaining: 0 })
  denied(await f.delegate(fresh), /lifetime/)
  const restarted = fixture(t, { restored: f.db.load()[0] })
  await restarted.act('resume', { id: parent })
  const resume = restarted.starts[0].additionalContext
  assert.equal(JSON.parse(resume.relayActive.value).delegate, false)
  assert.match(groupText(resume), /remaining: 0 of 2/)
  assert.deepEqual(await restarted.delegate(existing, 'first'), receipt)
  denied(await restarted.delegate(existing), /lifetime/)
  assert.equal((await restarted.team()).newWorkerSlots, 0)
  assert.equal(restarted.p.tasks.length, 4)
  assert.equal(restarted.starts.length, 1)
})

test('a limit added after upgrade counts older children with unknown origin', async (t) => {
  const f = fixture(t)
  const key = await f.act('task', assignment)
  await f.delegate(existing)
  await f.finish(f.builder, 'completed')
  await f.finish(f.lead, 'interrupted')
  const [legacy] = f.db.load()
  delete legacy.tasks[1].delegatedByLead
  const restored = fixture(t, { restored: legacy })
  await restored.act('editTask', {
    ...assignment,
    id: key,
    expectedAssignmentVersion: restored.view().assignmentVersion,
    delegation: { mode: 'existing', limit: 1 },
  })
  await restored.act('resume', { id: key })
  assert.equal((await restored.team()).delegation.used, 1)
  denied(await restored.delegate({ ...existing, goal: 'Try again' }), /lifetime/)
  assert.equal(restored.p.tasks.length, 2)
})

test('an isolated worker cannot take the same last assignment slot as a concurrent delegation', async (t) => {
  const gate = Promise.withResolvers()
  let prepared = 0
  const { act, team, delegate, p, db, starts } = fixture(t, {
    prepareWorktree: () => {
      prepared++
      return gate.promise
    },
  })
  await act('task', { ...assignment, delegation: limited })
  const delayed = delegate(fresh, 'isolated')
  assert.equal(prepared, 1)
  const receipt = await delegate(existing, 'committed')
  assert.equal(receipt.success, true)
  gate.resolve({ branch: 'codex/fixture', cwd: '/fixture/isolated' })
  denied(await delayed, /lifetime/)
  assert.equal((await team()).newWorkerSlots, 0)
  assert.deepEqual(await delegate(existing, 'committed'), receipt)
  assert.equal(p.workers.length, 2)
  assert.equal(db.load()[0].tasks.length, 2)
  assert.ok(p.events.some((e) => e.kind === 'warning' && e.detail === '/fixture/isolated'))
  assert.deepEqual(
    starts.map((s) => s.threadId),
    ['Lead', 'Builder'],
  )
})

test('project slots stay authoritative and a failed SQLite write does not spend the child allowance', async (t) => {
  const { act, db, delegate, team, p } = fixture(t)
  await act('limits', { workerLimit: 0 })
  await act('task', { ...assignment, delegation: limited })
  assert.equal((await team()).newWorkerSlots, 0)
  denied(await delegate(fresh), /slots/)
  await act('limits', { workerLimit: 4 })
  db.db
    .exec(`CREATE TRIGGER fail BEFORE INSERT ON history WHEN json_extract(new.event, '$.text') LIKE 'Assigned %'
    BEGIN SELECT RAISE(ABORT, 'Assignment write failed'); END`)
  denied(await delegate(fresh, 'retry'), /write failed/)
  assert.equal((await team()).delegation.remaining, 1)
  db.db.exec('DROP TRIGGER fail')
  const receipt = await delegate(fresh, 'retry')
  assert.equal(receipt.success, true)
  assert.deepEqual(await delegate(fresh, 'retry'), receipt)
  denied(await delegate(existing), /lifetime/)
  assert.equal(p.tasks.length, 2)
  assert.equal(p.workers.length, 3)
  assert.equal(p.tasks[1].delegatedByLead, true)
})

test('an imported final-line action uses the same policy and marks its child as automatic', async (t) => {
  for (const mode of ['off', 'existing']) {
    const { act, lead, finish, starts, p } = fixture(t, { imported: true })
    await act('task', { ...assignment, delegation: { mode } })
    if (mode === 'off') assert.doesNotMatch(groupText(starts[0].additionalContext), /relay_delegate/)
    lead.run.output =
      'RELAY_' + lead.run.key + ' ' + JSON.stringify({ tool: 'relay_delegate', arguments: existing })
    await finish(lead, 'completed')
    if (mode === 'off') {
      assert.equal(p.tasks[0].status, 'failed')
      assert.equal(p.tasks.length, 1)
      assert.equal(starts.length, 1)
    } else {
      assert.equal(p.tasks[1].delegatedByLead, true)
      assert.equal(starts.length, 2)
    }
  }
})

function rejectAssignmentWrite(db) {
  db.db
    .exec(`CREATE TRIGGER denyWrite BEFORE INSERT ON history WHEN json_extract(new.event, '$.kind') = 'task'
    BEGIN SELECT RAISE(ABORT, 'Task write failed'); END`)
  return () => db.db.exec('DROP TRIGGER denyWrite')
}

test('rejected policy grant and reset leave no executable task or relaxed authority after reconnect', async (t) => {
  const { act, c, p, view, db, starts, delegate } = fixture(t)
  const task = { ...assignment, key: id(), delegation: off }
  let notifications = 0
  c.changed = () => notifications++
  const allow = rejectAssignmentWrite(db)
  await assert.rejects(act('task', task), /write failed/)
  assert.equal(notifications, 0)
  assert.deepEqual(p.tasks, [])
  assert.deepEqual(db.load()[0].tasks, [])
  assert.equal(p.calls['action:' + task.key], undefined)
  c.pump(p)
  await flush()
  assert.deepEqual(starts, [])
  allow()
  await act('pause', { paused: true })
  await act('task', task)
  const version = view().assignmentVersion
  const row = p.tasks[0]
  const reset = {
    ...assignment,
    id: row.id,
    key: id(),
    delegation: { mode: 'project' },
    expectedAssignmentVersion: version,
  }
  const allowReset = rejectAssignmentWrite(db)
  const before = notifications
  for (const delegation of [limited, reset.delegation])
    await assert.rejects(act('editTask', { ...reset, delegation }), /write failed/)
  assert.equal(notifications, before)
  assert.equal(p.calls['action:' + reset.key], undefined)
  assert.equal(p.tasks[0], row)
  assert.equal(view().assignmentVersion, version)
  assert.deepEqual(db.load()[0].tasks[0].delegation, off)
  allowReset()
  await act('pause', { paused: false })
  denied(await delegate(existing), /disabled/)
  assert.equal(starts.length, 1)
})

test('ordinary insertion, idle chat and edit receipts survive lost responses and restart without duplicates', async (t) => {
  const { act, c, p, db } = fixture(t, { paused: true })
  const task = { ...assignment, key: id(), next: true }
  const chat = { worker: 'lead', text: 'Earlier assignment', key: id() }
  const lost = () => {
    throw new Error('Lost receipt')
  }
  for (const [type, data] of [
    ['chat', chat],
    ['task', task],
  ]) {
    const allow = rejectAssignmentWrite(db)
    await assert.rejects(act(type, data), /write failed/)
    assert.ok(!p.tasks.some((t) => t.id === data.key))
    allow()
    c.changed = lost
    await assert.rejects(act(type, data), /Lost receipt/)
    assert.equal(await act(type, data), data.key)
  }
  assert.deepEqual(
    p.tasks.map((task) => task.id),
    [task.key, chat.key],
  )
  const edit = { ...assignment, id: task.key, key: id(), title: 'Revised assignment', requireCheck: true }
  await assert.rejects(act('editTask', edit), /Lost receipt/)
  const generation = p.tasks[0].checkGeneration
  assert.ok(generation)
  const recovered = fixture(t, { restored: db.load()[0] })
  assert.equal(await recovered.act('task', task), task.key)
  assert.equal(await recovered.act('chat', chat), chat.key)
  assert.equal(await recovered.act('editTask', edit), task.key)
  assert.equal(recovered.p.tasks[0].checkGeneration, generation)
  assert.deepEqual(
    recovered.p.tasks.map((x) => x.title),
    [edit.title, chat.text],
  )
  assert.equal(recovered.p.events.filter((e) => e.kind === 'task').length, 3)
})

test('a failed owner edit never dismisses a pending question, closes its issue or mutates the selected task', async (t) => {
  const { act, c, p, db, lead, builder, finish } = fixture(t)
  const key = await act('task', { ...assignment, delegation: limited })
  await act('pauseWorker', { worker: builder.id, paused: true, expectedRevision: 0 })
  c.agent(p, lead, 'relay_send', { kind: 'question', to: builder.name, text: 'Which version?' })
  await flush()
  await finish(lead, 'failed')
  const [task] = p.tasks
  const [question] = p.messages
  const issue = p.issues.find((i) => i.task === key && !i.closed)
  assert.ok(issue)
  const before = structuredClone({ task, question, issue })
  const edit = { ...assignment, id: key, worker: builder.id, key: id() }
  const allow = rejectAssignmentWrite(db)
  await assert.rejects(act('editTask', edit), /write failed/)
  assert.deepEqual({ task, question, issue }, before)
  allow()
  await act('editTask', edit)
  assert.equal(p.tasks[0], task)
  assert.equal(p.messages[0], question)
  assert.ok(p.issues.includes(issue))
  assert.equal(issue.closed, 'Reassigned')
  assert.equal(question.dismissed, true)
  assert.equal(task.worker, builder.id)
  assert.deepEqual(task.delegation, limited)
})

test('explicitly moving an assignment to the current lead can set its policy in the same edit', async (t) => {
  const { act, builder, view, delegate, team, p } = fixture(t, { paused: true })
  const key = await act('task', { ...assignment, worker: builder.id })
  await act('editTask', {
    ...assignment,
    id: key,
    expectedAssignmentVersion: view().assignmentVersion,
    delegation: limited,
  })
  assert.deepEqual(view().delegation, limited)
  await act('pause', { paused: false })
  assert.equal((await team()).newWorkerSlots, 1)
  assert.equal((await delegate(existing)).success, true)
  denied(await delegate(fresh), /lifetime/)
  assert.equal(p.tasks.length, 2)
})

function changeLead(f, worker, lead) {
  const { id, name, role } = worker
  const expectedLeadId = f.p.workers.find((w) => w.lead)?.id ?? null
  return f.act('editWorker', { id, name, role, lead, expectedLeadId })
}

test('promotion cannot give an ordinary turn automatic authority, but the next assignment can delegate', async (t) => {
  const f = fixture(t)
  await changeLead(f, f.lead, false)
  await f.act('task', assignment)
  const active = JSON.parse(f.starts[0].additionalContext.relayActive.value)
  assert.equal(active.delegate, false)
  await changeLead(f, f.lead, true)
  assert.equal((await f.team()).delegate, false)
  assert.equal((await f.team()).newWorkerSlots, 0)
  denied(await f.delegate(existing), /lead/i)
  denied(await f.delegate(fresh), /lead/i)
  assert.equal(f.starts.length, 1)
  await f.finish(f.lead, 'completed')
  await f.act('task', { ...assignment, title: 'Next assignment' })
  assert.equal(JSON.parse(f.starts[1].additionalContext.relayActive.value).delegate, true)
  assert.equal((await f.team()).delegate, true)
  assert.equal((await f.delegate(existing)).success, true)
})

test('promotion while Codex confirms turn/start cannot authorize an early delegation request', async (t) => {
  const f = fixture(t)
  await changeLead(f, f.lead, false)
  const accepted = Promise.withResolvers()
  const rpc = f.c.client.rpc
  f.c.client.rpc = async (method, params) => {
    if (method === 'turn/start' && params.threadId === f.lead.codex) {
      f.starts.push(params)
      return accepted.promise
    }
    return rpc(method, params)
  }
  await f.act('task', assignment)
  assert.equal(f.starts.length, 1)
  assert.equal(f.lead.run.turn, undefined)
  await changeLead(f, f.lead, true)
  let reply
  f.c.client.answer = (_key, result) => {
    reply = result
  }
  const turn = { id: id() }
  f.c.client.emit('request', {
    method: 'item/tool/call',
    id: id(),
    params: {
      threadId: f.lead.codex,
      turnId: turn.id,
      tool: 'relay_delegate',
      arguments: existing,
      callId: id(),
    },
  })
  assert.equal(reply, undefined)
  accepted.resolve({ turn })
  await flush()
  denied(reply, /lead/i)
  assert.equal(f.p.tasks.length, 1)
})

test('a former lead cannot regain automatic authority on a revoked turn, including pending checkouts', async (t) => {
  const checkout = Promise.withResolvers()
  const f = fixture(t, { prepareWorktree: () => checkout.promise })
  const parent = await f.act('task', assignment)
  // An ordinary edit to the same lead never revokes its own turn.
  await changeLead(f, f.lead, true)
  assert.equal((await f.team()).delegate, true)
  const pending = f.delegate(fresh)
  assert.equal(f.c.slots(f.p), 2)
  await changeLead(f, f.builder, true)
  assert.equal((await f.team()).delegate, false)
  denied(await f.delegate(existing), /lead/i)
  await changeLead(f, f.lead, true)
  checkout.resolve({ cwd: '/fixture/isolated', branch: 'codex/example' })
  denied(await pending, /active|lead/i)
  denied(await f.delegate(existing), /lead/i)
  assert.equal(f.p.workers.length, 2)
  assert.equal(f.starts.length, 1)
  // User authority stays independent of the grant to the model.
  const manual = await f.act('task', {
    worker: f.builder.id,
    parent,
    title: 'Manual verification',
    expectedParentAttempt: f.lead.run.key,
  })
  assert.equal(f.builder.run.task, manual)
})

test('a new lead replacing the current one revokes its imported final-line command for that turn', async (t) => {
  const f = fixture(t, { imported: true })
  await f.act('task', assignment)
  await f.act('worker', { name: 'Other lead', role: 'Reviewer', lead: true, expectedLeadId: f.lead.id })
  await changeLead(f, f.lead, true)
  assert.equal((await f.team()).newWorkerSlots, 0)
  f.lead.run.output =
    'RELAY_' + f.lead.run.key + ' ' + JSON.stringify({ tool: 'relay_delegate', arguments: existing })
  await f.finish(f.lead, 'completed')
  assert.equal(f.p.tasks[0].status, 'failed')
  assert.equal(f.p.tasks.length, 1)
  assert.equal(f.starts.length, 1)
})

test('an explicit demotion cannot be undone for a turn awaiting turn/start acknowledgement', async (t) => {
  const f = fixture(t)
  const accepted = Promise.withResolvers()
  const rpc = f.c.client.rpc
  f.c.client.rpc = (method, params) =>
    method === 'turn/start' && params.threadId === f.lead.codex ? accepted.promise : rpc(method, params)
  await f.act('task', assignment)
  assert.equal(f.lead.run.turn, undefined)
  assert.equal(f.db.load()[0].workers[0].run.leadGrant, true)
  await changeLead(f, f.lead, false)
  await changeLead(f, f.lead, true)
  accepted.resolve({ turn: { id: id() } })
  await flush()
  assert.equal((await f.team()).delegate, false)
  denied(await f.delegate(existing), /lead/i)
  assert.equal(f.p.tasks.length, 1)
})

test('a promotion before checkout finishes reaches the same dispatch and prompt', async (t) => {
  const f = fixture(t)
  await changeLead(f, f.lead, false)
  const gate = Promise.withResolvers()
  f.c.observeCheckout = () => gate.promise
  await f.act('task', assignment)
  assert.equal(f.starts.length, 0)
  await changeLead(f, f.lead, true)
  gate.resolve({ branch: 'main', dirty: false })
  await flush()
  assert.equal(JSON.parse(f.starts[0].additionalContext.relayActive.value).delegate, true)
  assert.equal((await f.team()).delegate, true)
  assert.equal((await f.delegate(existing)).success, true)
})

for (const manual of [true, false]) {
  test(
    'promoting a queued ' + (manual ? 'manual' : 'automatic') + ' subtask owner grants no new allowance',
    async (t) => {
      const f = fixture(t)
      const worker = f.builder.id
      await f.act('pauseWorker', { worker, paused: true, expectedRevision: 0 })
      const parent = await f.act('task', { ...assignment, delegation: manual ? off : { mode: 'existing' } })
      if (manual)
        await f.act('task', { worker, title: 'Verify', parent, expectedParentAttempt: f.lead.run.key })
      else assert.equal((await f.delegate(existing)).success, true)
      assert.equal(f.starts.length, 1)
      await changeLead(f, f.builder, true)
      await f.act('pauseWorker', { worker, paused: false, expectedRevision: 1 })
      const active = JSON.parse(f.starts[1].additionalContext.relayActive.value)
      assert.equal(active.delegate, false)
      const roster = f.c.agent(f.p, f.builder, 'relay_team', {})
      assert.equal(roster.delegate, false)
      assert.equal(roster.newWorkerSlots, 0)
      denied(await f.delegate(fresh, id(), f.builder), /lead|delegat/i)
      assert.equal(f.db.load()[0].tasks.length, 2)
      assert.equal(f.starts.length, 2)
    },
  )
}

test('an old roster cannot silently create a replacement or redirect to a reused name', async (t) => {
  const f = fixture(t)
  await f.act('task', { ...assignment, delegation: limited })
  await f.act('archive', { id: f.builder.id })
  denied(await f.delegate({ ...existing, role: 'Builder' }), /relay_team/)
  assert.equal(f.p.workers.length, 2)
  const replacement = await f.act('worker', { name: 'BUILDER', role: f.builder.role })
  denied(await f.delegate(existing), /relay_team/)
  assert.equal(f.starts.length, 1)
  const answer = f.c.client.answer
  f.c.client.answer = () => {
    throw new Error('Codex is offline')
  }
  assert.equal(await f.tool('relay_team'), undefined)
  f.c.client.answer = answer
  denied(await f.delegate(existing), /relay_team/)
  assert.equal((await f.team()).delegation.remaining, 1)
  const receipt = await f.delegate(existing, 'accepted')
  assert.equal(receipt.success, true)
  assert.equal(f.p.tasks[1].worker, replacement)
  await f.act('editWorker', { id: replacement, name: 'BUILDER', role: 'Writer' })
  assert.deepEqual(await f.delegate(existing, 'accepted'), receipt)
  assert.equal(f.p.tasks.length, 2)
})

test('a roster-only refresh confirms an edited recipient without repeating project memory', async (t) => {
  const f = fixture(t)
  const text = 'Use ISO dates'
  await f.act('note', { text, decision: true })
  await f.act('task', { ...assignment, delegation: limited })
  const context = groupText(f.starts[0].additionalContext)
  assert.match(context, /small tasks yourself unless asked to delegate/)
  assert.match(context, /this roster.*eligible idle peers.*relay_team if uncertain or stale/)
  assert.match(context, /independent relay_delegate calls to distinct existing peers.*Check each result/)
  assert.doesNotMatch(context, /Check relay_team before delegating/)
  assert.ok(context.includes(text))
  await f.act('editWorker', { id: f.builder.id, name: f.builder.name, role: 'Writer' })
  denied(await f.delegate(existing), /relay_team/)
  for (const args of [{ rosterOnly: 'true' }, { rosterOnly: false, extra: true }, []])
    denied(await f.tool('relay_team', args), /rosterOnly/)
  denied(await f.delegate(existing), /relay_team/)
  const read = async (args) => JSON.parse((await f.tool('relay_team', args)).contentItems[0].text)
  const roster = await read({ rosterOnly: true })
  assert.ok(!JSON.stringify(roster).includes(text))
  assert.equal(roster.team.find((w) => w.name === 'Builder').role, 'Writer')
  assert.equal(roster.delegation.remaining, 1)
  const receipt = await f.delegate(existing, 'once')
  assert.equal(receipt.success, true)
  assert.deepEqual(await f.delegate(existing, 'once'), receipt)
  assert.equal(f.p.tasks.length, 2)
  assert.equal(f.starts.length, 2)
  const { brief, findings, ...after } = await f.team()
  assert.deepEqual(brief.decisions, [text])
  assert.equal(findings[0].text, text)
  assert.equal(after.delegation.remaining, 0)
  assert.deepEqual(await read({ rosterOnly: true }), after)
  assert.deepEqual(await read({ rosterOnly: false }), { ...after, brief, findings })
})

test('team findings exclude both sides of an ambiguous ID even if one was withdrawn', async (t) => {
  const f = fixture(t)
  await f.act('task', assignment)
  const [a, b] = ['a', 'b'].map((id) => ({ id, text: 'Private ' + id, at: 1 }))
  f.p.notes = [
    a,
    { ...a, withdrawn: true },
    { ...b, decision: true },
    { ...b, text: 'Also private' },
    { id: 'valid', text: 'Only current text', at: 2, suggestedGuidance: 'Private rule' },
  ]
  const full = await f.team()
  assert.deepEqual(full.brief.decisions, [])
  assert.deepEqual(full.findings, [{ id: 'valid', text: 'Only current text', at: 2 }])
  assert.doesNotMatch(JSON.stringify(full), /private/i)
})

test('a ten-agent routing query keeps every assignment without repeating ten long decisions', async (t) => {
  const f = fixture(t)
  f.p.workerLimit = 10
  for (let i = 2; i < 10; i++) await f.act('worker', { name: 'Agent ' + i, role: 'Engineer' })
  f.p.notes = Array.from({ length: 10 }, (_, i) => ({
    id: 'decision-' + i,
    decision: true,
    text: ('Policy ' + i).padEnd(2000, '.'),
    at: 100 - i,
  }))
  for (const w of f.p.workers.slice(1)) {
    await f.act('pauseWorker', { worker: w.id, paused: true, expectedRevision: 0 })
    await f.act('task', { worker: w.id, title: 'Check ' + w.name, files: w.id + '.ts' })
  }
  await f.act('task', assignment)
  const full = await f.team()
  const compact = JSON.parse((await f.tool('relay_team', { rosterOnly: true })).contentItems[0].text)
  const { brief, findings, ...routing } = full
  assert.deepEqual(
    brief.decisions,
    f.p.notes.map((row) => row.text),
  )
  assert.equal(findings.length, 10)
  assert.deepEqual(compact, routing)
  assert.equal(compact.coordination.threads.length, 10)
  assert.deepEqual(
    compact.team.flatMap((w) => w.assignments.map((a) => a.id)).sort(),
    f.p.tasks.map((a) => a.id).sort(),
  )
  assert.equal(f.starts.length, 1)
  const bytes = (v) => Buffer.byteLength(JSON.stringify(v))
  assert.ok(bytes(full) - bytes(compact) >= 20000)
  t.diagnostic('Team response bytes ' + JSON.stringify({ full: bytes(full), rosterOnly: bytes(compact) }))
})

test('a newly occupied name cannot silently convert worker creation to assignment', async (t) => {
  const f = fixture(t)
  await f.act('task', assignment)
  await f.team()
  const other = await f.act('worker', { name: fresh.to, role: 'Other work' })
  denied(await f.delegate(fresh), /relay_team/)
  assert.equal(f.p.tasks.length, 1)
  await f.team()
  assert.equal((await f.delegate({ to: fresh.to, goal: fresh.goal })).success, true)
  assert.equal(f.p.tasks[1].worker, other)
})

test('role or checkout changes invalidate a pending delegation for both callers', async (t) => {
  const f = fixture(t)
  const parent = await f.act('task', assignment)
  const manual = { worker: f.builder.id, title: 'Manual', parent, expectedParentAttempt: f.lead.run.key }
  const key = () => recipientKey(f.p, f.builder)
  const first = key()
  await f.act('editWorker', { id: f.builder.id, name: f.builder.name, role: 'Writer' })
  await assert.rejects(f.act('task', { ...manual, expectedRecipient: first }), /agent changed/)
  denied(await f.delegate(existing), /relay_team/)
  await f.team()
  const second = key()
  f.builder.cwd = '/fixture/writing'
  f.builder.branch = 'writer'
  await assert.rejects(f.act('task', { ...manual, expectedRecipient: second }), /agent changed/)
  denied(await f.delegate(existing), /relay_team/)
  assert.equal(f.starts.length, 1)
  // Direct developer assignments still bypass the automatic opt-out.
  await f.act('editWorker', {
    id: f.builder.id,
    name: f.builder.name,
    role: 'Writer',
    receiveDelegation: false,
  })
  const child = await f.act('task', { ...manual, expectedRecipient: key() })
  assert.equal(f.builder.run.task, child)
})

test('a manual subtask chooses an exact worker ID even with duplicate display names', async (t) => {
  const f = fixture(t)
  const other = { ...f.builder, id: 'other', codex: 'other', chat: [] }
  f.p.workers.push(other)
  const parent = await f.act('task', assignment)
  const draft = { title: 'Manual', parent, expectedParentAttempt: f.lead.run.key }
  denied(await f.delegate(existing), /unambiguous/)
  await assert.rejects(f.act('task', { ...draft, worker: f.builder.name }), /by ID/)
  const child = await f.act('task', {
    ...draft,
    worker: other.id,
    expectedRecipient: recipientKey(f.p, other),
  })
  assert.equal(other.run.task, child)
  assert.ok(!f.builder.run)
})
