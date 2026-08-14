import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

function fixture(t, saved) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Requests', '/fixture', 'main')
  project.workerLimit = 5
  project.workers = ['A', 'B', 'C', 'D'].map((name) => ({
    name,
    id: name,
    codex: name,
    lead: name === 'A',
    chat: [],
  }))
  db.save(saved ?? project)
  const starts = []
  const replies = new Map()
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.answer = (key, result) => replies.set(key, { result })
  client.send = (packet) => replies.set(packet.id, packet)
  client.rpc = async (method, params) => {
    if (method === 'turn/interrupt') return client.interrupt?.promise
    if (method !== 'turn/start') return {}
    starts.push(params)
    return { turn: { id: id() } }
  }
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async () => {}
  const [p] = c.projects
  const worker = (name) => p.workers.find((w) => w.id === name)
  const act = async (type, data) => {
    const result = await c.action({ type, key: id(), project: p.id, ...data })
    await flush()
    return result
  }
  const assign = (worker, params) => act('task', { worker, title: 'Build ' + worker, ...params })
  const request = async (threadId, method, body, turnId = worker(threadId).run.turn) => {
    const key = id()
    client.emit('request', { id: key, method, params: { threadId, turnId, ...body } })
    await flush()
    return replies.get(key)
  }
  const tool = (threadId, tool, args, callId = id(), turnId) =>
    request(threadId, 'item/tool/call', { tool, arguments: args, callId }, turnId)
  const finish = async (threadId, status = 'completed') => {
    const w = worker(threadId)
    w.run.output = 'Result from ' + threadId
    client.emit('event', { method: 'turn/completed', params: { threadId, turn: { id: w.run.turn, status } } })
    await flush()
  }
  return { c, p, client, starts, worker, act, assign, request, tool, finish }
}

test('a stopping turn cannot replay cached calls, send orphan questions or create workers', async (t) => {
  const { c, p, client, starts, worker, act, assign, request, tool, finish } = fixture(t)
  const task = await assign('A')
  const turn = worker('A').run.turn
  const note = { text: 'Already recorded' }
  assert.equal((await tool('A', 'relay_note', note, 'prior')).result.success, true)
  const gate = (client.interrupt = Promise.withResolvers())
  const stopping = act('cancel', { id: task, expectedTurnId: turn })
  const question = { kind: 'question', to: 'B', text: 'Choose a route' }
  assert.ok((await tool('A', 'relay_send', question)).error)
  assert.ok((await tool('A', 'relay_note', note, 'prior')).error)
  assert.ok((await request('A', 'item/commandExecution/requestApproval', { command: 'example' })).error)
  gate.resolve({})
  await stopping
  // Even a successful interrupt RPC is only intent until the turn ends.
  assert.ok((await tool('A', 'relay_delegate', { to: 'Extra', goal: 'Do not start', role: 'Design' })).error)
  assert.throws(() => c.agent(p, worker('A'), 'relay_send', question), /stopping/)
  await finish('A', 'interrupted')
  assert.equal(p.tasks[0].status, 'cancelled')
  assert.equal(p.notes.length, 1)
  assert.equal(p.workers.length, 4)
  assert.deepEqual(p.messages, [])
  assert.deepEqual(p.issues, [])
  assert.deepEqual(
    starts.map((x) => x.threadId),
    ['A'],
  )
  await assign('A')
  assert.ok((await tool('A', 'relay_send', question, 'late', turn)).error)
  assert.deepEqual(p.messages, [])
  assert.deepEqual(
    starts.map((x) => x.threadId),
    ['A', 'A'],
  )
})

test('a late answer during interruption cannot wake a waiting assignment or discard its question', async (t) => {
  const { p, starts, act, assign, tool, finish } = fixture(t)
  await assign('A')
  const asking = await assign('B')
  await tool('B', 'relay_send', { kind: 'question', to: 'A', text: 'Which route?' })
  const [question] = p.messages
  await finish('B')
  await act('interrupt', { worker: 'A' })
  const reply = { kind: 'message', replyTo: question.id, to: 'B', text: 'Stale answer' }
  assert.ok((await tool('A', 'relay_send', reply)).error)
  await finish('A', 'interrupted')
  assert.equal(question.state, 'received')
  assert.equal(p.tasks[1].status, 'waiting')
  assert.equal(starts.length, 2)
  const [issue] = p.issues
  assert.equal(issue.message, question.id)
  assert.equal(issue.task, asking)
  await act('resolve', { id: issue.id, answer: 'Use /api' })
  assert.equal(question.state, 'acted')
  assert.equal(p.messages[0].resume, asking)
  assert.equal(p.messages[0].state, 'received')
  assert.deepEqual(
    starts.map((x) => x.threadId),
    ['A', 'B', 'B'],
  )
})

