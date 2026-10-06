import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { revisionReceipt } from '../server/attempt-evidence.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const report = 'All endpoints updated.'
const feedback = 'Accept result'
const assignment = { worker: 'dev', title: 'Update the API', expected: 'Return JSON', review: true }

async function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Review', '/fixture', 'main')
  project.workers = [{ id: 'dev', codex: 'thread', name: 'Dev', chat: [] }]
  db.save(project)
  const starts = []
  let c
  function restart() {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method) => {
      assert.equal(method, 'turn/start')
      const turn = { id: id() }
      starts.push(turn.id)
      return { turn }
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {}
    client.emit('ready')
  }
  restart()
  const view = () => c.snapshot().projects[0]
  const act = async (type, args) => {
    const result = await c.action({ type, project: project.id, key: id(), ...args })
    await flush()
    return result
  }
  const finish = async () => {
    const [p] = c.projects
    const [w] = p.workers
    w.run.output = report
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
    return view().issues.find((i) => i.kind === 'review' && !i.closed)
  }
  const task = await act('task', assignment)
  const review = await finish()
  const request = {
    id: review.id,
    key: id(),
    revise: true,
    answer: feedback,
    revisionReceipt: { at: 1, expected: 'forged', attempt: 'wrong', turn: 'wrong' },
  }
  return { db, view, act, finish, starts, restart, task, request }
}

test('identical reports and feedback retain their own expected outcomes and turns across edits and retries', async (t) => {
  const { act, finish, starts, task, view, restart, request } = await fixture(t)
  await act('pause', { paused: true })
  const before = Date.now()
  await act('resolve', request)
  const after = Date.now()
  const [first] = view().issues
  const receipt = structuredClone(first.revisionReceipt)
  assert.ok(receipt.at >= before && receipt.at <= after)
  assert.equal(view().tasks[0].result, undefined)
  assert.equal(first.closed, 'Changes requested · Accept result')
  assert.equal(first.result, report)
  assert.equal(first.acceptance, undefined)
  await act('editTask', { ...assignment, id: task, deps: [], expected: 'Return versioned JSON' })
  restart()
  await act('resolve', request)
  await act('pause', { paused: false })
  const next = await finish()
  const second = { ...request, id: next.id, key: id() }
  await act('resolve', second)
  await act('resolve', second)
  const last = await finish()
  await act('resolve', { id: last.id, answer: 'Accept result', revisionReceipt: request.revisionReceipt })
  restart()
  await act('resolve', request)
  await act('resolve', second)
  await assert.rejects(act('resolve', { ...request, key: id() }), /already resolved/)
  assert.equal(starts.length, 3)
  const { issues, tasks } = view()
  const [accepted, revised, original] = issues
  assert.equal(accepted.revisionReceipt, undefined)
  assert.equal(accepted.acceptance.attempt, tasks[0].attempts[2].id)
  assert.deepEqual(original.revisionReceipt, receipt)
  for (const [index, row, expected] of [
    [0, original, assignment.expected],
    [1, revised, 'Return versioned JSON'],
  ]) {
    assert.equal(row.result, report)
    assert.equal(row.closed, first.closed)
    assert.deepEqual(row.revisionReceipt, {
      at: row.revisionReceipt.at,
      expected,
      attempt: tasks[0].attempts[index].id,
      turn: starts[index],
    })
  }
})

test('invalid revise flags cannot accept or send back a result, and explicit false accepts it', async (t) => {
  const { act, db, request, starts, view } = await fixture(t)
  const before = db.load()
  for (const revise of ['false', 'true', null, 0, 1, [], {}, undefined]) {
    await assert.rejects(act('resolve', { ...request, revise }), /whether to request changes/)
    assert.deepEqual(db.load(), before)
    assert.equal(view().issues[0].closed, undefined)
    assert.equal(view().tasks[0].status, 'blocked')
    assert.equal(starts.length, 1)
  }
  await assert.rejects(act('resolve', { ...request, revise: false, answer: 'Retry' }), /whether to accept/)
  await act('resolve', { ...request, revise: false })
  const [issue] = view().issues
  assert.equal(issue.closed, 'Accept result')
  assert.ok(issue.acceptance)
  assert.equal(issue.revisionReceipt, undefined)
  assert.equal(starts.length, 1)
})

test('a rejected history write rolls back the receipt, decision, retry key and dispatch together', async (t) => {
  const { act, db, request, restart, starts, view } = await fixture(t)
  db.db.exec(
    "CREATE TEMP TRIGGER reject_change BEFORE INSERT ON history BEGIN SELECT RAISE(ABORT, 'rejected change'); END",
  )
  await assert.rejects(act('resolve', request), /rejected change/)
  db.db.exec('DROP TRIGGER reject_change')
  for (const p of [view(), db.load()[0]]) {
    assert.equal(p.issues[0].revisionReceipt, undefined)
    assert.equal(p.issues[0].closed, undefined)
    assert.equal(p.tasks[0].status, 'blocked')
    assert.equal(p.tasks[0].result, report)
  }
  restart()
  assert.equal(starts.length, 1)
  await act('resolve', request)
  assert.equal(starts.length, 2)
  assert.equal(db.load()[0].issues[0].revisionReceipt.turn, starts[0])
})

