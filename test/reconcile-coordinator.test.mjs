import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { newTask } from '../server/assignments.mjs'
import { saveDispatch } from '../server/turn-write.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { handoffProof } from '../server/handoffs.mjs'
import { withMoveNote } from '../server/move-note.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

// Destination record after a reviewed cross-project send. No source project
// needs to remain open for the receiving worker to dispatch or recover.
function destinationResult(resultFilter, resultBrief) {
  return {
    evidence: { kind: 'result', text: 'Catalog updates', edited: false },
    handoff: {
      source: {
        project: id(),
        task: id(),
        worker: id(),
        attempt: id(),
        version: 'a'.repeat(32),
        digest: 'b'.repeat(64),
        start: 0,
        end: 15,
      },
      to: 'June',
      intent: (resultFilter ?? resultBrief).intent,
    },
    resultFilter,
    resultBrief,
  }
}

// Dispatch a real assignment and retain the exact input Codex received.
// The transport can later report completion even though Relay lost the turn.
async function interrupted(
  t,
  { restart = true, review = false, moveNote, deferred, resultFilter, resultBrief, extra } = {},
) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Recovery', temporaryRepository(t), 'main')
  seed.workers.push({ id: 'June', name: 'June', role: 'Engineer', skin: 0, chat: [] })
  if (moveNote) seed.workers.push({ id: 'Ada', name: 'Ada', role: 'Writer', skin: 1, chat: [] })
  const title = 'Review catalog links'
  if (resultFilter || resultBrief) {
    seed.paused = true
    if (resultBrief?.confirmedBrief) seed.briefRevision = resultBrief.confirmedBrief.revision
    seed.tasks.push({
      ...newTask(seed, seed.workers[0], { title, review }),
      ...destinationResult(resultFilter, resultBrief),
    })
  }
  db.save(seed)
  const checkout = { branch: 'main', revision: 'a'.repeat(40), dirty: false }
  const final = { id: id(), type: 'agentMessage', phase: 'final_answer', text: 'Summary\n\nChecked 🧭.' }
  const turn = id()
  const thread = id()
  const source = id()
  const threads = moveNote ? [source, thread] : [thread]
  const starts = threads.length
  const calls = []
  const hooks = {}
  let c, input, startedAt
  async function rpc(method, params) {
    calls.push(method)
    if (method === 'thread/start') return { thread: { id: threads.shift() } }
    if (params.threadId === source) {
      if (method === 'turn/start') return { turn: { id: id() } }
      assert.equal(method, 'thread/name/set')
      return {}
    }
    assert.equal(params.threadId, thread)
    if (method === 'turn/start') {
      startedAt = Math.floor(Date.now() / 1000)
      input = { type: 'userMessage', id: id(), clientId: params.clientUserMessageId, content: params.input }
      return { turn: { id: turn } }
    }
    if (method === 'thread/name/set') return {}
    if (method === 'thread/read') return { thread: { id: thread, cwd: seed.cwd, status: { type: 'idle' } } }
    if (method === 'thread/turns/list')
      return { data: [{ id: turn, startedAt, status: 'completed', error: null }], nextCursor: null }
    assert.equal(method, 'thread/items/list')
    assert.equal(params.turnId, turn)
    await hooks.onItems?.()
    const data = [final, input].map((item) => ({ turnId: turn, item: structuredClone(item) }))
    return { data, nextCursor: null }
  }
  function connect() {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true, rpc })
    client.history = async (threadId) => {
      assert.equal(threadId, thread)
      return [{ id: turn, startedAt, status: 'completed', items: structuredClone([input, final]) }]
    }
    client.answer = () => calls.push('answer')
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ ...checkout }) })
    client.emit('ready')
  }
  connect()
  const act = (type, fields) => c.action({ type, project: seed.id, key: id(), ...fields })
  const task =
    resultFilter || resultBrief
      ? seed.tasks[0].id
      : await act('task', { title, worker: moveNote ? 'Ada' : 'June', review })
  if (resultFilter || resultBrief) {
    for (const key of resultFilter?.onlyDeferred ?? []) {
      await act('message', { key, to: 'June', kind: 'message', defer: true, text: 'Dismissed finding' })
      await act('dismissDeferred', { id: key })
    }
    await act('pause', { paused: false })
  }
  await flush()
  if (moveNote) {
    const [p] = c.projects
    const ada = p.workers[1]
    await c.finish(p, ada, { id: ada.run.turn, status: 'failed' })
    if (deferred) await act('message', { to: 'June', kind: 'message', defer: true, text: deferred })
    if (moveNote.onlyDeferred) {
      await act('pause', { paused: true })
      for (const key of moveNote.onlyDeferred)
        await act('message', { key, to: 'June', kind: 'message', defer: true, text: 'Withdrawn note' })
    }
    const [view] = c.snapshot().projects
    const [failed] = view.tasks
    await act('reassign', {
      id: task,
      worker: 'June',
      expectedOwner: view.workers[0].missionVersion,
      expectedWorker: failed.worker,
      expectedAssignmentVersion: failed.assignmentVersion,
      expectedStatus: failed.status,
      expectedTurnId: null,
      moveNote: { ...moveNote, attempt: failed.attempts[0].id },
    })
    // An ordinary interrupted turn can be inspected when the selected
    // messages were dismissed before the recipient started.
    if (moveNote.onlyDeferred) {
      for (const key of moveNote.onlyDeferred) await act('dismissDeferred', { id: key })
      await act('pause', { paused: false })
    }
    await flush()
  }
  assert.equal(c.projects[0].workers[0].run?.turn, turn)
  assert.equal(c.projects[0].usage.roots['task:' + task].total, starts)
  // Exercise the exact dispatched input, including any reviewed move note.
  c.route({ method: 'item/completed', params: { threadId: thread, turnId: turn, item: input } })
  if (extra) c.route({ method: 'item/started', params: { threadId: thread, turnId: turn, item: extra } })
  if (restart) connect()
  else {
    c.client.online = false
    c.client.emit('offline', 'Disconnected')
    c.client.online = true
    c.client.emit('ready')
  }
  const target = () => ({
    worker: 'June',
    task,
    attempt: input.clientId,
    turn,
    expectedAssignmentVersion: c.snapshot().projects[0].tasks[0].assignmentVersion,
  })
  const scope = target()
  assert.equal(c.projects[0].tasks[0].status, 'interrupted')
  assert.equal(c.projects[0].issues[0].kind, 'interrupted')
  t.after(() => {
    const writes = calls.filter((m) => !['thread/read', 'thread/turns/list', 'thread/items/list'].includes(m))
    const dispatch = ['thread/start', 'turn/start', 'thread/name/set']
    assert.deepEqual(writes, moveNote ? [...dispatch, ...dispatch] : dispatch)
    assert.equal(c.projects[0].usage.roots['task:' + task].total, starts)
  })
  return {
    db,
    connect,
    act,
    calls,
    checkout,
    final,
    input,
    hooks,
    thread,
    target,
    scope,
    preview: () => act('reviewRecovery', scope),
    commit: (review, extra) => act('recoverResult', { ...scope, review, ...extra }),
    get coordinator() {
      return c
    },
    get p() {
      return c.projects[0]
    },
  }
}