test('a rejected interrupt restores live calls, and a successful completion can still win cancellation', async (t) => {
  const { p, client, act, assign, tool, finish } = fixture(t)
  const task = await assign('A')
  const gate = (client.interrupt = Promise.withResolvers())
  const stopped = act('cancel', { id: task })
  const note = { text: 'Retain only on retry' }
  assert.ok((await tool('A', 'relay_note', note, 'retry')).error)
  gate.reject(new Error('Interrupt failed'))
  await assert.rejects(stopped, /Interrupt failed/)
  assert.equal((await tool('A', 'relay_note', note, 'retry')).result.success, true)
  assert.equal(p.notes.length, 1)
  delete client.interrupt
  await act('cancel', { id: task })
  await finish('A')
  assert.equal(p.tasks[0].status, 'completed')
  assert.equal(p.tasks[0].result, 'Result from A')
})

function checkCancelledReports(entries) {
  const context = groupText(entries)
  assert.match(context, /Cancelled by developer/)
  assert.match(context, /Do not repeat cancelled work/)
  assert.doesNotMatch(context, /Build B|Result from [BC]/)
  assert.deepEqual(JSON.parse(groupText(entries, 'relayResults')), [
    { id: 'R1', source: 'title', text: 'Build B', truncated: false },
    { id: 'R2', source: 'result', text: 'Result from C', truncated: false },
  ])
}

test('a failed child holds review until cancelled, then the lead sees its status and assignment', async (t) => {
  const { p, act, starts, assign, finish } = fixture(t)
  const parent = await assign('A')
  const child = await assign('B', { parent })
  await finish('A')
  await finish('B', 'failed')
  assert.equal(p.tasks[0].status, 'waiting')
  assert.equal(p.tasks[1].status, 'failed')
  assert.equal(starts.length, 2)
  await act('cancel', { id: child })
  assert.equal(starts.length, 3)
  const entries = starts[2].additionalContext
  const context = groupText(entries)
  assert.match(context, /"status":"cancelled"/)
  assert.match(context, /"status":"failed"/)
  assert.doesNotMatch(context, /Build B|Result from B|Turn stopped before completion/)
  assert.deepEqual(JSON.parse(groupText(entries, 'relayResults')), [
    { id: 'R1', source: 'title', text: 'Build B', truncated: false },
  ])
  await finish('A')
  assert.equal(p.tasks[0].status, 'completed')
})

test('after a child cancellation the lead still reviews remaining results before downstream work', async (t) => {
  const { p, starts, act, assign, finish } = fixture(t)
  const parent = await assign('A')
  const child = await assign('B', { parent })
  await assign('C', { parent })
  await finish('A')
  await act('cancel', { id: child })
  await finish('B', 'interrupted')
  assert.equal(p.tasks[0].status, 'waiting')
  const follow = await assign('D', { deps: [parent] })
  assert.equal(p.tasks.find((t) => t.id === follow).status, 'waiting')
  // The skipped report edge must not hide an explicit cancelled prerequisite.
  await assert.rejects(assign('D', { deps: [parent, child] }), /cancelled/)
  await assert.rejects(assign('D', { deps: [child, parent] }), /cancelled/)
  await finish('C')
  assert.equal(p.tasks[0].status, 'working')
  assert.deepEqual(
    starts.map((x) => x.threadId),
    ['A', 'B', 'C', 'A'],
  )
  checkCancelledReports(starts.at(-1).additionalContext)
  await finish('A')
  assert.equal(p.tasks[0].status, 'completed')
  assert.equal(p.tasks.find((t) => t.id === follow).status, 'working')
  await assign('B', { deps: [parent] })
  assert.deepEqual(
    starts.map((x) => x.threadId),
    ['A', 'B', 'C', 'A', 'D', 'B'],
  )
})

