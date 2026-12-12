import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { answerScope, decisionGroups } from '../src/attention/decisions.mjs'
import { normalizePlan } from '../server/missions/index.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { recipientKey } from '../server/delegation-target.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

const assignment = { worker: 'lead', title: 'Review release', expected: 'Report findings' }
const ask = (to) => ({ to, goal: 'Check release', role: 'Reviewer' })
const profile = (id, name) => ({ id, name, role: name, codex: id, chat: [] })
const ambiguous = (api) => [profile('copy', 'aPi'), profile(api.id, 'Other')]

function fixture(t, { restored, paused, isolated } = {}) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Shortlist', '/fixture', 'main')
  project.workers = [
    { ...profile('lead', 'Lead'), lead: true },
    profile('endpoint', 'API'),
    profile('checks', 'QA'),
    profile('other', 'Ops'),
  ]
  db.save(restored ?? { ...project, paused, isolated, workerLimit: 8 })
  const starts = []
  const replies = new Map()
  const checkouts = []
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.answer = (key, result) => replies.set(key, result)
  client.rpc = async (method, params) => {
    if (method !== 'turn/start') return {}
    starts.push(params)
    return { turn: { id: id() } }
  }
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
    prepareWorktree: (_, name) => {
      checkouts.push(name)
      return { cwd: '/fixture/isolated', branch: 'temp' }
    },
  })
  c.bind = async (_, w) => {
    w.codex ??= w.id
  }
  const [p] = c.projects
  const [lead, api, qa, ops] = p.workers
  const draft = (workers = [api, qa], limit) => ({
    ...assignment,
    delegation: { mode: 'shortlist', recipients: workers.map((w) => w.id), ...(limit && { limit }) },
    expectedDelegates: workers.map((w) => recipientKey(p, w)),
  })
  async function act(type, data) {
    const result = await c.action({ type, project: p.id, key: id(), ...data })
    await flush()
    return result
  }
  async function tool(tool, args = {}, callId = id()) {
    const key = id()
    const w = p.workers.find((w) => w.lead)
    await c.onRequest({
      id: key,
      method: 'item/tool/call',
      params: { threadId: w.codex, turnId: w.run.turn, tool, arguments: args, callId },
    })
    await flush()
    return replies.get(key)
  }
  const team = async () => JSON.parse((await tool('relay_team')).contentItems[0].text)
  const delegate = (to, callId) => tool('relay_delegate', ask(to), callId)
  const view = () => c.snapshot().projects[0].tasks[0]
  return { act, api, c, checkouts, db, delegate, draft, lead, ops, p, qa, starts, team, tool, view }
}

function denied(result, reason) {
  assert.equal(result.success, false)
  assert.match(result.contentItems[0].text, reason)
}

test('both assignment writes require an exact reviewed list of unique, active, willing teammates', async (t) => {
  const { act, api, draft, lead, p, qa, view } = fixture(t, { paused: true })
  const id = await act('task', assignment)
  const expectedAssignmentVersion = view().assignmentVersion
  async function reject(fields) {
    const error = /delegation|shortlist|agent|recipient/i
    await assert.rejects(act('task', fields), error)
    await assert.rejects(act('editTask', { id, expectedAssignmentVersion, ...fields }), error)
  }
  const valid = draft()
  for (const fields of [
    draft([]),
    draft([api, api]),
    draft([lead]),
    draft([profile('missing', 'Missing')]),
    { ...valid, delegation: undefined },
    { ...valid, delegation: { mode: 'project' } },
    { ...valid, expectedDelegates: undefined },
    { ...valid, expectedDelegates: [...valid.expectedDelegates, recipientKey(p, lead)] },
    { ...valid, expectedDelegates: valid.expectedDelegates.slice().reverse() },
    { ...valid, delegation: { mode: 'shortlist' } },
    { ...valid, delegation: { ...valid.delegation, limit: 0 } },
    { ...valid, delegation: { ...valid.delegation, recipients: 'endpoint' } },
    { ...valid, delegation: { ...valid.delegation, eligible: ['other'] } },
    { ...valid, delegation: { mode: 'project', recipients: [qa.id] } },
  ])
    await reject(fields)
  for (const other of ambiguous(api)) {
    p.workers.push(other)
    await reject(valid)
    p.workers.pop()
  }
  await act('editWorker', { id: api.id, name: api.name, role: 'Writer' })
  await reject(valid)
  const updated = draft()
  await act('editWorker', { id: api.id, name: api.name, role: 'Writer', receiveDelegation: false })
  await reject(updated)
  await act('archive', { id: qa.id })
  await reject(draft([qa]))
  assert.equal(p.tasks.length, 1)
  assert.equal(view().assignmentVersion, expectedAssignmentVersion)
})

