import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { accountUsage } from '../server/accounts/usage.mjs'
import { moveOutcomes } from '../server/move-outcomes.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

// Both connections reuse the same native thread and permission request IDs.
const threadId = 'local-thread'
class Provider extends EventEmitter {
  calls = []
  answers = []

  constructor(model, effort, online = true) {
    super()
    this.online = this.signedIn = online
    this.accountDefault = model
    this.models = [{ id: model, efforts: [effort], defaultEffort: effort }]
  }
  async rpc(method, params) {
    this.calls.push({ method, params })
    if (method === 'thread/start' || method === 'thread/resume')
      return { thread: { id: threadId, status: { type: 'idle' } } }
    if (method === 'turn/start') {
      this.turn = id()
      return { turn: { id: this.turn } }
    }
    if (method === 'thread/name/set') return {}
    throw new Error('Unexpected RPC ' + method)
  }
  answer(key, result) {
    this.answers.push({ key, result })
  }
  requestApproval(command, key = 7) {
    this.emit('request', {
      id: key,
      method: 'item/commandExecution/requestApproval',
      params: { threadId, turnId: this.turn, itemId: id(), command },
    })
  }
  event(method, fields) {
    this.emit('event', { method, params: { threadId, turnId: this.turn, ...fields } })
  }
  tokens(total, last = total) {
    this.event('thread/tokenUsage/updated', {
      tokenUsage: { total: { totalTokens: total }, last: { totalTokens: last } },
    })
  }
  reply(text) {
    this.event('item/completed', { item: { id: id(), type: 'agentMessage', phase: 'final_answer', text } })
  }
  async finish(text) {
    this.reply(text)
    this.event('turn/completed', { turn: { id: this.turn, status: 'completed' } })
    await flush()
  }
}

function fixture(t) {
  let db
  t.after(() => db?.close())
  const cwd = temporaryRepository(t)
  function connect() {
    const first = !db
    db?.close()
    db = new Store(join(cwd, '.git', 'relay.sqlite'))
    if (first) db.save(makeProject('Local', cwd, 'main'))
    const a = new Provider('Alpha', 'low', first)
    const b = new Provider('Beta', 'high')
    const pool = new CodexPool([
      { id: 'default', name: 'Default', client: a },
      { id: 'work', name: 'Work', client: b },
    ])
    const c = new Coordinator(db, pool, undefined, {
      observeCheckout: (path) => ({ branch: 'main', dirty: existsSync(join(path, 'draft.txt')) }),
    })
    const [p] = c.projects
    const act = async (type, fields) => {
      const result = await c.action({ type, project: p.id, key: id(), ...fields })
      await flush()
      return result
    }
    const task = (id) => c.snapshot().projects[0].tasks.find((row) => row.id === id)
    const permission = () => p.issues.find((i) => i.kind === 'permission' && !i.closed)
    return { p, c, a, b, act, task, permission, restart: connect }
  }
  return connect()
}

async function interrupted(t) {
  const f = fixture(t)
  const { p, a, b, act, permission } = f
  const source = await act('worker', {
    name: 'Ada',
    role: 'Build',
    instructions: 'Private source instructions',
  })
  const target = await act('worker', {
    name: 'Ben',
    role: 'Test',
    instructions: 'Target instructions',
    accountId: 'work',
  })
  const dep = await act('task', { worker: source, title: 'Draft the API' })
  a.tokens(17)
  await a.finish('Accepted API report')
  await act('task', { worker: target, title: 'Other work' })
  b.tokens(5)
  await b.finish('Prior target reply')
  const decision = await act('note', { text: 'Use API v1', decision: true })
  const assignment = await act('task', {
    worker: source,
    title: 'Check the API',
    context: 'Test malformed requests',
    expected: 'Report coverage',
    files: 'draft.txt',
    deps: [dep],
    decisionRefs: [{ id: decision, revision: 1 }],
  })
  a.tokens(41, 24)
  a.requestApproval('approved-command', 6)
  await act('resolve', { id: permission().id, answer: 'Allow once' })
  assert.deepEqual(a.answers, [{ key: 6, result: { decision: 'accept' } }])
  a.reply('Interrupted draft')
  writeFileSync(join(p.cwd, 'draft.txt'), 'Shared disk content')
  a.requestApproval('pending-command')
  const stale = permission()
  assert.equal(f.task(assignment).status, 'blocked')
  a.emit('offline', 'Default disconnected')
  assert.equal(stale.closed, 'Expired')
  assert.equal(f.task(assignment).status, 'interrupted')
  const [attempt] = f.task(assignment).attempts
  return { source, target, decision, assignment, stale, attempt, restart: f.restart }
}

