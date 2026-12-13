import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { moveOutcomes, resumeOutcomes, unconfirmedRows } from '../server/move-outcomes.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const command = { id: 'cmd', type: 'commandExecution', command: 'private command' }
const file = { id: 'file', type: 'fileChange', changes: [{ path: 'guide.md', diff: 'private patch' }] }

async function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Guide', '/fixture', 'main')
  seed.workers = ['A', 'B', 'C'].map((name) => ({ id: name, name, codex: name, chat: [] }))
  db.save(seed)
  const starts = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    answer() {},
    async rpc(method, params) {
      if (method !== 'turn/start') return {}
      starts.push(params)
      return { turn: { id: id() } }
    },
  })
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: true }) })
  c.bind = async () => {}
  const [p] = c.projects
  const [w] = p.workers
  const act = async (type, data) => {
    const result = await c.action({ project: p.id, type, key: id(), ...data })
    await flush()
    return result
  }
  await act('task', { worker: w.id, title: 'Publish guide' })
  const [task] = p.tasks
  const event = (item, completed = false, turnId = w.run.turn) =>
    client.emit('event', {
      method: completed ? 'item/completed' : 'item/started',
      params: { threadId: w.codex, turnId, item },
    })
  const permission = async (item, answer) => {
    client.emit('request', {
      id: id(),
      method: 'item/' + item.type + '/requestApproval',
      params: {
        threadId: w.codex,
        turnId: w.run.turn,
        itemId: item.id,
        command: item.command,
        kind: item.kind,
      },
    })
    await act('resolve', { id: p.issues[0].id, answer })
  }
  const finish = (status, items) => c.finish(p, w, { id: w.run.turn, status, items })
  function review(type, worker = 'B') {
    const [project] = c.snapshot().projects
    const [current] = project.tasks
    const expectedOwner = project.workers.find((row) => row.id === worker).missionVersion
    const outcomes = moveOutcomes(project, current, worker, expectedOwner, type)
    return {
      id: task.id,
      worker,
      expectedOwner,
      expectedAssignmentVersion: current.assignmentVersion,
      ...(type === 'editTask' && { title: task.title }),
      ...(outcomes && { reviewedOutcomes: outcomes.review }),
    }
  }
  function resume(type) {
    const [project] = c.snapshot().projects
    const [current] = project.tasks
    const issue = project.issues.find((i) => !i.closed && i.task === current.id)
    return {
      ...(type === 'resolve' ? { id: issue.id, answer: 'Resume' } : { id: current.id }),
      expectedAssignmentVersion: current.assignmentVersion,
      expectedAttemptId: current.attempts.at(-1).id,
      reviewedOutcomes: resumeOutcomes(project, current)?.review,
    }
  }
  return { client, p, task, act, event, permission, finish, review, resume, starts }
}

test('an inconclusive action holds either move path, including before a retry can start', async (t) => {
  const f = await fixture(t)
  const { task, act, event, permission, finish, review, starts } = f
  event(command)
  await permission(command, 'Allow once')
  event(command)
  event({ ...command, exitCode: 0 }, true, 'other-turn')
  event({ ...file, id: command.id, status: 'completed' }, true)
  event(file)
  await finish('failed')
  assert.equal(task.attempts[0].unconfirmed.length, 2)
  assert.doesNotMatch(JSON.stringify(task.attempts), /private command|private patch/)
  for (const type of ['editTask', 'reassign']) {
    const request = review(type)
    await assert.rejects(act(type, { ...request, reviewedOutcomes: undefined }), /unconfirmed actions/)
    await assert.rejects(
      act(type, { ...review(type, 'C'), reviewedOutcomes: request.reviewedOutcomes }),
      /unconfirmed actions/,
    )
  }
  const old = review('reassign')
  assert.equal(starts.length, 1)
  assert.equal(task.worker, 'A')
  await act('resume', f.resume('resume'))
  event(command)
  await finish('failed')
  assert.equal(review('reassign').expectedAssignmentVersion, old.expectedAssignmentVersion)
  await assert.rejects(act('reassign', old), /unconfirmed actions/)
  assert.equal(task.worker, 'A')
  const edit = review('editTask')
  assert.doesNotMatch(JSON.stringify(edit), /private command|private patch/)
  await act('editTask', edit)
  assert.equal(task.worker, 'B')
  assert.equal(task.status, 'failed')
  assert.equal(starts.length, 2)
})