test('50 UUIDs fit the turn context without dropping recipients or exceeding the active marker budget', async (t) => {
  const { act, draft, p, starts, team } = fixture(t)
  const workers = Array.from({ length: 51 }, (_, i) => profile(id(), 'Agent ' + i))
  p.workers.push(...workers)
  await assert.rejects(act('task', draft(workers)), /delegation|shortlist|50/i)
  const fields = draft(workers.slice(0, 50))
  await act('task', fields)
  const entries = starts[0].additionalContext
  assert.ok(Buffer.byteLength(entries.relayActive.value) <= 3600)
  const marker = JSON.parse(entries.relayActive.value)
  assert.equal(marker.delegate, true)
  assert.deepEqual(marker.delegation, { mode: 'shortlist', selected: 50, available: 50 })
  const context = groupText(entries)
  assert.match(context, /shortlist/i)
  const roster = await team()
  assert.deepEqual(roster.delegation.eligible, fields.delegation.recipients)
  assert.ok(context.includes(JSON.stringify(roster.team)))
})

test('an edit to IDs alone invalidates stale drafts, while reassignment retains the list', async (t) => {
  const { act, api, db, delegate, draft, ops, qa, view } = fixture(t, { paused: true })
  const id = await act('task', draft([api]))
  const first = view().assignmentVersion
  const revised = draft([qa])
  await act('editTask', { id, ...revised, expectedAssignmentVersion: first })
  const current = view().assignmentVersion
  assert.notEqual(current, first)
  const stale = { id, ...draft(), expectedAssignmentVersion: first }
  await assert.rejects(act('editTask', stale), /assignment changed/)
  await act('editTask', { id, ...assignment, expectedAssignmentVersion: current })
  await act('editWorker', { id: ops.id, name: ops.name, role: ops.role, lead: true, expectedLeadId: 'lead' })
  await act('reassign', { id, worker: ops.id })
  assert.deepEqual(db.load()[0].tasks[0].delegation, revised.delegation)
  await act('pause', { paused: false })
  denied(await delegate('API'), /shortlist/i)
  assert.equal((await delegate('qA')).success, true)
})

test('only listed IDs accept automatic work, while messaging and manual subtasks retain the whole team', async (t) => {
  const f = fixture(t, { isolated: true })
  const { act, api, checkouts, delegate, draft, lead, ops, p, qa, team, tool } = f
  const parent = await act('task', draft([api, qa], 2))
  const roster = await team()
  assert.equal(roster.newWorkerSlots, 0)
  assert.equal(roster.delegate, true)
  assert.deepEqual(
    roster.team.map((w) => w.id),
    [lead.id, api.id, qa.id, ops.id],
  )
  assert.deepEqual(
    roster.team.map((w) => w.canDelegateTo),
    [false, true, true, false],
  )
  denied(await delegate('oPS'), /shortlist/i)
  denied(await delegate('New agent'), /existing workers|shortlist/i)
  assert.deepEqual(checkouts, [])
  assert.equal(p.workers.length, 4)
  assert.equal(p.tasks.length, 1)
  const message = { to: 'Ops', kind: 'message', text: 'Release API is stable', defer: true }
  assert.equal((await tool('relay_send', message)).success, true)
  assert.equal(p.messages[0].to, ops.id)
  await act('task', { parent, expectedParentAttempt: lead.run.key, worker: ops.id, title: 'Manual check' })
  assert.equal(p.tasks[1].delegatedByLead, false)
  assert.equal((await delegate('aPi')).success, true)
  assert.equal((await delegate('QA')).success, true)
  const children = p.tasks.slice(2).map((task) => task.worker)
  assert.deepEqual(children, [api.id, qa.id])
  assert.equal((await team()).delegation.remaining, 0)
})