test('an ordinary interrupted assignment cannot lose conflicting evidence on restart', async (t) => {
  for (const extra of [
    { id: id(), type: 'userMessage', content: [{ type: 'text', text: 'PRIVATE_INPUT' }] },
    { id: id(), type: 'commandExecution', status: 'inProgress', command: 'true' },
  ]) {
    const f = await interrupted(t, { extra })
    const before = f.calls.length
    const preview = await f.preview()
    assert.equal(preview.eligible, false)
    assert.equal(preview.reply, undefined)
    assert.equal(f.calls.length, before)
    assert.doesNotMatch(JSON.stringify({ project: f.p, preview }), /PRIVATE_INPUT/)
    assert.equal(f.p.tasks[0].status, 'interrupted')
  }
})

test('Check turn recovers an interrupted reassignment only with the exact dispatched continuation note', async (t) => {
  const moveNote = { completed: 'Updated the catalog.', remaining: 'Check the links.' }
  const f = await interrupted(t, { moveNote })
  const [task] = f.p.tasks
  const [source, attempt] = task.attempts
  const local = f.p.workers[0].chat.find((row) => row.id === attempt.id)
  const [remote] = f.input.content
  const prompt = withMoveNote(task.title, moveNote)
  assert.equal(task.moveNote, undefined)
  assert.deepEqual(attempt.moveNote, {
    attempt: source.id,
    worker: 'June',
    ...moveNote,
    atMove: { revision: 1, decisions: [] },
  })
  assert.equal(local.text, prompt)
  assert.equal(remote.text, prompt)
  const { worker, attempt: key } = f.scope
  const check = await f.act('readRecovery', { task: task.id, worker, attempt: key })
  assert.equal(check.state, 'completed')
  assert.equal(check.reply, f.final.text)

  const before = f.db.load()
  const changed = { ...attempt.moveNote, remaining: 'Publish now.' }
  const prompts = [task.title, withMoveNote(task.title, changed)]
  for (const [row, field, variants, reason] of [
    [local, 'text', prompts, /conversation/],
    [remote, 'text', prompts, /original input/],
    [attempt, 'moveNote', [undefined, changed], /original input/],
  ]) {
    const original = row[field]
    for (const value of variants) {
      const report = await f.preview()
      assert.ok(report.eligible, report.reason)
      row[field] = value
      const mismatch = await f.preview()
      assert.equal(mismatch.eligible, false)
      assert.match(mismatch.reason, reason)
      await assert.rejects(f.commit(report.review))
      assert.deepEqual(f.db.load(), before)
      row[field] = original
    }
  }
  const report = await f.preview()
  assert.ok(report.eligible, report.reason)
  const issue = await f.commit(report.review)
  assert.equal(f.p.issues.find((i) => i.id === issue).kind, 'review')
  assert.equal(task.result, f.final.text)
  assert.equal(task.status, 'blocked')
  assert.equal(task.attempts.at(-1).recoveredItem, f.final.id)
})