test('overlap Wait retains a delegated cancellation while waiting on the active file owner', async (t) => {
  const { p, act, starts, assign, finish } = fixture(t)
  const parent = await assign('A', { files: 'api.js' })
  const child = await assign('B', { parent })
  await finish('A')
  const other = await assign('C', { files: 'api.js' })
  await act('cancel', { id: child })
  await finish('B', 'interrupted')
  const [issue] = p.issues
  assert.equal(issue.kind, 'overlap')
  await act('resolve', { id: issue.id, answer: 'Wait' })
  const [lead] = p.tasks
  assert.deepEqual(lead.deps, [child, other])
  assert.equal(lead.status, 'waiting')
  await finish('C')
  assert.equal(lead.status, 'working')
  checkCancelledReports(starts.at(-1).additionalContext)
  await finish('A')
  assert.equal(lead.status, 'completed')
  assert.equal(starts.length, 4)
})

test('editing a review cannot trigger an early or duplicate review by dropping delegated work', async (t) => {
  const { p, act, starts, assign, finish } = fixture(t)
  const parent = await assign('A')
  const child = await assign('B', { parent })
  await finish('A')
  const edit = { id: parent, worker: 'A', title: 'Review the updated design' }
  await act('editTask', { ...edit, deps: [] })
  assert.deepEqual(p.tasks[0].deps, [child])
  assert.equal(p.tasks[0].status, 'waiting')
  assert.equal(starts.length, 2)
  await finish('B')
  await finish('A')
  assert.equal(p.tasks[0].status, 'completed')
  assert.equal(starts.length, 3)
  assert.doesNotMatch(groupText(starts[2].additionalContext), /Result from B/)
  assert.match(groupText(starts[2].additionalContext, 'relayResults'), /Result from B/)
})

function cancellationReview(project, task) {
  const issue = project.issues.find((i) => !i.closed && i.task === task && i.kind === 'dependency')
  return {
    id: issue.id,
    answer: 'Skip cancelled prerequisites',
    expectedAssignmentVersion: project.tasks.find((t) => t.id === task).assignmentVersion,
    cancelledPrerequisites: issue.cancelledPrerequisites,
  }
}

test('editing or skipping other cancelled work cannot silently remove a retained child code gate', async (t) => {
  const { c, p, act, starts, assign, finish } = fixture(t)
  const parent = await assign('A')
  const child = await assign('B', { parent })
  const other = await assign('C')
  await finish('A')
  const edit = { id: parent, worker: 'A', title: 'Review changes' }
  await act('editTask', { ...edit, deps: [child, other], codeDeps: [child] })
  await act('editTask', { ...edit, deps: [other], codeDeps: [] })
  const [lead] = p.tasks
  assert.deepEqual(lead.codeDeps, [child])
  await act('cancel', { id: child })
  await finish('B', 'interrupted')
  await act('cancel', { id: other })
  await finish('C', 'interrupted')
  const review = cancellationReview(c.snapshot().projects[0], parent)
  assert.deepEqual(review.cancelledPrerequisites, [other])
  await act('resolve', review)
  assert.deepEqual(lead.deps, [child])
  assert.deepEqual(lead.codeDeps, [child])
  assert.equal(lead.status, 'waiting')
  assert.match(lead.waitReason, /cannot provide a verified commit/)
  assert.equal(starts.length, 3)
  await act('editTask', { ...edit, deps: [child], codeDeps: [] })
  assert.deepEqual(lead.codeDeps, [])
  assert.equal(lead.status, 'working')
  await finish('A')
  assert.equal(lead.status, 'completed')
  assert.equal(starts.length, 4)
})

test('a cancelled report remains mandatory but cannot become a new code requirement', async (t) => {
  const { p, act, assign, finish } = fixture(t)
  const parent = await assign('A')
  const child = await assign('B', { parent })
  await finish('A')
  await act('pause', { paused: true })
  await act('cancel', { id: child })
  await finish('B', 'interrupted')
  const edit = { id: parent, worker: 'A', title: 'Review', deps: [child] }
  await assert.rejects(act('editTask', { ...edit, codeDeps: [child] }), /cannot provide code/)
  await act('editTask', { ...edit, deps: [] })
  assert.deepEqual(p.tasks[0].deps, [child])
  assert.deepEqual(p.tasks[0].codeDeps, [])
})