test('live opt-outs and a recycled name leave no eligible targets even after refreshing relay_team', async (t) => {
  const { act, api, delegate, draft, p, qa, team } = fixture(t)
  const fields = draft()
  await act('task', fields)
  for (const other of ambiguous(api)) {
    p.workers.push(other)
    assert.deepEqual((await team()).delegation.eligible, [qa.id])
    denied(await delegate('API'), /unambiguous|shortlist/i)
    p.workers.pop()
  }
  await team()
  await act('editWorker', { id: api.id, name: api.name, role: api.role, receiveDelegation: false })
  denied(await delegate('API'), /accept|shortlist/i)
  assert.deepEqual((await team()).delegation.eligible, [qa.id])
  await act('archive', { id: qa.id })
  await act('worker', { name: 'qa', role: 'Replacement' })
  const roster = await team()
  assert.deepEqual(roster.delegation, { ...fields.delegation, eligible: [] })
  assert.equal(roster.delegate, false)
  assert.equal(roster.newWorkerSlots, 0)
  denied(await delegate('QA'), /shortlist/i)
  denied(await delegate('New'), /shortlist|existing workers/i)
  assert.equal(p.tasks.length, 1)
})

test('durable receipts and the lifetime cap survive restart without granting a broader retry', async (t) => {
  const f = fixture(t)
  const fields = f.draft([f.api, f.qa], 1)
  const id = await f.act('task', fields)
  const receipt = await f.delegate('QA', 'first')
  assert.equal(receipt.success, true)
  await f.c.finish(f.p, f.qa, { id: f.qa.run.turn, status: 'failed' })
  await flush()
  const next = fixture(t, { restored: f.db.load()[0] })
  await next.act('resume', { id })
  assert.deepEqual(next.view().delegation, fields.delegation)
  assert.equal(next.view().expectedDelegates, undefined)
  assert.deepEqual(await next.delegate('QA', 'first'), receipt)
  denied(await next.delegate('Ops', 'first'), /different work/)
  denied(await next.delegate('API'), /lifetime/)
  const roster = await next.team()
  assert.equal(roster.delegate, false)
  assert.ok(roster.team.every((w) => w.canDelegateTo === false))
  assert.equal(next.p.tasks.length, 2)
  assert.equal(next.starts.length, 1)
})

test('an imported final-line command cannot bypass the shortlist', async (t) => {
  const { act, c, draft, lead, p, starts } = fixture(t)
  lead.imported = true
  await act('task', draft())
  const action = { tool: 'relay_delegate', arguments: ask('Ops') }
  lead.run.output = 'RELAY_' + lead.run.key + ' ' + JSON.stringify(action)
  await c.finish(p, lead, { id: lead.run.turn, status: 'completed' })
  await flush()
  assert.equal(p.tasks[0].status, 'failed')
  assert.equal(p.tasks.length, 1)
  assert.equal(starts.length, 1)
})

test('a queued shortlist with no eligible IDs after restart never falls back to project rules', async (t) => {
  const f = fixture(t, { paused: true })
  await f.act('task', f.draft([f.qa]))
  await f.act('archive', { id: f.qa.id })
  const [saved] = f.db.load()
  const next = fixture(t, { restored: saved })
  await next.act('pause', { paused: false })
  const entries = next.starts[0].additionalContext
  const marker = JSON.parse(entries.relayActive.value)
  assert.equal(marker.delegate, false)
  assert.deepEqual(marker.delegation, { mode: 'shortlist', selected: 1, available: 0 })
  assert.doesNotMatch(groupText(entries), /create up to/)
  denied(await next.delegate('API'), /shortlist/i)
  assert.equal(next.p.tasks.length, 1)

  // Invalid saved data must also fail closed, even when a live ID is present.
  saved.tasks[0].delegation.recipients = [f.api.id, null]
  const invalid = fixture(t, { restored: saved })
  await invalid.act('pause', { paused: false })
  assert.equal((await invalid.team()).delegate, false)
  denied(await invalid.delegate('API'), /disabled|shortlist/i)
  assert.equal(invalid.p.tasks.length, 1)
})