function checkDestination(p, b, decision, { omitted = false } = {}) {
  const dispatch = b.calls.filter((r) => r.method !== 'thread/name/set')
  assert.deepEqual(
    dispatch.map((r) => r.method),
    ['thread/resume', 'turn/start'],
  )
  const [{ params: resume }, { params: turn }] = dispatch
  assert.equal(resume.threadId, threadId)
  assert.equal(resume.sandbox, 'workspace-write')
  assert.equal(resume.approvalPolicy, 'on-request')
  assert.equal(resume.approvalsReviewer, 'user')
  assert.equal(turn.cwd, p.cwd)
  const suffix = omitted ? '\n\n1 prerequisite result omitted for this attempt only.' : ''
  assert.equal(turn.input[0].text, 'Check the API' + suffix)
  const body = groupText(turn.additionalContext)
  assert.match(body, /previous attempt was interrupted\. You share a checkout/)
  assert.match(body, /Your starting revision: unknown\./)
  assert.doesNotMatch(body, /end of that attempt|Selected history/)
  assert.match(body, /checkout already had uncommitted changes/)
  assert.match(body, /Prior permissions do not transfer/)
  const label = 'Required project decisions for this assignment: '
  const pinned = body.split('\n').find((line) => line.startsWith(label))
  assert.ok(pinned)
  assert.deepEqual(JSON.parse(pinned.slice(label.length)), [
    { id: decision, revision: 2, text: 'Use API v2' },
  ])
  for (const text of ['Test malformed requests', 'Report coverage', 'draft.txt', 'Target instructions'])
    assert.ok(body.includes(text), text)
  const reports = groupText(turn.additionalContext, 'relayResults')
  if (omitted) {
    assert.equal(reports, '')
    assert.doesNotMatch(JSON.stringify(b.calls), /Accepted API report|holdForBrief|confirmedBrief|atMove/)
  } else assert.equal(JSON.parse(reports)[0].text, 'Accepted API report')
  assert.doesNotMatch(
    JSON.stringify(b.calls),
    /Interrupted draft|Private source instructions|approved-command|pending-command|Shared disk content|Use API v1/,
  )
  assert.equal(p.workers[0].chat.at(-1).text, 'Interrupted draft')
  assert.ok(p.workers[1].chat.some((row) => row.text === 'Prior target reply'))
  assert.ok(!p.workers[1].chat.some((row) => row.text === 'Interrupted draft'))
}

function checkHistory(cold, { assignment, source, target, attempt, decision }, turn) {
  const final = cold.task(assignment)
  assert.equal(final.status, 'completed')
  assert.equal(final.result, 'Final coverage')
  assert.equal(final.attempts.length, 2)
  const [old, next] = final.attempts
  assert.equal(old.id, attempt.id)
  assert.equal(old.turn, attempt.turn)
  assert.equal(next.turn, turn)
  assert.equal(old.worker, source)
  assert.equal(next.worker, target)
  assert.equal(old.accountId ?? 'default', 'default')
  assert.equal(next.accountId, 'work')
  assert.equal(old.status, 'interrupted')
  assert.equal(next.status, 'completed')
  assert.deepEqual(old.decisionRefs, [{ id: decision, revision: 1 }])
  assert.deepEqual(next.decisionRefs, [{ id: decision, revision: 2 }])
  assert.deepEqual(old.settings, { model: 'Alpha', effort: 'low' })
  assert.deepEqual(next.settings, { model: 'Beta', effort: 'high' })
  assert.equal(old.cwd, next.cwd)
  assert.equal(next.before.dirty, true)
  assert.deepEqual([old.meter.tokens, old.meter.partial], [24, true])
  assert.deepEqual([next.meter.tokens, next.meter.partial], [27, false])
  const {
    accounts,
    projects: [saved],
  } = cold.c.snapshot()
  const { rows } = accountUsage(saved.workers, saved.usage.workers, accounts)
  // The account totals also include earlier turns. They retain the source
  // account's reporting gap without charging the destination a second time.
  assert.deepEqual(
    rows.map((r) => [r.id, r.turns, r.tokens, r.partial]),
    [
      ['default', 2, 41, true],
      ['work', 2, 32, false],
    ],
  )
}