test('inspect after restart, recover for review and retry the receipt without accepting or repeating the turn', async (t) => {
  const f = await interrupted(t)
  const before = structuredClone(f.p)
  const persisted = f.db.load()
  const pump = t.mock.method(f.coordinator, 'pump')
  // Check turn is informational and can truncate. Only the reviewed full
  // answer may become the original task's result.
  f.final.text = 'x'.repeat(2500) + f.final.text
  const check = await f.act('readRecovery', {
    task: f.scope.task,
    worker: f.scope.worker,
    attempt: f.scope.attempt,
  })
  assert.equal(check.state, 'completed')
  assert.ok(check.truncated && check.reply.length < f.final.text.length)
  const report = await f.preview()
  assert.equal(report.eligible, true, report.reason)
  for (const key of ['worker', 'task', 'attempt', 'turn']) assert.equal(report[key], f.scope[key])
  assert.equal(report.thread, f.thread)
  assert.equal(report.item, f.final.id)
  assert.equal(report.reply, f.final.text)
  assert.equal(report.expiresAt - report.checkedAt, 300_000)
  assert.deepEqual(report.checkout, f.checkout)
  assert.deepEqual(f.p, before)
  assert.deepEqual(f.db.load(), persisted)

  const key = id()
  const issue = await f.commit(report.review, { key })
  assert.ok(issue)
  await flush()
  assert.equal(pump.mock.callCount(), 0)
  assert.deepEqual(f.p.usage, before.usage)
  assert.equal(f.calls.filter((m) => m === 'thread/items/list').length, 3)
  const reads = f.calls.length
  f.connect()
  assert.equal(await f.commit(report.review, { key }), issue)
  assert.equal(await f.commit(report.review, { key: id() }), issue)
  await assert.rejects(f.commit(report.review, { key, task: id() }))
  await assert.rejects(f.commit(id(), { key }))
  assert.equal(f.calls.length, reads)
  const [task] = f.p.tasks
  const [pending, hold] = f.p.issues
  assert.ok(hold.closed)
  assert.equal(hold.recoveredReview, issue)
  assert.equal(pending.id, issue)
  assert.equal(pending.kind, 'review')
  assert.equal(pending.task, task.id)
  assert.equal(pending.result, f.final.text)
  assert.ok(!pending.closed && !pending.acceptance)
  assert.equal(task.review, false)
  assert.equal(task.status, 'blocked')
  assert.equal(task.result, f.final.text)
  assert.equal(task.attempts.length, 1)
  const [attempt] = task.attempts
  assert.equal(attempt.id, f.scope.attempt)
  assert.equal(attempt.turn, f.scope.turn)
  assert.equal(attempt.status, 'completed')
  assert.equal(attempt.recoveredItem, report.item)
  assert.equal(attempt.endedAt, before.tasks[0].attempts[0].endedAt)
  assert.deepEqual(attempt.after, before.tasks[0].attempts[0].after)
  const replies = f.p.workers[0].chat.filter((m) => m.id === f.final.id)
  assert.equal(replies.length, 1)
  assert.equal(replies[0].completedReply, true)
  assert.equal(replies[0].text, f.final.text)
  await assert.rejects(f.act('resume', { id: task.id, expectedAttemptId: attempt.id }))

  await f.act('resolve', { id: issue, answer: 'Accept result' })
  assert.equal(task.status, 'completed')
  assert.equal(pending.acceptance.attempt, attempt.id)
  assert.equal(pending.acceptance.revision, undefined)
  assert.ok(handoffProof(task).reason)
})

test('two confirmations after reconnect and chat sync open one review without duplicating the reply', async (t) => {
  const f = await interrupted(t, { restart: false, review: true })
  await f.act('sync', { id: f.scope.worker })
  assert.ok(f.p.workers[0].chat.some((m) => m.id === f.final.id && m.completedReply))
  assert.equal(f.p.tasks[0].status, 'interrupted')
  const a = await f.preview()
  const b = await f.preview()
  assert.ok(a.eligible && b.eligible)
  const results = await Promise.allSettled([f.commit(a.review), f.commit(b.review)])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(f.p.issues.filter((i) => !i.closed && i.kind === 'review').length, 1)
  assert.equal(f.p.tasks[0].review, true)
  assert.equal(f.p.tasks[0].status, 'blocked')
  assert.equal(f.p.workers[0].chat.filter((m) => m.id === f.final.id).length, 1)
})

