import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { newTask } from '../server/assignments.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { resultContext } from '../server/result-context.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const prefix = 'PRIVATE_before\n'
const excerpt = 'Reviewed excerpt 🧪'

const rule = 'PRIVATE_destination_rule_id'
const receipt = (revision = 1, decision = 1) => ({ revision, decisions: [{ id: rule, revision: decision }] })

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-result-brief-'))
  const path = join(dir, 'relay.db')
  let db = new Store(path)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const source = makeProject('Source', '/fixture/source', 'main')
  const target = makeProject('Destination', '/fixture/destination', 'main')
  const worker = 'agent'
  source.workers.push({ id: worker, name: 'Author', codex: 'author', chat: [] })
  target.workers.push({ id: worker, name: 'Reviewer', codex: 'receiver', queuePaused: true, chat: [] })
  const task = newTask(source, source.workers[0], { title: 'PRIVATE_original_goal' })
  Object.assign(task, {
    status: 'completed',
    result: prefix + excerpt + 'PRIVATE_after',
    attempts: [
      { id: 'original-attempt', turn: 'original-turn', worker, status: 'completed', cwd: source.cwd },
    ],
  })
  source.tasks.push(task)
  source.brief.goals = 'PRIVATE_source_goals'
  source.briefRevision = 17
  target.notes = [{ id: rule, decision: true, text: 'Original rule', at: 1 }]
  db.save(source)
  db.save(target)

  let c
  let loseAck = false
  const starts = []
  const saved = () => db.load().find((p) => p.id === target.id)
  function restart() {
    if (c) {
      db.close()
      db = new Store(path)
    }
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method, params) {
        assert.equal(method, 'turn/start')
        starts.push({ params, reservation: saved() })
        if (loseAck) throw new Error('Lost acknowledgement')
        return { turn: { id: id() } }
      },
    })
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {}
    client.emit('ready')
  }
  restart()
  const act = async (type, fields) => {
    const result = await c.action({ type, project: target.id, key: id(), ...fields })
    await flush()
    return result
  }
  const send = (text) => act('message', { kind: 'message', defer: true, to: worker, text })
  const view = () => c.snapshot().projects.find((p) => p.id === target.id)
  const incoming = () => view().tasks.find((row) => row.handoff)
  const confirm = (brief) => ({
    key: id(),
    task: incoming().id,
    worker,
    expectedAssignmentVersion: incoming().assignmentVersion,
    expectedOwner: view().workers[0].missionVersion,
    brief,
  })
  function request(options = {}) {
    const p = view()
    const [owner] = p.workers
    return {
      project: source.id,
      key: id(),
      intent: id(),
      destination: target.id,
      to: worker,
      title: 'Check the contract',
      expected: 'Report the outcome',
      review: false,
      prior: [],
      expectedOwner: owner.missionVersion,
      expectedContext: digest(resultContext(p, owner)),
      guardGuidance: true,
      ...options,
      source: {
        task: task.id,
        worker,
        attempt: task.attempts[0].id,
        version: assignmentVersion(task),
        digest: digest(task.result),
        start: prefix.length,
        end: prefix.length + excerpt.length,
      },
    }
  }
  async function assign(options) {
    const a = request(options)
    const result = await act('sendResult', a)
    return { a, result, guard: { worker, intent: a.intent, atReview: receipt() } }
  }
  async function run(fault) {
    if (fault === 'storage')
      db.db.exec(`
      CREATE TEMP TRIGGER reject_guard BEFORE INSERT ON projects
      WHEN json_extract(NEW.data,'$.tasks[0].attempts[0].resultBrief') IS NOT NULL
      BEGIN SELECT RAISE(ABORT,'Cannot save reservation'); END;
    `)
    loseAck = fault === 'ack'
    await act('pauseWorker', { worker, paused: false, expectedRevision: 0 })
    loseAck = false
    if (fault === 'storage') db.db.exec('DROP TRIGGER reject_guard')
  }
  async function finish() {
    const p = c.projects.find((p) => p.id === target.id)
    const [w] = p.workers
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  function blockBind() {
    const gate = Promise.withResolvers()
    c.bind = () => gate.promise
    return gate.resolve
  }
  const brief = () =>
    act('brief', { goals: 'Updated goals', constraints: '', conventions: '', expectedRevision: 1 })
  const decision = () => act('note', { id: rule, text: 'Updated rule', expectedRevision: 1 })
  function held() {
    const row = incoming()
    assert.equal(row.status, 'waiting')
    assert.deepEqual(
      view()
        .issues.filter((i) => !i.closed && i.id === 'move-brief:' + row.id)
        .map((i) => [i.task, i.worker, i.kind]),
      [[row.id, worker, 'decision change']],
    )
    assert.ok(!saved().issues.some((i) => i.id === 'move-brief:' + row.id))
  }
  return {
    act,
    send,
    assign,
    request,
    run,
    finish,
    saved,
    restart,
    starts,
    blockBind,
    brief,
    decision,
    confirm,
    incoming,
    held,
  }
}

function submitted(start, guard) {
  const { params, reservation } = start
  const task = reservation.tasks.find((t) => t.handoff)
  const attempt = task.attempts.at(-1)
  assert.equal(task.resultBrief, undefined)
  assert.deepEqual(attempt.resultBrief, guard)
  assert.deepEqual(attempt.brief, guard.confirmedBrief ?? guard.atReview)
  assert.equal(attempt.id, params.clientUserMessageId)
  assert.equal(params.threadId, 'receiver')
  assert.equal(params.input[0].text, task.title)
  assert.doesNotMatch(JSON.stringify(params), /PRIVATE_|guardGuidance|resultBrief|atReview|confirmedBrief/)
  assert.ok(!JSON.stringify(params).includes(guard.intent))
  return attempt
}