test('terminal items, unrelated tools, declines and checkout dirt alone do not change a clear move', async (t) => {
  const { task, act, event, permission, finish, starts } = await fixture(t)
  event({ type: 'webSearch', id: 'search' })
  event(command)
  await permission(command, 'Allow once')
  event({ ...command, status: 'completed', exitCode: 0, aggregatedOutput: 'private output' }, true)
  event(command)
  event(file)
  await permission(file, 'Decline')
  const other = { ...file, id: 'other' }
  event(other)
  await finish('interrupted', [{ ...other, status: 'completed' }])
  assert.equal(task.attempts[0].unconfirmed, undefined)
  await act('reassign', { id: task.id, worker: 'B' })
  assert.equal(task.worker, 'B')
  assert.equal(starts.length, 2)
  assert.doesNotMatch(JSON.stringify(starts[1]), /private command|private patch|private output/)
})

test('an action started during a live move keeps the confirmed interruption on its original worker', async (t) => {
  const { task, act, event, finish, review, starts } = await fixture(t)
  await act('reassign', review('reassign'))
  event(file)
  await finish('interrupted')
  assert.equal(task.status, 'interrupted')
  assert.equal(task.worker, 'A')
  assert.equal(starts.length, 1)
  const move = review('reassign')
  assert.ok(move.reviewedOutcomes)
  await act('reassign', move)
  assert.equal(task.worker, 'B')
  assert.equal(starts.length, 2)
  assert.doesNotMatch(JSON.stringify(starts[1]), /private patch|reviewedOutcomes/)
})

for (const type of ['reassign', 'resume', 'resolve'])
  test(type + ' revalidates the reviewed event IDs after the stop history lookup', async (t) => {
    const { task, client, act, event, review, resume, starts } = await fixture(t)
    event(command)
    await act('interrupt', { worker: 'A', id: task.id })
    client.emit('offline', 'Connection lost')
    const request = type === 'reassign' ? review(type) : resume(type)
    assert.ok(request.reviewedOutcomes)
    const [attempt] = task.attempts
    const lookup = Promise.withResolvers()
    const listed = Promise.withResolvers()
    let probes = 0
    client.rpc = async (method) => {
      probes++
      if (method === 'thread/read') return { thread: { id: 'A', cwd: '/fixture', status: { type: 'idle' } } }
      assert.equal(method, 'thread/turns/list')
      listed.resolve()
      return lookup.promise
    }
    await assert.rejects(act(type, { ...request, reviewedOutcomes: undefined }), /unconfirmed actions/)
    assert.equal(probes, 0)
    const pending = assert.rejects(act(type, request), /unconfirmed actions/)
    await listed.promise
    // A different receipt for the same attempt, kind and timestamp invalidates
    // consent even when neither the assignment version nor the count changed.
    attempt.unconfirmed[0].event = id()
    lookup.resolve({ data: [{ id: attempt.turn, status: 'interrupted' }] })
    await pending
    assert.equal(task.worker, 'A')
    assert.equal(starts.length, 1)
  })

test('declining terminal input cannot settle a command without a result', async (t) => {
  const { task, act, event, permission, finish } = await fixture(t)
  event(command)
  await permission({ ...command, kind: 'writeStdin' }, 'Decline')
  await finish('failed')
  assert.deepEqual(
    task.attempts[0].unconfirmed.map((row) => row.kind),
    ['command'],
  )
  await assert.rejects(act('reassign', { id: task.id, worker: 'B' }), /unconfirmed actions/)
})