test('ambiguous, stale or recovered reviews retain only the expected outcome', async (t) => {
  const { view } = await fixture(t)
  for (const mutate of [
    ({ attempt }) => delete attempt.id,
    ({ attempt }) => (attempt.turn = 'bad turn'),
    ({ attempt }) => (attempt.startedAt = 0),
    ({ attempt }) => (attempt.status = 'failed'),
    ({ attempt }) => (attempt.worker = 'other'),
    ({ attempt }) => (attempt.cwd = '/elsewhere'),
    ({ attempt }) => (attempt.recoveredAt = Date.now()),
    ({ attempt }) => (attempt.recoveredItem = 'reply'),
    ({ task }) => (task.result = 'different'),
    ({ task }) => (task.worker = 'other'),
    ({ task, worker }) => (worker.run = { task: task.id }),
    ({ task, attempt }) => task.attempts.push({ ...attempt, id: id(), turn: id(), status: 'failed' }),
    ({ issue }) => (issue.turn = 'other'),
    ({ issue }) => (issue.at = 1),
    ({ p, issue }) => p.issues.push({ ...issue, id: id() }),
    ({ p, issue }) => p.issues.push({ ...issue, closed: feedback }),
    ({ p, issue, attempt }) =>
      p.issues.push({
        ...issue,
        id: id(),
        closed: 'Changes requested · Retest',
        revisionReceipt: { attempt: attempt.id, turn: attempt.turn, at: issue.at, expected: '' },
      }),
    ({ p, task }) => p.tasks.push({ ...task, attempts: [] }),
    ({ p, worker }) => p.workers.push({ ...worker }),
    ({ p, attempt }) => p.messages.push({ attempts: [{ ...attempt, id: id() }] }),
    ({ p, attempt }) => p.tasks.push({ id: id(), attempts: [{ ...attempt, turn: id() }] }),
  ]) {
    const p = structuredClone(view())
    const [task] = p.tasks
    const [issue] = p.issues
    mutate({ p, task, issue, worker: p.workers[0], attempt: task.attempts[0] })
    const receipt = revisionReceipt(p, task, issue)
    assert.deepEqual(receipt, { at: receipt.at, expected: assignment.expected }, String(mutate))
  }
})

test('legacy closed reviews stay untouched and old pending results do not invent a source turn', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Legacy', '/fixture', 'main')
  p.workers = [{ id: 'dev', name: 'Dev', chat: [] }]
  p.tasks = [{ id: 'task', worker: 'dev', title: 'Old result', status: 'blocked', deps: [], result: report }]
  const issue = { id: 'open', title: 'Review', kind: 'review', worker: 'dev', task: 'task', result: report }
  p.issues = [issue, { ...issue, id: 'old', closed: 'Changes requested · Retest' }]
  db.save(p)
  const c = new Coordinator(db, new EventEmitter())
  await c.action({ type: 'resolve', project: p.id, key: id(), id: issue.id, answer: 'Retest', revise: true })
  const [current, previous] = db.load()[0].issues
  assert.equal(previous.revisionReceipt, undefined)
  assert.deepEqual(current.revisionReceipt, { at: current.revisionReceipt.at, expected: '' })
})

test('a second account can return a reassigned result on the same native turn without relinking the first review', async (t) => {
  const { view } = await fixture(t)
  const p = view()
  const [task] = p.tasks
  const [issue] = p.issues
  const [first] = task.attempts
  const prior = {
    ...issue,
    id: id(),
    closed: 'Changes requested · Retry',
    revisionReceipt: revisionReceipt(p, task, issue),
  }
  p.issues.push(prior)
  const next = { ...first, id: id(), worker: 'second', accountId: 'work' }
  p.workers.push({ id: next.worker, accountId: next.accountId, name: 'Dev' })
  task.attempts.push(next)
  task.worker = issue.worker = next.worker
  const receipt = revisionReceipt(p, task, issue)
  assert.equal(receipt.attempt, next.id)
  assert.equal(receipt.turn, first.turn)
  assert.equal(prior.revisionReceipt.attempt, first.id)

  for (const mutate of [
    (row) => (row.worker = 'second'),
    (row) => (row.revisionReceipt.attempt = 'missing'),
    (row) => (row.revisionReceipt.attempt = next.id),
    (row) => (row.turn = 'different'),
  ]) {
    const changed = structuredClone(p)
    mutate(changed.issues[1])
    assert.equal(
      revisionReceipt(changed, changed.tasks[0], changed.issues[0]).attempt,
      undefined,
      String(mutate),
    )
  }
})