test('only a reviewed destination can issue a guard and unchanged guidance starts without confirmation', async (t) => {
  const f = fixture(t)
  const a = f.request()
  const { expectedContext, ...missingContext } = a
  await assert.rejects(f.act('sendResult', missingContext))
  for (const invalid of [
    { guardGuidance: false },
    { guardGuidance: 'true' },
    { expectedContext: undefined },
    { expectedOwner: undefined },
    { resultBrief: { atReview: receipt() } },
  ])
    await assert.rejects(f.act('sendResult', { ...a, ...invalid }))
  assert.equal(f.saved().tasks.length, 0)
  const { a: request, guard } = await f.assign()
  assert.deepEqual(f.saved().tasks[0].resultBrief, guard)
  const { guardGuidance, ...unprotected } = request
  await assert.rejects(f.act('sendResult', unprotected))
  await assert.rejects(f.act('confirmMoveBrief', f.confirm(receipt())))
  await f.act('note', { text: 'PRIVATE_non_decision' })
  await f.run()
  assert.equal(f.starts.length, 1)
  submitted(f.starts[0], guard)
})

test('destination brief drift holds just the shared result across restart and duplicate confirmations', async (t) => {
  const f = fixture(t)
  const { a, result, guard } = await f.assign()
  await f.brief()
  f.restart()
  await f.run()
  f.held()
  assert.equal(f.starts.length, 0)
  await f.act('task', { worker: 'agent', title: 'Other work' })
  assert.deepEqual(
    f.starts.map(({ params }) => params.input[0].text),
    ['Other work'],
  )
  await f.finish()
  f.held()
  const stale = f.confirm(receipt(2))
  await f.act('workerGoal', { worker: 'agent', expectedRevision: 0, text: 'Verify releases' })
  await assert.rejects(f.act('confirmMoveBrief', stale))
  await assert.rejects(f.act('confirmMoveBrief', f.confirm(receipt())))
  const fresh = f.confirm(receipt(2))
  await Promise.all([f.act('confirmMoveBrief', fresh), f.act('confirmMoveBrief', fresh)])
  assert.equal(f.starts.length, 2)
  submitted(f.starts[1], { ...guard, confirmedBrief: receipt(2) })
  assert.match(groupText(f.starts[1].params.additionalContext), /Updated goals/)
  await f.finish()
  f.restart()
  await f.act('confirmMoveBrief', fresh)
  assert.deepEqual(await f.act('sendResult', { ...a, key: id() }), result)
  assert.equal(f.incoming().attempts.length, 1)
  assert.equal(f.starts.length, 2)
})

test('a second change while binding needs another confirmation and preserves the independent queue filter', async (t) => {
  const f = fixture(t)
  const { guard } = await f.assign({ limitDeferred: true })
  await f.decision()
  await f.send('PRIVATE_late')
  await f.run()
  f.held()
  const release = f.blockBind()
  const first = f.confirm(receipt(1, 2))
  await f.act('confirmMoveBrief', first)
  assert.ok(f.saved().workers[0].run)
  await f.brief()
  release()
  await flush()
  f.held()
  f.restart()
  await f.act('confirmMoveBrief', first)
  await assert.rejects(f.act('confirmMoveBrief', { ...first, key: id(), brief: receipt(2, 2) }))
  f.held()
  assert.equal(f.starts.length, 0)
  const current = f.confirm(receipt(2, 2))
  assert.notEqual(current.expectedAssignmentVersion, first.expectedAssignmentVersion)
  await f.act('confirmMoveBrief', current)
  assert.equal(f.starts.length, 1)
  const attempt = submitted(f.starts[0], { ...guard, confirmedBrief: receipt(2, 2) })
  assert.equal(attempt.resultFilter.skipDeferred, true)
  assert.equal(attempt.skippedDeferred, 1)
  const body = groupText(f.starts[0].params.additionalContext)
  assert.match(body, /Updated rule/)
  assert.doesNotMatch(body, /Original rule/)
})

test('same-owner edits preserve review but invalidate the old confirmation, cancel clears it', async (t) => {
  const f = fixture(t)
  const { guard } = await f.assign()
  await f.brief()
  const stale = f.confirm(receipt(2))
  await f.act('editTask', { id: stale.task, worker: 'agent', title: 'Revised assignment' })
  assert.deepEqual(f.saved().tasks[0].resultBrief, guard)
  await assert.rejects(f.act('confirmMoveBrief', stale))
  await f.act('cancel', { id: stale.task })
  assert.equal(f.saved().tasks[0].resultBrief, undefined)
  await f.run()
  assert.equal(f.starts.length, 0)
})

for (const fault of ['storage', 'ack']) {
  test('first submission alone consumes the reviewed guard across ' + fault + ' failure', async (t) => {
    const f = fixture(t)
    const { guard } = await f.assign({ limitDeferred: true })
    await f.decision()
    guard.confirmedBrief = receipt(1, 2)
    await f.act('confirmMoveBrief', f.confirm(guard.confirmedBrief))
    await f.run(fault)
    f.restart()
    const sent = fault === 'ack'
    const task = f.incoming()
    assert.equal(f.starts.length, Number(sent))
    assert.deepEqual(task.resultBrief, sent ? undefined : guard)
    assert.deepEqual(task.attempts[0].resultBrief, sent ? guard : undefined)
    assert.equal(!!task.resultFilter, !sent)
    await f.act('resume', { id: task.id })
    assert.equal(f.starts.length, sent ? 2 : 1)
    submitted(f.starts[0], guard)
    assert.equal(f.incoming().resultBrief, undefined)
    assert.equal(f.incoming().attempts.filter((a) => a.resultBrief).length, 1)
  })
}