test('an edit during the provider read invalidates recovery even with the new assignment version', async (t) => {
  const f = await interrupted(t)
  const { review } = await f.preview()
  f.hooks.onItems = async () => {
    delete f.hooks.onItems
    const { id, worker, title, expected } = f.p.tasks[0]
    await f.act('editTask', { id, worker, title, expected, context: 'A different scope' })
  }
  await assert.rejects(f.commit(review))
  assert.notEqual(f.target().expectedAssignmentVersion, f.scope.expectedAssignmentVersion)
  const retry = await f.act('reviewRecovery', f.target())
  assert.equal(retry.eligible, false)
  assert.ok(retry.reason)
  assert.equal(f.p.tasks[0].status, 'interrupted')
  assert.equal(f.p.tasks[0].result, undefined)
  assert.ok(!f.p.issues[0].closed)
})

test('a changed final answer, checkout or caller-supplied result cannot replace reviewed evidence', async (t) => {
  const f = await interrupted(t)
  const report = await f.preview()
  assert.ok(report.eligible)
  const before = structuredClone(f.p)
  await assert.rejects(f.commit(report.review, { reply: 'Invented answer' }))
  f.final.text += ' A later change.'
  await assert.rejects(f.commit(report.review))
  f.final.text = report.reply
  const fresh = await f.preview()
  assert.ok(fresh.eligible)
  f.checkout.revision = 'b'.repeat(40)
  await assert.rejects(f.commit(fresh.review))
  assert.deepEqual(f.p, before)
})

test('failed persistence leaves the original interruption and permits a clean retry', async (t) => {
  const f = await interrupted(t)
  const report = await f.preview()
  assert.ok(report.eligible)
  const before = structuredClone(f.p)
  const persisted = f.db.load()
  const events = f.db.history(f.p)
  const save = f.db.save
  f.db.save = () => {
    f.db.save = save
    throw new Error('Synthetic write failure')
  }
  const key = id()
  await assert.rejects(f.commit(report.review, { key }))
  assert.equal(f.db.save, save)
  assert.deepEqual(f.p, before)
  assert.deepEqual(f.db.load(), persisted)
  assert.deepEqual(f.db.history(f.p), events)
  const retry = await f.preview()
  assert.ok(retry.eligible)
  assert.ok(await f.commit(retry.review, { key }))
  assert.equal(f.p.tasks[0].status, 'blocked')
})

test('legacy interrupted work stays readable without acquiring permission to recover', async (t) => {
  const f = await interrupted(t)
  const { worker, task, attempt } = f.scope
  delete f.p.tasks[0].attempts[0].recovery
  const before = structuredClone(f.p)
  const report = await f.act('readRecovery', { worker, task, attempt })
  assert.equal(report.reply, f.final.text)
  const reads = f.calls.length
  const unsupported = await f.preview()
  assert.deepEqual(Object.keys(unsupported).sort(), ['eligible', 'reason'])
  assert.equal(unsupported.eligible, false)
  assert.match(unsupported.reason, /binding/)
  await assert.rejects(f.act('reviewRecovery', { ...f.scope, thread: f.thread }))
  await assert.rejects(f.commit(id()))
  assert.equal(f.calls.length, reads)
  assert.deepEqual(f.p, before)
})

function expectedHold(f, messages, { total = messages.length, related = false, hasLinked = false } = {}) {
  const { worker, task, attempt, turn } = f.scope
  return {
    eligible: false,
    reason: 'Review peer messages or delegated work separately before continuing this task.',
    peerHold: {
      project: f.p.id,
      worker,
      task,
      attempt,
      turn,
      messages,
      total,
      related,
      ...(hasLinked && { hasLinked: true }),
    },
  }
}

