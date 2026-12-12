import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject, id } from '../server/store.mjs'

// A real queued peer question must stay held when detaching releases the only slot.
async function detached(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Stop review', '/fixture', 'main')
  const workers = ['Lead', 'Peer', 'Builder']
  p.workers = workers.map((name) => ({ id: name, name, codex: 'remote-' + name, chat: [] }))
  db.save(p)
  const starts = [],
    interrupts = [],
    reads = []
  const threadId = p.workers[0].codex
  const turnId = id()
  let c, client, status
  async function restart() {
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      if (method === 'turn/start') {
        starts.push(params.threadId)
        return { turn: { id: starts.length === 1 ? turnId : id() } }
      }
      if (method === 'turn/interrupt') {
        interrupts.push(params)
        throw Object.assign(new Error('No acknowledgement'), { code: 'CODEX_RPC_TIMEOUT' })
      }
      if (method === 'thread/read') {
        reads.push({ thread: params.threadId, status })
        if (!status) throw new Error('History unavailable')
        const type = status === 'inProgress' ? 'active' : 'idle'
        return { thread: { id: threadId, cwd: p.cwd, status: { type } } }
      }
      if (method === 'thread/turns/list') return { data: [{ id: turnId, status }] }
      return {}
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {}
    client.emit('ready')
    await flush()
  }
  const view = () => c.snapshot().projects[0]
  const act = async (type, data) => {
    await c.action({ project: p.id, key: id(), type, ...data })
    await flush()
  }
  await restart()
  await act('usageLimits', { concurrent: 1, turns: 0, peer: 0 })
  await act('task', { worker: 'Lead', title: 'Build API' })
  const task = view().tasks[0].id
  let response
  client.answer = (_, result) => (response = result)
  const questionData = { to: 'Peer', kind: 'question', text: 'Which contract?' }
  client.emit('request', {
    id: id(),
    method: 'item/tool/call',
    params: { threadId, turnId, callId: id(), tool: 'relay_send', arguments: questionData },
  })
  await flush()
  assert.equal(response.success, true)
  const question = view().messages[0].id
  await assert.rejects(act('cancel', { id: task, expectedTurnId: turnId }), /confirm the stop/)
  const stop = view().issues.find((i) => i.kind === 'stop' && !i.closed)
  await act('resolve', {
    id: stop.id,
    expectedTurnId: turnId,
    expectedStopRevision: stop.stopRevision ?? 0,
    answer: 'Detach for review',
  })
  const review = view().issues.find((i) => i.kind === 'interrupted' && !i.closed)
  assert.deepEqual(reads, [{ thread: threadId, status: undefined }])
  status = 'inProgress'
  const held = () => {
    const state = view()
    assert.deepEqual(state.issues.find((i) => i.id === review.id && !i.closed)?.stop.questions, [question])
    assert.equal(state.workers[0].run, null)
    const [m] = state.messages
    assert.equal(m.id, question)
    assert.equal(m.state, 'sent')
    assert.ok(!m.attempt && !m.dismissed && !m.failed)
    const [assignment] = state.tasks
    assert.equal(assignment.status, 'interrupted')
    assert.equal(assignment.title, 'Build API')
    assert.equal(assignment.worker, 'Lead')
    assert.deepEqual(starts, [threadId])
    assert.deepEqual(interrupts, [{ threadId, turnId }])
    assert.equal(state.usage.roots[0].total, 1)
  }
  const check = () =>
    c.action({
      key: id(),
      project: p.id,
      type: 'readRecovery',
      worker: 'Lead',
      task,
      attempt: view().tasks[0].attempts.at(-1).id,
    })
  return {
    db,
    restart,
    act,
    view,
    held,
    review,
    starts,
    reads,
    check,
    task,
    get client() {
      return client
    },
    dismiss: () => act('resolve', { id: review.id, answer: 'Dismiss' }),
    unavailable: () => (status = undefined),
    ended: () => (status = 'interrupted'),
  }
}

for (const path of ['Dismiss', 'Resume', 'resume', 'cancel', 'editTask', 'editTask with move', 'reassign']) {
  const label = path === 'resume' ? 'Task Resume' : path === 'Resume' ? 'Inbox Resume' : path
  test(label + ' cannot release a detached task while its original turn is active', async (t) => {
    const f = await detached(t)
    const [task] = f.view().tasks
    const expectedAssignmentVersion = task.assignmentVersion
    const target = { id: task.id, expectedAssignmentVersion }
    const resume = { expectedAssignmentVersion, expectedAttemptId: task.attempts.at(-1).id }
    const attempt = () => {
      if (path === 'Dismiss') return f.act('resolve', { id: f.review.id, answer: path })
      if (path === 'Resume') return f.act('resolve', { id: f.review.id, answer: path, ...resume })
      if (path === 'resume') return f.act('resume', { id: task.id, ...resume })
      const worker = path === 'cancel' || path === 'editTask' ? 'Lead' : 'Builder'
      if (path.startsWith('editTask')) return f.act('editTask', { ...target, worker, title: 'New goal' })
      return f.act(path, { ...target, expectedTurnId: null, worker })
    }
    for (const phase of ['detached', 'restarted']) {
      if (phase === 'restarted') await f.restart()
      f.held()
      await assert.rejects(attempt(), /active|running/i)
      await flush()
      f.held()
    }

    // The identical request with a fresh action key is valid once the exact turn has ended.
    f.ended()
    await attempt()
    assert.ok(f.reads.every(({ thread }) => thread === 'remote-Lead'))
    assert.ok(f.reads.some(({ status }) => status === 'inProgress'))
    assert.equal(f.reads.at(-1).status, 'interrupted')
    const [updated] = f.view().tasks
    if (path.toLowerCase() === 'resume') {
      assert.deepEqual(f.starts, ['remote-Lead', 'remote-Peer'])
      assert.equal(f.view().messages[0].state, 'received')
    } else if (path === 'reassign' || path === 'editTask with move') assert.equal(updated.worker, 'Builder')
    else if (path === 'editTask') assert.equal(updated.title, 'New goal')
    else assert.ok(f.view().messages[0].dismissed)
  })
}