test('a planning task can provide a result but cannot supply code or allocate a worker to require its code', async (t) => {
  const { p, act, assign, tool } = fixture(t)
  await assign('A')
  const plan = await assign('A', { planOnly: true })
  const deps = [plan]
  await assert.rejects(assign('B', { deps, codeDeps: deps }), /read-only plan/)
  const consumer = await assign('B', { deps })
  const edit = { id: consumer, title: 'Review', worker: 'B', deps }
  await assert.rejects(act('editTask', { ...edit, codeDeps: deps }), /read-only plan/)
  const reply = await tool('A', 'relay_delegate', {
    to: 'New',
    role: 'QA',
    goal: 'Check',
    after: plan,
    requireCode: true,
  })
  assert.equal(reply.result.success, false)
  assert.equal(p.workers.length, 4)
  const task = p.tasks.find((x) => x.id === consumer)
  assert.equal(task.status, 'waiting')
  // Existing requirements from older builds need an explicit correction.
  task.codeDeps = [plan]
  await act('editTask', edit)
  assert.deepEqual(task.codeDeps, [plan])
  await act('editTask', { ...edit, codeDeps: [] })
  assert.deepEqual(task.codeDeps, [])
})

test('a reply queued for another assignment does not hide eligible steers or bypass exchange holds', async (t) => {
  const { p, client, worker, starts, act, assign, finish, tool } = fixture(t)
  const activeSteers = []
  const rpc = client.rpc
  client.rpc = (method, params) => {
    if (method === 'turn/steer') activeSteers.push(params)
    return rpc(method, params)
  }
  const original = await assign('A')
  await tool('A', 'relay_send', { to: 'B', kind: 'question', text: 'Which field?' })
  await finish('A', 'failed')
  await finish('B')
  const [reply] = p.messages
  await act('resolve', { id: p.issues[0].id, answer: 'Dismiss' })
  const current = await assign('A', { title: 'Other work' })
  await assign('C')
  const turn = worker('A').run.turn
  await act('resume', { id: original })
  await act('pause', { paused: true })
  for (let n = 1; n <= 7; n++)
    await tool('C', 'relay_send', { to: 'A', kind: 'message', text: 'Update ' + n })
  const held = p.messages[0]
  await act('message', { to: 'A', from: 'C', kind: 'message', text: 'User update' })
  await act('message', { to: 'A', kind: 'handoff', text: 'Next assignment', defer: true })
  const [deferred] = p.messages
  await act('pause', { paused: false })
  assert.equal(worker('A').run.task, current)
  assert.equal(reply.state, 'sent')
  assert.equal(held.state, 'sent')
  assert.equal(deferred.state, 'sent')
  assert.deepEqual(
    activeSteers.map((x) => x.input[0].text.split('\n').at(-1)),
    ['Update 1', 'Update 2', 'Update 3', 'Update 4', 'Update 5', 'Update 6', 'User update'],
  )
  assert.ok(activeSteers.every((x) => x.expectedTurnId === turn))
  await finish('A')
  assert.equal(worker('A').run.task, original)
  assert.equal(worker('A').run.delivery, reply.id)
  assert.equal(reply.state, 'received')
  assert.equal(deferred.state, 'received')
  assert.equal(held.state, 'sent')
  assert.match(starts.at(-1).input[0].text, /Result from B/)
  assert.equal(starts.length, 5)
})