test('a skipped queue stays inspectable without granting recovery or sending another turn', async (t) => {
  const f = await interrupted(t, { moveNote: { skipDeferred: true }, deferred: 'Private finding' })
  const { worker, task, attempt } = f.scope
  const [incoming] = f.p.messages
  assert.equal(f.p.tasks[0].attempts.at(-1).skippedDeferred, 1)
  const check = await f.act('readRecovery', { worker, task, attempt })
  assert.equal(check.state, 'completed')
  assert.equal(check.reply, f.final.text)
  assert.ok(!('peerHold' in check))
  const before = structuredClone(f.p)
  const persisted = f.db.load()
  const reads = f.calls.length
  const inbound = await f.preview()
  const stale = await f.act('reviewRecovery', { ...f.scope, turn: id() })
  assert.equal(stale.eligible, false)
  assert.ok(!('peerHold' in stale))
  assert.equal(f.calls.length, reads)
  assert.deepEqual(f.p, before)
  assert.deepEqual(f.db.load(), persisted)

  await f.act('dismissDeferred', { id: incoming.id })
  const approved = await f.preview()
  assert.ok(approved.eligible, approved.reason)
  const key = await f.act('message', {
    from: worker,
    to: 'Ada',
    kind: 'handoff',
    text: 'Private result',
    files: 'private.ts',
    defer: true,
  })
  const held = f.db.load()
  const live = structuredClone(f.p)
  const after = f.calls.length
  await assert.rejects(f.commit(approved.review), (error) => {
    assert.match(error.message, /peer messages/)
    assert.ok(!('peerHold' in error))
    return true
  })
  const outbound = await f.preview()
  assert.deepEqual(f.p, live)
  assert.deepEqual(f.db.load(), held)
  assert.equal(f.calls.length, after)
  await f.act('dismissDeferred', { id: key })
  await assert.rejects(f.commit(approved.review), /changed or expired/)
  assert.equal(f.calls.length, after)
  const fresh = await f.preview()
  assert.ok(fresh.eligible, fresh.reason)
  assert.notEqual(fresh.review, approved.review)
  assert.ok(!('peerHold' in fresh))
  const sent = { state: 'sent', defer: true, dismissed: false, linked: false }
  assert.deepEqual(
    inbound,
    expectedHold(f, [{ ...sent, id: incoming.id, from: null, to: worker, kind: 'message', at: incoming.at }]),
  )
  assert.deepEqual(
    outbound,
    expectedHold(f, [{ ...sent, id: key, from: worker, to: 'Ada', kind: 'handoff', at: f.p.messages[0].at }]),
  )
})

test('acted receipts still block by task, resume or attempt, with only bounded unique links', async (t) => {
  const f = await interrupted(t, { moveNote: { skipDeferred: true } })
  const { task, worker, attempt } = f.scope
  const base = { from: 'Ada', to: worker, at: 100, kind: 'message', state: 'acted' }
  const linked = [
    { task },
    { resume: task },
    { attempt },
    { task, resume: task, attempt },
    { task, dismissed: true },
    { task },
  ].map((fields, i) => ({
    ...base,
    id: 'link-' + i,
    text: 'Private message',
    result: 'Private reply',
    ...fields,
  }))
  f.p.messages = [
    { ...base, id: 'unlinked' },
    { ...base, id: 'duplicate', task },
    { ...base, id: 'duplicate' },
    { ...base, id: 'unknown', from: 'missing', task },
    ...linked,
  ]
  const reads = f.calls.length
  const report = await f.preview()
  assert.equal(f.calls.length, reads)
  const links = linked
    .slice(0, 5)
    .map(({ text, result, ...row }) => ({ ...row, dismissed: !!row.dismissed, defer: false, linked: true }))
  assert.deepEqual(report, expectedHold(f, links, { total: 8, hasLinked: true }))
})

test('recovery ignores an independent text turn but still rejects a shared checkout reservation', async (t) => {
  const f = await interrupted(t)
  const peer = {
    id: id(),
    name: 'Analyst',
    provider: 'claude',
    accountId: 'text',
    run: { key: id(), turn: id() },
  }
  f.p.workers.push(peer)
  const report = await f.preview()
  assert.ok(report.eligible, report.reason)
  f.p.workers.push({ id: id(), name: 'Editor', run: { key: id() } })
  await assert.rejects(f.commit(report.review), /active work/)
  assert.equal(f.p.tasks[0].status, 'interrupted')
})

