import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Ledger', '/fixture', 'main')
  seed.workers = ['A', 'B', 'C'].map((id) => ({ id, name: id, codex: id, chat: [] }))
  db.save(seed)
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  const starts = [],
    interrupts = []
  const inputs = new Map()
  client.rpc = async (method, args) => {
    if (method === 'turn/interrupt') interrupts.push(args.turnId)
    if (method !== 'turn/start') return {}
    starts.push(args.threadId)
    const turn = { id: id() }
    inputs.set(turn.id, {
      id: id(),
      type: 'userMessage',
      clientId: args.clientUserMessageId,
      content: args.input,
    })
    return { turn }
  }
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', revision: 'a'.repeat(40), dirty: false }),
  })
  c.bind = async () => {}
  const [p] = c.projects
  const act = async (type, fields) => {
    const result = await c.action({ project: p.id, type, key: id(), ...fields })
    await flush()
    return result
  }
  const finish = async (w, status = 'completed') => {
    await c.finish(p, w, { id: w.run.turn, status })
    await flush()
  }
  const failWrite = async (action, table = 'history') => {
    db.db.exec(
      'CREATE TEMP TRIGGER reject_request BEFORE INSERT ON ' +
        table +
        " BEGIN SELECT RAISE(ABORT,'write unavailable'); END",
    )
    await assert.rejects(action(), /write unavailable/)
    db.db.exec('DROP TRIGGER reject_request')
  }
  const view = () => c.snapshot().projects[0]
  const reconnect = async () => {
    client.online = false
    client.emit('offline', 'Disconnected')
    client.online = true
    client.emit('ready')
    await flush()
  }
  return { db, p, starts, act, finish, failWrite, interrupts, view, client, inputs, reconnect }
}

async function recoverForReview(f, task) {
  const { client, p, act, inputs, failWrite } = f
  const { id: attempt, turn } = task.attempts.at(-1)
  const final = { id: id(), type: 'agentMessage', phase: 'final_answer', text: 'Checked.' }
  const rpc = client.rpc
  client.rpc = async (method, params) => {
    if (method === 'thread/read') return { thread: { id: 'A', cwd: p.cwd, status: { type: 'idle' } } }
    if (method === 'thread/turns/list') return { data: [{ id: turn, status: 'completed' }] }
    if (method === 'thread/items/list')
      return { data: [final, inputs.get(turn)].map((item) => ({ turnId: turn, item })) }
    return rpc(method, params)
  }
  const scope = {
    worker: 'A',
    task: task.id,
    attempt,
    turn,
    expectedAssignmentVersion: task.assignmentVersion,
  }
  const { review, eligible, reason } = await act('reviewRecovery', scope)
  assert.equal(eligible, true, reason)
  const request = { ...scope, review, key: id() }
  // The recovery transaction itself already rolls back a failed history insert.
  await failWrite(() => act('recoverResult', request))
  const issue = await act('recoverResult', request)
  assert.equal(await act('recoverResult', request), issue)
  return issue
}

for (const path of ['Task Resume', 'Inbox Resume', 'Revise recovered result', 'Accept recovered result']) {
  test(path + ' cannot spend the final mission turn after a rejected save', async (t) => {
    const f = fixture(t)
    const { reconnect, view, starts, act, failWrite, db } = f
    await act('usageLimits', { concurrent: 1, turns: 2, peer: 1 })
    await act('launchMission', {
      missionId: 'release',
      goal: 'Ship',
      turnLimit: 2,
      steps: [
        { id: 'audit', worker: 'A', title: 'Audit', deps: [] },
        { id: 'publish', worker: 'B', title: 'Publish', deps: ['audit'] },
      ],
    })
    await reconnect()
    const task = view().tasks.find((x) => x.worker === 'A')
    const hold = view().issues.find((i) => !i.closed && i.task === task.id)
    const expected = {
      expectedAttemptId: task.attempts.at(-1).id,
      expectedAssignmentVersion: task.assignmentVersion,
    }
    const key = id()
    const accept = path === 'Accept recovered result'
    const revise = path === 'Revise recovered result'
    const issue = accept || revise ? await recoverForReview(f, task) : hold.id
    const retry = () => {
      if (path === 'Task Resume') return act('resume', { id: task.id, key, ...expected })
      if (path === 'Inbox Resume') return act('resolve', { id: issue, key, answer: 'Resume', ...expected })
      return act(
        'resolve',
        revise
          ? { id: issue, key, revise: true, answer: 'Please check again.' }
          : { id: issue, key, answer: 'Accept result' },
      )
    }
    const before = db.load()
    await failWrite(retry)
    assert.deepEqual(db.load(), before)
    await reconnect()
    const { usage, issues } = view()
    assert.deepEqual(
      { starts, charged: usage.missions[0].total, pending: issues.some((i) => i.id === issue && !i.closed) },
      { starts: ['A'], charged: 1, pending: true },
    )
    await retry()
    await retry()
    assert.deepEqual(starts, ['A', accept ? 'B' : 'A'])
    assert.equal(view().usage.missions[0].total, 2)
  })
}