for (const type of ['cancel', 'reassign']) {
  test('manual delegation cannot race a pending parent ' + type, async (t) => {
    const { p, starts, worker, client, act, assign, finish, tool } = fixture(t)
    const parent = await assign('A')
    const { key, turn } = worker('A').run
    const gate = (client.interrupt = Promise.withResolvers())
    const stopping = act(type, {
      id: parent,
      worker: type === 'reassign' ? 'B' : undefined,
      expectedTurnId: turn,
    })
    await flush()
    assert.ok(worker('A').run.stop)
    await assert.rejects(assign('B', { parent, expectedParentAttempt: key }), /lead’s turn/)
    gate.resolve({})
    await stopping
    // The RPC receipt alone does not settle which turn status wins.
    await assert.rejects(assign('B', { parent }), /lead’s turn/)
    assert.ok((await tool('A', 'relay_delegate', { to: 'B', goal: 'Too late' })).error)
    assert.equal(p.usage.roots['task:' + parent].total, 1)
    assert.deepEqual(
      starts.map((s) => s.threadId),
      ['A'],
    )
    await finish('A', 'interrupted')
    assert.equal(p.tasks.length, 1)
    assert.equal(p.tasks[0].worker, type === 'reassign' ? 'B' : 'A')
    assert.equal(p.tasks[0].status, type === 'reassign' ? 'working' : 'cancelled')
  })
}

test('a manual delegation binds to the reviewed attempt while a resumed lead can still delegate', async (t) => {
  const { p, starts, worker, act, assign, finish, tool } = fixture(t)
  const parent = await assign('A')
  const old = worker('A').run.key
  await finish('A', 'interrupted')
  await act('resume', { id: parent })
  const expectedParentAttempt = worker('A').run.key
  assert.notEqual(expectedParentAttempt, old)
  await assert.rejects(assign('B', { parent, expectedParentAttempt: old }), /lead’s turn/)
  await assert.rejects(assign('B', { expectedParentAttempt }), /lead’s turn/)
  assert.equal(p.tasks.length, 1)
  const child = { parent, expectedParentAttempt, key: id() }
  const assigned = await assign('B', child)
  assert.equal(await assign('B', child), assigned)
  assert.equal((await tool('A', 'relay_delegate', { to: 'C', goal: 'Check result' })).result.success, true)
  assert.deepEqual(
    p.tasks.slice(1).map((item) => item.parent),
    [parent, parent],
  )
  assert.deepEqual(
    starts.map((s) => s.threadId),
    ['A', 'A', 'B', 'C'],
  )
})

test('a connecting lead rejects a stale attempt and a finishing lead rejects even its own', async (t) => {
  const { c, p, starts, worker, assign, finish } = fixture(t)
  const before = Promise.withResolvers()
  c.observeCheckout = () => before.promise
  const parent = await assign('A')
  const expectedParentAttempt = worker('A').run.key
  assert.equal(worker('A').run.turn, undefined)
  await assert.rejects(assign('B', { parent, expectedParentAttempt: 'previous' }), /lead’s turn/)
  before.resolve({ branch: 'main', dirty: false })
  await flush()
  const after = Promise.withResolvers()
  c.observeCheckout = () => after.promise
  await finish('A')
  assert.equal(worker('A').run.finishing, true)
  await assert.rejects(assign('B', { parent, expectedParentAttempt }), /lead’s turn/)
  after.resolve({ branch: 'main', dirty: false })
  await flush()
  assert.equal(p.tasks[0].status, 'completed')
  assert.equal(p.tasks.length, 1)
  assert.equal(starts.length, 1)
})