test('reject ambiguous identity, stops, requests, delegation and peer work before reading Codex', async (t) => {
  const f = await interrupted(t)
  const c = f.coordinator
  const original = f.p
  const reads = f.calls.length
  const related = [
    ({ p, t }) => p.tasks.push({ id: id(), parent: t.id, status: 'queued' }),
    ({ t }) => (t.peer = true),
    ({ a }) => (a.deferred = [id()]),
    ({ a }) => (a.dismissedQuestion = true),
    ({ t }) => (t.continuation = 'Private follow-up'),
    ({ a }) => (a.deliveries = [id()]),
  ]
  const unidentified = [
    ({ p, w }) => p.messages.push({ id: id(), from: w.id, state: 'received', kind: 'question' }),
    ({ p, w }) => p.messages.push({ id: id(), to: w.id, state: 'sent', kind: 'message', defer: true }),
    ({ p, t }) => p.messages.push({ id: id(), resume: t.id, state: 'sent' }),
  ]
  for (const change of [
    ({ w }) => (w.codex = id()),
    ({ p, w }) => p.workers.push({ ...w, id: 'other' }),
    ({ p, t }) => p.tasks.push({ ...t, id: 'other' }),
    ({ t, a }) => t.attempts.push({ ...a, id: id() }),
    ({ a }) => (a.recovery.task = id()),
    ({ a }) => (a.turn = id()),
    ({ a }) => (a.accountId = 'other'),
    ({ a }) => (a.before.dirty = true),
    ({ a }) => (a.after = { revision: 'b'.repeat(40) }),
    ({ a }) => (a.concurrent = true),
    ({ p }) => (p.usage.workers['worker:June'].lastTurn = id()),
    ({ w }) => (w.archived = true),
    ({ w }) => (w.imported = true),
    ({ w }) => (w.run = { key: id() }),
    // Changing parent after dispatch fails the earlier assignment-version guard.
    ({ t }) => (t.parent = id()),
    ({ t }) => (t.planOnly = true),
    ...related,
    ...unidentified,
    ({ p, a }) => (p.calls.steering = { steer: { attempt: a.id, state: 'uncertain' } }),
    ({ p, w }) =>
      p.issues.push({ id: id(), worker: w.id, at: Date.now(), kind: 'input', closed: 'Expired', request: 2 }),
    ({ hold }) => (hold.stop = { kind: 'cancel' }),
    ({ hold }) => (hold.closed = 'Resumed'),
    ({ p, hold }) => p.issues.push({ ...hold, id: id() }),
    ({ p, hold }) => p.issues.push({ ...hold, id: id(), kind: 'permission', request: 0, closed: 'Expired' }),
    ({ p, hold }) => p.issues.push({ ...hold, id: id(), kind: 'review' }),
  ]) {
    const p = structuredClone(original)
    c.projects[0] = p
    const [t] = p.tasks
    change({ p, w: p.workers[0], t, a: t.attempts[0], hold: p.issues[0] })
    const result = await f.preview()
    assert.equal(result.eligible, false, String(change))
    assert.ok(result.reason)
    assert.equal(f.calls.length, reads, String(change))
    if (related.includes(change)) assert.deepEqual(result, expectedHold(f, [], { related: true }))
    else if (unidentified.includes(change))
      assert.deepEqual(result, expectedHold(f, [], { total: 1, hasLinked: p.messages[0].resume === t.id }))
    else assert.ok(!('peerHold' in result), String(change))
  }
  c.projects[0] = original
  assert.ok((await f.preview()).eligible)
})

test('recheck live requests and the connection after the last asynchronous checkout observation', async (t) => {
  const f = await interrupted(t)
  const c = f.coordinator
  const before = structuredClone(f.p)
  for (const change of [
    () => c.connection++,
    () => c.requests.set(0, { thread: f.thread }),
    () => c.pendingTools.set('tool', { run: { key: f.scope.attempt } }),
    () => c.inflight.set(JSON.stringify([f.p.id, 'sync', 'June', id()]), Promise.resolve()),
    () => c.checks.jobs.set(f.p.cwd, {}),
    () => c.archiving.add(f.p.workers[0]),
  ]) {
    const preview = await f.preview()
    assert.ok(preview.eligible)
    const observe = c.observeCheckout
    c.observeCheckout = async (cwd) => {
      change()
      return observe(cwd)
    }
    await assert.rejects(f.commit(preview.review))
    assert.deepEqual(f.p, before)
    c.observeCheckout = observe
    c.requests.clear()
    c.pendingTools.clear()
    c.inflight.clear()
    c.checks.jobs.clear()
    c.archiving.delete(f.p.workers[0])
  }
})

test('expired approval, cross-action key reuse and conflicting local replies cannot authorize recovery', async (t) => {
  const f = await interrupted(t)
  const approved = await f.preview()
  const reads = f.calls.length
  const clock = t.mock.method(Date, 'now', () => approved.expiresAt)
  await assert.rejects(f.commit(approved.review), /expired/)
  clock.mock.restore()
  assert.equal(f.calls.length, reads)
  const key = id()
  f.p.calls['action:' + key] = { result: 'unrelated' }
  const fresh = await f.preview()
  await assert.rejects(f.commit(fresh.review, { key }))
  const { chat } = f.p.workers[0]
  chat.push({ id: f.final.id, role: 'agent', text: 'Different answer', completedReply: true })
  await assert.rejects(f.commit(fresh.review))
  assert.equal(chat.at(-1).text, 'Different answer')
  chat.pop()
  const next = await f.preview()
  const op = id()
  const [first, second] = await Promise.all([
    f.commit(next.review, { key: op }),
    f.commit(next.review, { key: op }),
  ])
  assert.equal(first, second)
  assert.equal(f.p.issues.length, 2)
  await assert.rejects(f.act('task', { key: op, worker: 'June', title: 'Another task' }))
  assert.equal(f.p.tasks.length, 1)
})

test('a later request for changes keeps the exact reviewed receipt and original delivery', async (t) => {
  const f = await interrupted(t)
  f.p.paused = true
  const { review, reply } = await f.preview()
  const key = id()
  const issue = await f.commit(review, { key })
  await f.act('resolve', { id: issue, revise: true, answer: 'Please verify this detail' })
  assert.equal(f.p.tasks[0].status, 'queued')
  assert.equal(f.p.tasks[0].result, undefined)
  assert.equal(await f.commit(review, { key }), issue)
  const [saved] = f.db.load()
  const interruption = saved.issues.find((i) => i.kind === 'interrupted')
  assert.equal(interruption.recoveredReview, issue)
  assert.equal(saved.issues.find((i) => i.id === issue).result, reply)
  assert.equal(saved.issues.length, 2)
})