test('a rejected reassignment of a capacity-held task cannot spend a turn on the new worker', async (t) => {
  const { db, p, starts, act, finish, failWrite, view } = fixture(t)
  await act('usageLimits', { concurrent: 1, turns: 1, peer: 0 })
  await act('launchMission', {
    missionId: 'ship',
    goal: 'Release',
    turnLimit: 2,
    steps: ['A', 'B'].map((worker) => ({ id: worker, worker, title: 'Check ' + worker, deps: [] })),
  })
  const held = view().tasks.find((t) => t.worker === 'B')
  assert.deepEqual(starts, ['A'])
  assert.deepEqual(
    view().usage.waits.map((w) => [w.task, w.kind]),
    [[held.id, 'capacity']],
  )
  await failWrite(() =>
    act('reassign', {
      id: held.id,
      expectedAssignmentVersion: held.assignmentVersion,
      worker: 'C',
      expectedWorker: 'B',
      expectedStatus: 'queued',
      expectedTurnId: null,
    }),
  )
  assert.equal(db.load()[0].tasks.find((x) => x.id === held.id).worker, 'B')
  await finish(p.workers[0])
  assert.deepEqual({ starts, charged: view().usage.missions[0].total }, { starts: ['A', 'B'], charged: 2 })
  assert.equal(db.load()[0].usage.workers['worker:C'], undefined)
})

test('an independent interruption cannot apply a move that failed to save', async (t) => {
  const { p, starts, act, finish, failWrite, interrupts, view } = fixture(t)
  await act('usageLimits', { concurrent: 1, turns: 2, peer: 0 })
  const task = await act('task', { worker: 'A', title: 'Active' })
  const move = {
    id: task,
    worker: 'B',
    expectedAssignmentVersion: view().tasks[0].assignmentVersion,
    expectedWorker: 'A',
    expectedStatus: 'working',
    expectedTurnId: p.workers[0].run.turn,
  }
  await failWrite(() => act('reassign', move), 'projects')
  assert.deepEqual(interrupts, [])
  await finish(p.workers[0], 'interrupted')
  assert.deepEqual(
    { starts, owner: view().tasks[0].worker, charged: view().usage.roots[0].total },
    { starts: ['A'], owner: 'A', charged: 1 },
  )
})

test('a rejected move of a live assignment leaves the original turn stoppable on exact retry', async (t) => {
  const { db, p, act, failWrite, interrupts, starts, finish, view } = fixture(t)
  await act('usageLimits', { concurrent: 1, turns: 1, peer: 0 })
  const task = await act('task', { worker: 'A', title: 'Active' })
  const turn = p.workers[0].run.turn
  const move = {
    key: id(),
    id: task,
    expectedAssignmentVersion: view().tasks[0].assignmentVersion,
    worker: 'B',
    expectedWorker: 'A',
    expectedTurnId: turn,
    expectedStatus: 'working',
  }
  await failWrite(() => act('reassign', move), 'projects')
  assert.equal(db.load()[0].workers[0].run.stop, undefined)
  assert.deepEqual(interrupts, [])
  await act('reassign', move)
  await act('reassign', move)
  assert.deepEqual(interrupts, [turn])
  await finish(p.workers[0], 'interrupted')
  assert.deepEqual(starts, ['A'])
  assert.deepEqual(
    view().usage.waits.map((w) => [w.worker, w.task, w.kind]),
    [['B', task, 'turns']],
  )
})