test('reassignment after a disconnect keeps decision checks, approvals and per-account usage intact', async (t) => {
  const original = await interrupted(t)
  const { source, target, decision, assignment, stale, restart } = original
  const { a, b, c, p, act, task, permission } = restart()
  assert.equal(task(assignment).status, 'interrupted')
  const originalThreads = p.workers.map((w) => w.codex)
  assert.notEqual(originalThreads[0], originalThreads[1])
  await act('note', { id: decision, expectedRevision: 1, text: 'Use API v2' })
  const move = {
    key: id(),
    id: assignment,
    worker: target,
    expectedWorker: source,
    expectedStatus: 'interrupted',
    expectedTurnId: null,
    expectedAssignmentVersion: task(assignment).assignmentVersion,
  }
  // Only the allowed command lacks a result. The expired request cannot
  // supply an approval or imply that the second command ran.
  await assert.rejects(act('reassign', move), /unconfirmed actions/)
  move.expectedOwner = c.snapshot().projects[0].workers.find((w) => w.id === target).missionVersion
  const outcomes = moveOutcomes(p, task(assignment), target, move.expectedOwner, 'reassign')
  assert.equal(outcomes.rows.length, 1)
  const [row] = outcomes.rows
  assert.equal(row.action.approval, p.issues.find((i) => i.closed === 'Allow once').id)
  assert.doesNotMatch(outcomes.review, /approved-command|pending-command/)
  move.reviewedOutcomes = outcomes.review
  await act('reassign', move)
  assert.equal(task(assignment).status, 'waiting')
  assert.deepEqual(b.calls, [])
  await act('confirmDecision', {
    task: assignment,
    id: decision,
    previousRevision: 1,
    revision: 2,
    expectedAssignmentVersion: task(assignment).assignmentVersion,
  })
  await act('reassign', move)
  assert.deepEqual(a.calls, [])
  assert.equal(task(assignment).worker, target)
  assert.deepEqual(
    p.workers.map((w) => w.codex),
    originalThreads,
  )
  checkDestination(p, b, decision)

  b.requestApproval('fresh-command')
  const fresh = permission()
  assert.equal(fresh.worker, target)
  await assert.rejects(act('resolve', { id: stale.id, answer: 'Allow once' }), /already resolved/)
  assert.deepEqual(b.answers, [])
  await act('resolve', { id: fresh.id, answer: 'Decline' })
  assert.deepEqual(b.answers, [{ key: 7, result: { decision: 'decline' } }])
  b.tokens(32, 27)
  await b.finish('Final coverage')

  checkHistory(restart(), original, b.turn)
})