test('Check turn after restart verifies the local queue choice without adding it to the prompt', async (t) => {
  const f = await interrupted(t, { moveNote: { skipDeferred: true } })
  const [task] = f.p.tasks
  const attempt = task.attempts.at(-1)
  assert.equal(attempt.skippedDeferred, 0)
  assert.equal(attempt.recovery.skippedDeferred, 0)
  assert.equal(attempt.moveNote.skipDeferred, true)
  assert.equal(f.input.content[0].text, task.title)
  assert.equal(f.p.workers[0].chat.find((row) => row.id === attempt.id).text, task.title)
  const before = f.db.load()
  for (const [object, key, value] of [
    [attempt.moveNote, 'skipDeferred', undefined],
    [attempt, 'skippedDeferred', undefined],
    [attempt, 'skippedDeferred', 1],
    [attempt.recovery, 'skippedDeferred', undefined],
    [attempt.recovery, 'skippedDeferred', 1],
  ]) {
    const report = await f.preview()
    assert.ok(report.eligible, report.reason)
    const saved = object[key]
    object[key] = value
    assert.equal((await f.preview()).eligible, false)
    await assert.rejects(f.commit(report.review))
    assert.deepEqual(f.db.load(), before)
    object[key] = saved
  }
  const report = await f.preview()
  assert.ok(report.eligible, report.reason)
  await f.commit(report.review)
  assert.equal(task.result, f.final.text)
  assert.equal(task.status, 'blocked')
  assert.equal(attempt.recoveredItem, f.final.id)
})

test('Check turn binds even a drained selection to the exact reviewed IDs after restart', async (t) => {
  const first = id()
  const f = await interrupted(t, { moveNote: { onlyDeferred: [first] } })
  const [task] = f.p.tasks
  const attempt = task.attempts.at(-1)
  assert.equal(attempt.skippedDeferred, 0)
  assert.equal(attempt.deferred, undefined)
  assert.equal(f.input.content[0].text, task.title)
  const report = await f.preview()
  assert.ok(report.eligible, report.reason)
  for (const other of [[id()], [], undefined]) {
    attempt.moveNote.onlyDeferred = other
    assert.equal((await f.preview()).eligible, false)
    await assert.rejects(f.commit(report.review))
  }
  attempt.moveNote.onlyDeferred = [first]
  const refreshed = await f.preview()
  assert.ok(refreshed.eligible, refreshed.reason)
  await f.commit(refreshed.review)
  assert.equal(task.result, f.final.text)
  assert.equal(attempt.recoveredItem, f.final.id)
})

test('a new peer exchange invalidates an earlier inspection even after another tab resolves it', async (t) => {
  const f = await interrupted(t)
  const report = await f.preview()
  assert.ok(report.eligible, report.reason)
  const message = await f.act('message', {
    to: f.scope.worker,
    kind: 'message',
    defer: true,
    text: 'Late note',
  })
  await f.act('dismissDeferred', { id: message })
  const prior = f.db.load()
  await assert.rejects(f.commit(report.review), /changed or expired/)
  assert.deepEqual(f.db.load(), prior)
  const next = await f.preview()
  assert.ok(next.eligible, next.reason)
  // A separate agent's own message history does not alter this review.
  f.p.messages.push({ id: id(), to: 'different', kind: 'message', state: 'acted', at: Date.now() })
  const issue = await f.commit(next.review)
  assert.equal(f.p.issues.find((row) => row.id === issue).kind, 'review')
})

test('a limited result with no attachments recovers only its exact destination selection after restart', async (t) => {
  for (const choice of [{ skipDeferred: true }, { onlyDeferred: [id()] }]) {
    const resultFilter = { worker: 'June', intent: id(), ...choice }
    const f = await interrupted(t, { resultFilter })
    const [task] = f.p.tasks
    const [attempt] = task.attempts
    assert.equal(task.resultFilter, undefined)
    assert.equal(attempt.moveNote, undefined)
    assert.deepEqual(attempt.resultFilter, resultFilter)
    assert.equal(attempt.skippedDeferred, 0)
    assert.equal(attempt.deferred, undefined)
    assert.equal(f.input.content[0].text, task.title)
    const report = await f.preview()
    assert.ok(report.eligible, report.reason)
    const other = { worker: 'June', intent: resultFilter.intent, onlyDeferred: [id()] }
    for (const [row, field, value] of [
      [attempt, 'resultFilter', other],
      [attempt, 'resultFilter', undefined],
      [attempt, 'moveNote', { worker: 'June', ...choice }],
      [attempt, 'skippedDeferred', 1],
      [attempt.recovery, 'resultFilter', undefined],
      [task.handoff, 'intent', id()],
    ]) {
      const original = row[field]
      row[field] = value
      assert.equal((await f.preview()).eligible, false)
      await assert.rejects(f.commit(report.review))
      row[field] = original
    }
    await assert.rejects(
      f.act('task', { title: 'Injected', worker: 'June', limitDeferred: true }),
      /destination messages/,
    )
    await assert.rejects(f.act('sendResult', { resultFilter }), /destination messages/)
    const fresh = await f.preview()
    assert.ok(fresh.eligible, fresh.reason)
    await f.commit(fresh.review)
    assert.equal(task.result, f.final.text)
  }
})