test('a buffered delegation checks the live selection after turn/start acknowledgment', async (t) => {
  const f = fixture(t)
  const started = Promise.withResolvers()
  const rpc = f.c.client.rpc
  f.c.client.rpc = (method, params) =>
    method === 'turn/start' && params.threadId === f.lead.codex ? started.promise : rpc(method, params)
  await f.act('task', f.draft())
  const turn = { id: id() }
  let reply
  f.c.client.answer = (_, result) => {
    reply = result
  }
  const params = {
    threadId: f.lead.codex,
    turnId: turn.id,
    tool: 'relay_delegate',
    arguments: ask('API'),
    callId: id(),
  }
  f.c.client.emit('request', { method: 'item/tool/call', id: id(), params })
  assert.equal(reply, undefined)
  await f.act('editWorker', { id: f.api.id, name: 'API', role: 'API', receiveDelegation: false })
  started.resolve({ turn })
  await flush()
  denied(reply, /accept|shortlist/i)
  assert.equal(f.db.load()[0].tasks.length, 1)
})

test('a retry confirms only the exact reviewed shortlist even after restart', async (t) => {
  const f = fixture(t, { paused: true })
  const old = await f.act('task', assignment)
  const key = id()
  const first = { ...f.draft([f.api]), key }
  await f.act('task', first)
  const saved = f.db.load()[0]
  const next = fixture(t, { restored: saved })
  assert.equal(await next.act('task', first), key)
  for (const fields of [
    { ...first, key: old },
    { ...f.draft([f.qa]), key },
    { ...assignment, key },
  ])
    await assert.rejects(next.act('task', fields), /request key/)
  const current = next.c.snapshot().projects[0].tasks.find((row) => row.id === key)
  const edit = {
    ...f.draft([f.qa]),
    id: key,
    key: id(),
    expectedAssignmentVersion: current.assignmentVersion,
  }
  await next.act('editTask', edit)
  assert.equal(await next.act('editTask', edit), key)
  await assert.rejects(next.act('editTask', { ...edit, ...f.draft() }), /request key/)
  assert.equal(next.p.tasks.length, 2)
  assert.deepEqual(next.p.tasks[1].delegation, edit.delegation)
  assert.equal(next.p.events.filter((e) => e.kind === 'task').length, 3)
})

test('chat, result sharing, resume and mission steps cannot silently drop a requested shortlist', async (t) => {
  const { act, draft, p } = fixture(t, { paused: true })
  const id = await act('task', assignment)
  for (const type of ['chat', 'sendResult', 'resume', 'reassign'])
    await assert.rejects(act(type, { id, ...draft(), text: 'Review' }), /delegation/)
  assert.throws(
    () => normalizePlan({ goal: 'Review', steps: [{ id: 'a', deps: [], ...draft() }] }),
    /delegation/,
  )
  assert.equal(p.tasks.length, 1)
})

test('changing just one selected ID invalidates the assignment and its single and grouped answers', async (t) => {
  const { act, c, draft, api, qa, p } = fixture(t, { paused: true })
  await act('task', draft([api]))
  await act('task', { worker: 'other', title: 'Second review' })
  for (const task of p.tasks) {
    task.status = 'blocked'
    p.issues.push({ id: id(), kind: 'question', title: 'Continue?', worker: task.worker, task: task.id })
  }
  const group = () => answerScope(decisionGroups([p])[0])
  const before = group()
  assert.ok(before)
  const view = () => c.snapshot().projects[0]
  const [first, second] = view().issues
  const version = view().tasks[0].assignmentVersion
  assert.ok(first.answerVersion && second.answerVersion)
  p.tasks[0].delegation.recipients[0] = qa.id
  assert.notEqual(view().tasks[0].assignmentVersion, version)
  assert.notEqual(group(), before)
  assert.notEqual(view().issues[0].answerVersion, first.answerVersion)
  assert.equal(view().issues[1].answerVersion, second.answerVersion)
})