test('a cross-account move keeps restored exclusions and requires both guidance and decision reviews', async (t) => {
  const original = await interrupted(t)
  const { source, target, assignment, decision, stale, restart, attempt } = original
  let f = restart()
  const task = () => f.task(assignment)
  const view = () => f.c.snapshot().projects[0]
  const recipient = () => ({
    worker: target,
    expectedOwner: view().workers.find((w) => w.id === target).missionVersion,
    expectedAssignmentVersion: task().assignmentVersion,
  })
  const receipt = (revision) => ({ revision, decisions: [{ id: decision, revision: 2 }] })
  const update = (expectedRevision, goals) =>
    f.act('brief', { expectedRevision, goals, constraints: '', conventions: '' })
  const confirmation = (revision) => ({
    key: id(),
    task: assignment,
    ...recipient(),
    brief: receipt(revision),
  })
  const waiting = () => {
    assert.equal(task().status, 'waiting')
    assert.equal(task().attempts.length, 1)
    assert.equal(task().moveNote.holdForBrief, true)
    assert.deepEqual(f.a.answers, [])
    assert.deepEqual(f.a.calls, [])
    assert.deepEqual(f.b.calls, [])
    assert.deepEqual(f.b.answers, [])
  }
  const [dep] = task().deps
  const edit = (deps) => {
    const { title, context, expected, files, assignmentVersion } = task()
    return f.act('editTask', {
      id: assignment,
      worker: target,
      title,
      context,
      expected,
      files,
      deps,
      expectedAssignmentVersion: assignmentVersion,
    })
  }
  await f.act('note', { id: decision, expectedRevision: 1, text: 'Use API v2' })
  const to = recipient()
  await f.act('reassign', {
    id: assignment,
    ...to,
    expectedWorker: source,
    expectedStatus: 'interrupted',
    expectedTurnId: null,
    reviewedOutcomes: moveOutcomes(f.p, task(), target, to.expectedOwner, 'reassign').review,
    expectedMoveBrief: receipt(1),
    moveNote: { attempt: attempt.id, omitResults: [dep], holdForBrief: true },
  })
  await update(1, 'First update')
  await edit([])
  waiting()
  f = restart()
  assert.deepEqual(task().deps, [])
  assert.deepEqual(task().moveNote.omitResults, [dep])
  await edit([dep])
  assert.deepEqual(task().deps, [dep])
  waiting()

  // Confirming the shared brief must not advance the separately pinned decision.
  await f.act('confirmMoveBrief', confirmation(2))
  assert.deepEqual(task().decisionRefs, [{ id: decision, revision: 1 }])
  assert.deepEqual(task().moveNote.confirmedBrief, receipt(2))
  waiting()
  await update(2, 'Final guidance')
  await f.act('confirmDecision', {
    task: assignment,
    id: decision,
    previousRevision: 1,
    revision: 2,
    expectedAssignmentVersion: task().assignmentVersion,
  })
  waiting()

  // The pin is current, but the previous guidance confirmation is now stale.
  f = restart()
  const alert = view().issues.find((i) => i.id === 'move-brief:' + assignment)
  assert.equal(alert?.kind, 'decision change')
  assert.equal(alert.worker, target)
  assert.equal(alert.task, assignment)
  assert.deepEqual(task().moveNote.atMove, receipt(1))
  assert.deepEqual(task().moveNote.confirmedBrief, receipt(2))
  await assert.rejects(f.act('confirmMoveBrief', confirmation(2)))
  await assert.rejects(f.act('resolve', { id: stale.id, answer: 'Allow once' }), /already resolved/)
  waiting()
  const request = confirmation(3)
  await f.act('confirmMoveBrief', request)
  await f.act('confirmMoveBrief', request)
  assert.deepEqual(f.a.calls, [])
  assert.ok(!view().issues.some((issue) => issue.id === alert.id))
  checkDestination(f.p, f.b, decision, { omitted: true })
  assert.match(JSON.stringify(f.b.calls), /Final guidance/)
  assert.doesNotMatch(JSON.stringify(f.b.calls), /First update/)
  f.b.tokens(32, 27)
  await f.b.finish('Final coverage')
  const cold = restart()
  checkHistory(cold, original, f.b.turn)
  assert.equal(cold.task(assignment).moveNote, undefined)
  const received = cold.task(assignment).attempts[1]
  assert.deepEqual(received.moveNote.omitResults, [dep])
  assert.deepEqual(received.moveNote.atMove, receipt(1))
  assert.deepEqual(received.moveNote.confirmedBrief, receipt(3))
  assert.deepEqual(received.brief, receipt(3))
})