test('a positive thread read survives lost history, a different tab and a restart', async (t) => {
  const f = await detached(t)
  await f.act('task', { worker: 'Lead', title: 'Queued release notes' })
  const rpc = f.client.rpc
  f.client.rpc = async (method, params) => {
    if (method === 'thread/turns/list') throw new Error('Lost history')
    return rpc(method, params)
  }
  const report = await f.check()
  assert.equal(report.state, 'unknown')
  assert.equal(report.threadActive, true)
  f.unavailable()
  await assert.rejects(f.dismiss(), /active/)
  await f.restart()
  await assert.rejects(f.act('resume', { id: f.task }), /active/)
  f.held()
  f.ended()
  await f.dismiss()
  assert.ok(f.view().messages[0].dismissed)
  assert.deepEqual(f.starts, ['remote-Lead', 'remote-Lead'])
  assert.equal(
    f.view().workers[0].run.task,
    f.view().tasks.find((t) => t.title === 'Queued release notes').id,
  )
  await assert.rejects(f.dismiss(), /already resolved/)
  assert.equal(f.starts.length, 2)
})

test('a bounded release check retains an active signal even if the history page hangs', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = await detached(t)
  const rpc = f.client.rpc
  f.client.rpc = (method, params) =>
    method === 'thread/turns/list' ? new Promise(() => {}) : rpc(method, params)
  const release = assert.rejects(f.dismiss(), /active/)
  await flush()
  t.mock.timers.tick(3000)
  await release
  f.unavailable()
  await f.restart()
  await assert.rejects(f.dismiss(), /active/)
  f.held()
})

test('an older terminal reply cannot erase a concurrent active observation or race a task edit', async (t) => {
  const f = await detached(t)
  const gate = Promise.withResolvers()
  const rpc = f.client.rpc
  f.client.rpc = (method, params) => {
    if (method === 'thread/read') {
      f.client.rpc = rpc
      return gate.promise
    }
    return rpc(method, params)
  }
  const release = assert.rejects(f.dismiss(), /active/)
  await flush()
  await assert.rejects(f.act('cancel', { id: f.task }), /already in progress/)
  assert.ok((await f.check()).threadActive)
  f.ended()
  gate.resolve({ thread: { id: 'remote-Lead', cwd: '/fixture', status: { type: 'idle' } } })
  await release
  f.held()
  await f.dismiss()
  assert.ok(f.view().messages[0].dismissed)
})

test('a connection change invalidates a pending owner edit even with terminal evidence', async (t) => {
  const f = await detached(t)
  f.ended()
  const gate = Promise.withResolvers()
  const rpc = f.client.rpc
  f.client.rpc = async (method, params) => {
    if (method === 'thread/turns/list') await gate.promise
    return rpc(method, params)
  }
  const move = assert.rejects(
    f.act('editTask', { id: f.task, title: 'Move project', worker: 'Builder' }),
    /changed/,
  )
  await flush()
  f.client.emit('offline', 'Reconnecting')
  f.client.emit('ready')
  gate.resolve()
  await move
  f.held()
})

test('unavailable history requires deliberate recovery rather than implicit question retirement', async (t) => {
  const f = await detached(t)
  f.unavailable()
  for (const type of ['cancel', 'reassign', 'editTask'])
    await assert.rejects(
      f.act(type, { id: f.task, worker: 'Builder', title: 'Move' }),
      /Resume or Dismiss.*queued work/,
    )
  f.held()
  assert.match(f.review.reason, /verify the turn has stopped.*queued work/i)
  await f.dismiss()
  assert.ok(f.view().messages[0].dismissed)
})

test('mismatched thread or checkout cannot substitute for unavailable history', async (t) => {
  const f = await detached(t)
  for (const thread of [
    { id: 'other', cwd: '/fixture' },
    { id: 'remote-Lead', cwd: '/wrong' },
  ]) {
    f.client.rpc = async () => ({ thread })
    await assert.rejects(f.dismiss(), /thread or checkout changed/)
    f.held()
  }
})

test('an older saved stop binds the recorded attempt even without new hold metadata', async (t) => {
  const f = await detached(t)
  const [p] = f.db.load()
  const review = p.issues.find((i) => i.id === f.review.id)
  review.stop = { kind: 'cancel', questions: review.stop.questions }
  f.db.save(p)
  await f.restart()
  await assert.rejects(f.dismiss(), /active/)
  f.held()
  f.ended()
  await f.dismiss()
  assert.ok(f.view().messages[0].dismissed)
})

test('a rebound worker cannot query a different thread to release its original stop', async (t) => {
  const f = await detached(t)
  const [p] = f.db.load()
  p.workers[0].codex = 'replacement'
  f.db.save(p)
  await f.restart()
  f.ended()
  const count = f.reads.length
  await assert.rejects(f.dismiss(), /no longer matches/)
  assert.equal(f.reads.length, count)
  f.held()
})