test('recovery binds the reviewed guidance to the dispatched result, independently of message selection', async (t) => {
  for (const confirmed of [false, true]) {
    const target = { worker: 'June', intent: id() }
    const resultBrief = {
      ...target,
      atReview: { revision: 1, decisions: [] },
      ...(confirmed && { confirmedBrief: { revision: 2, decisions: [] } }),
    }
    const resultFilter = confirmed ? { ...target, skipDeferred: true } : undefined
    const f = await interrupted(t, { resultBrief, resultFilter })
    const [task] = f.p.tasks
    const [attempt] = task.attempts
    assert.equal(task.resultBrief, undefined)
    assert.deepEqual(attempt.resultBrief, resultBrief)
    assert.deepEqual(attempt.brief, resultBrief.confirmedBrief ?? resultBrief.atReview)
    assert.deepEqual(attempt.resultFilter, resultFilter)
    // Later project changes do not invalidate what this attempt actually saw.
    await f.act('brief', {
      expectedRevision: attempt.brief.revision,
      goals: 'Next goal',
      constraints: '',
      conventions: '',
    })
    const report = await f.preview()
    assert.ok(report.eligible, report.reason)
    const before = f.db.load()
    for (const [row, field, value] of [
      [task, 'resultBrief', resultBrief],
      [attempt, 'resultBrief', undefined],
      [attempt, 'resultBrief', { ...resultBrief, atReview: { revision: 3, decisions: [] } }],
      [attempt, 'brief', { revision: 3, decisions: [] }],
      [attempt.recovery, 'resultBrief', undefined],
      [task.handoff, 'intent', id()],
      [task.evidence, 'text', 'Changed excerpt'],
    ]) {
      const original = row[field]
      row[field] = value
      assert.equal((await f.preview()).eligible, false)
      await assert.rejects(f.commit(report.review))
      assert.deepEqual(f.db.load(), before)
      row[field] = original
    }
    const fresh = await f.preview()
    assert.ok(fresh.eligible, fresh.reason)
    await f.commit(fresh.review)
    assert.equal(task.result, f.final.text)
    assert.deepEqual(task.attempts[0].resultBrief, resultBrief)
  }
})

test('a rejected reservation restores both destination choices and the attached message together', () => {
  const attempt = { id: id(), worker: 'June', status: 'working', brief: { revision: 1, decisions: [] } }
  const deferred = [{ id: id() }]
  const filter = { worker: 'June', intent: id(), onlyDeferred: [deferred[0].id] }
  const guard = { worker: 'June', intent: filter.intent, atReview: { revision: 1, decisions: [] } }
  const task = { id: id(), worker: 'June', attempts: [attempt], ...destinationResult(filter, guard) }
  const worker = { id: 'June', codex: id(), run: { key: attempt.id, task: task.id } }
  const project = { tasks: [task], workers: [worker], messages: deferred, usage: undefined }
  const before = structuredClone(project)
  const fault = new Error('storage failure')
  const host = {
    persist() {
      assert.equal(task.resultFilter, undefined)
      assert.deepEqual(attempt.resultFilter, filter)
      assert.equal(task.resultBrief, undefined)
      assert.deepEqual(attempt.resultBrief, guard)
      assert.equal(deferred[0].attempt, attempt.id)
      assert.equal(attempt.skippedDeferred, 1)
      throw fault
    },
  }
  const send = () => saveDispatch(host, project, worker, { attempt, deferred, skippedDeferred: 1 })
  assert.throws(send, (err) => err.cause === fault)
  assert.deepEqual(project, before)
  for (const invalid of [null, { ...filter, worker: 'Sam' }, { ...filter, skipDeferred: true }]) {
    task.resultFilter = invalid
    assert.throws(send, (err) => /destination message selection/.test(err.cause?.message))
  }
  task.resultFilter = filter
  for (const invalid of [
    null,
    { ...guard, intent: id() },
    { ...guard, atReview: { revision: 2, decisions: [] } },
  ]) {
    task.resultBrief = invalid
    assert.throws(send, (err) => /destination guidance/.test(err.cause?.message))
    assert.equal(task.resultBrief, invalid)
    assert.equal(task.resultFilter, filter)
  }
  task.resultBrief = guard
  task.moveNote = { worker: 'June', skipDeferred: true }
  assert.throws(send, (err) => /destination message selection/.test(err.cause?.message))
})