test('a stale skip cannot remove later cancelled code prerequisites', async (t) => {
  const { c, p, starts, act, assign } = fixture(t)
  await act('pause', { paused: true })
  await act('pauseWorker', { worker: 'B', paused: true, expectedRevision: 0 })
  const notes = await assign('A', { title: 'Publish notes' })
  const code = []
  for (let n = 1; n <= 64; n++) code.push(await assign('B', { title: 'Implement module ' + n }))
  const next = await assign('C', { title: 'Verify API', deps: [notes, ...code], codeDeps: code })
  await act('cancel', { id: notes })
  await act('pause', { paused: false })
  const before = c.snapshot().projects[0]
  const seen = cancellationReview(before, next)
  assert.deepEqual(seen.cancelledPrerequisites, [notes])
  assert.match(before.issues[0].reason, /Publish notes/)
  assert.doesNotMatch(before.issues[0].reason, /Implement module/)

  // Another tab cancels the code while the first is reviewing only the notes.
  for (const id of code) await act('cancel', { id })
  await assert.rejects(act('resolve', seen), /changed/i)
  const consumer = p.tasks.find((task) => task.id === next)
  assert.equal(consumer.status, 'waiting')
  assert.deepEqual(consumer.codeDeps, code)
  assert.deepEqual(consumer.deps, [notes, ...code])
  assert.deepEqual(starts, [])

  // Same issue and consumer version, but a different list needs explicit consent.
  const after = c.snapshot().projects[0]
  assert.deepEqual(after.usage.roots, [])
  assert.match(after.issues[0].reason, /Implement module 2.*62 more/)
  const fresh = cancellationReview(after, next)
  assert.equal(fresh.id, seen.id)
  assert.equal(fresh.expectedAssignmentVersion, seen.expectedAssignmentVersion)
  assert.deepEqual(fresh.cancelledPrerequisites, [notes, ...code])
  await act('resolve', fresh)
  await assert.rejects(act('resolve', fresh), /already resolved/)
  const closed = c.store.load()[0].issues.find((i) => i.id === fresh.id)
  assert.equal(closed.closed, fresh.answer)
  assert.equal(closed.reason, after.issues[0].reason)
  assert.deepEqual(closed.cancelledPrerequisites, [notes, ...code])
  assert.deepEqual(consumer.deps, [])
  assert.deepEqual(consumer.codeDeps, [])
  assert.deepEqual(
    starts.map((s) => s.threadId),
    ['C'],
  )
  assert.equal(p.usage.roots['task:' + next].total, 1)
})

test('a saved legacy cancellation requires exact IDs and the current assignment before skipping', async (t) => {
  const seed = fixture(t)
  await seed.act('pause', { paused: true })
  await seed.act('pauseWorker', { worker: 'B', paused: true, expectedRevision: 0 })
  const first = await seed.assign('B')
  const second = await seed.assign('B')
  const live = await seed.assign('B')
  const deps = [first, second, live]
  const next = await seed.assign('C', { deps, codeDeps: deps })
  await seed.act('cancel', { id: first })
  await seed.act('cancel', { id: second })
  await seed.act('pause', { paused: false })
  const [legacy] = seed.p.issues
  delete legacy.cancelledPrerequisites
  legacy.reason = 'Outdated list'

  const { c, p, act, starts } = fixture(t, seed.p)
  const view = c.snapshot().projects[0]
  const review = cancellationReview(view, next)
  assert.equal(review.id, legacy.id)
  assert.match(view.issues[0].reason, /Build B/)
  assert.deepEqual(review.cancelledPrerequisites, [first, second])
  const { id, answer } = review
  await assert.rejects(act('resolve', { id, answer }), /changed/i)
  await assert.rejects(act('resolve', { ...review, expectedAssignmentVersion: undefined }), /changed/i)
  const wrongVersion = view.tasks.find((t) => t.id === first).assignmentVersion
  await assert.rejects(act('resolve', { ...review, expectedAssignmentVersion: wrongVersion }), /changed/i)
  for (const ids of [undefined, first, [], [first], [first, first], [first, live], deps]) {
    await assert.rejects(act('resolve', { ...review, cancelledPrerequisites: ids }), /changed/i)
  }
  const consumer = p.tasks.find((task) => task.id === next)
  assert.deepEqual(consumer.deps, deps)
  assert.deepEqual(consumer.codeDeps, deps)
  await act('resolve', review)
  assert.deepEqual(consumer.deps, [live])
  assert.deepEqual(consumer.codeDeps, [live])
  assert.equal(consumer.status, 'waiting')

  await act('cancel', { id: live })
  const latest = cancellationReview(c.snapshot().projects[0], next)
  assert.notEqual(latest.id, review.id)
  assert.deepEqual(latest.cancelledPrerequisites, [live])
  const cancel = { ...latest, answer: 'Cancel task' }
  await assert.rejects(
    act('resolve', { ...cancel, expectedAssignmentVersion: review.expectedAssignmentVersion }),
    /changed/i,
  )
  await act('resolve', cancel)
  assert.equal(consumer.status, 'cancelled')
  assert.deepEqual(starts, [])
  const history = c.snapshot().projects[0]
  assert.deepEqual(history.usage.roots, [])
  const previous = history.issues.find((i) => i.id === legacy.id)
  assert.equal(previous.reason, view.issues[0].reason)
  assert.deepEqual(previous.cancelledPrerequisites, [first, second])
})