test('safety evidence survives native ID collisions, late starts and the live activity limit', async (t) => {
  const { task, act, event, finish } = await fixture(t)
  event(command)
  event({ ...command, status: 'completed' }, true)
  event(command)
  event({ ...file, id: command.id })
  // Web searches fill the transient activity map without adding task records.
  for (let i = 0; i < 4096; i++) event({ type: 'webSearch', id: String(i) })
  event({ ...command, id: 'later' })
  event({ ...command, id: 'later' })
  event({ ...command, id: 'early', status: 'completed' }, true)
  event({ ...command, id: 'early' })
  await finish('interrupted')
  assert.deepEqual(
    task.attempts[0].unconfirmed.map((row) => row.kind),
    ['file', 'command'],
  )
  await assert.rejects(act('reassign', { id: task.id, worker: 'B' }), /unconfirmed actions/)
})

for (const [type, status] of [
  ['resume', 'failed'],
  ['resolve', 'interrupted'],
]) {
  test(type + ' requires an exact current review before retrying once', async (t) => {
    const { task, act, event, finish, p, starts, resume, review } = await fixture(t)
    event(command)
    event(file)
    await finish(status)
    const request = resume(type)
    assert.ok(request.reviewedOutcomes)
    assert.doesNotMatch(JSON.stringify(request), /private command|private patch|guide\.md/)
    const [issue] = p.issues
    const before = JSON.stringify(p)
    for (const [change, reason] of [
      [{ reviewedOutcomes: undefined }, /unconfirmed actions/],
      [{ reviewedOutcomes: review('reassign').reviewedOutcomes }, /unconfirmed actions/],
      [{ expectedAssignmentVersion: undefined }, /review is incomplete/],
      [{ expectedAssignmentVersion: id() }, /assignment changed/],
      [{ expectedAttemptId: undefined }, /newer attempt/],
      [{ expectedAttemptId: id() }, /newer attempt/],
    ])
      await assert.rejects(act(type, { ...request, ...change }), reason)
    assert.equal(JSON.stringify(p), before)
    const [attempt] = task.attempts
    const actions = attempt.unconfirmed
    delete attempt.unconfirmed
    await assert.rejects(act(type, request), /unconfirmed actions/)
    attempt.unconfirmed = actions
    actions[0].event = id()
    await assert.rejects(act(type, request), /unconfirmed actions/)
    assert.equal(task.status, status)
    assert.ok(!issue.closed)
    assert.equal(starts.length, 1)
    const taskRequest = resume('resume')
    const fresh = { ...resume(type), key: id() }
    await act(type, fresh)
    await assert.rejects(act('resume', taskRequest), /interrupted or failed/)
    await act(type, fresh)
    await assert.rejects(act(type, { ...request, key: fresh.key }), /different action/)
    assert.ok(issue.closed)
    assert.equal(starts.length, 2)
    assert.equal(task.attempts.length, 2)
    assert.doesNotMatch(JSON.stringify(starts[1]), /private command|private patch|reviewedOutcomes/)
  })
}

test('Dismiss leaves unconfirmed actions on the task for a later Resume', async (t) => {
  const { p, task, event, finish, act, starts } = await fixture(t)
  event(command)
  await finish('failed')
  await act('resolve', { id: p.issues[0].id, answer: 'Dismiss' })
  assert.equal(p.issues[0].closed, 'Dismiss')
  await assert.rejects(act('resume', { id: task.id }), /unconfirmed actions/)
  assert.equal(starts.length, 1)
})

test('worker context skips current work and stops at completion, Resume is scoped to stopped real tasks', () => {
  const action = { event: 'current', kind: 'command', at: 1 }
  const attempt = { id: 'failed', status: 'failed', unconfirmed: [action] }
  const task = {
    status: 'working',
    attempts: [
      { status: 'interrupted', unconfirmed: [action] },
      { status: 'completed' },
      attempt,
      { status: 'working', unconfirmed: [action] },
    ],
  }
  assert.deepEqual(unconfirmedRows(task), [{ index: 2, attempt, action }])
  assert.equal(resumeOutcomes({}, task), undefined)
  task.attempts.pop()
  task.status = 'failed'
  assert.equal(resumeOutcomes({ demo: true }, task), undefined)
  assert.deepEqual(resumeOutcomes({}, task).rows, unconfirmedRows(task))
})
