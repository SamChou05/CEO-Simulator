import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { moveOutcomes, resumeOutcomes } from '../server/move-outcomes.mjs'
import { briefReceipt } from '../server/project-brief.mjs'
import { requestDigest } from '../server/request-digest.mjs'
import { Store, makeProject, id } from '../server/store.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Stops', '/fixture', 'main')
  project.workers = ['A', 'B'].map((name) => ({ name, id: name, codex: name, chat: [] }))
  db.save(project)
  const starts = [],
    interrupts = []
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.rpc = async (method, params) => {
    if (method === 'turn/start') {
      starts.push(params.threadId)
      return { turn: { id: 'turn-' + starts.length } }
    }
    if (method === 'turn/interrupt') {
      interrupts.push(params.turnId)
      return client.stop?.promise
    }
    if (method === 'thread/archive') return client.archive?.promise
    return {}
  }
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async () => {}
  const [p] = c.projects
  const [a, b] = p.workers
  const act = async (type, params) => {
    const value = await c.action({ project: p.id, type, key: id(), ...params })
    await flush()
    return value
  }
  const assign = () => act('task', { worker: 'A', title: 'Build API' })
  const finish = async (status, turn = a.run.turn) => {
    client.emit('event', {
      method: 'turn/completed',
      params: { threadId: a.codex, turn: { id: turn, status } },
    })
    await flush()
  }
  const reload = () => new Coordinator(db, new EventEmitter())
  const restart = () => reload().projects[0]
  return { p, a, b, c, client, starts, interrupts, act, assign, finish, restart, reload }
}

function reviewedMove(f, taskId) {
  const [view] = f.c.snapshot().projects
  const task = view.tasks.find((row) => row.id === taskId)
  const [source, destination] = view.workers
  return {
    key: id(),
    id: taskId,
    worker: destination.id,
    expectedOwner: destination.missionVersion,
    expectedWorker: task.worker,
    expectedStatus: task.status,
    expectedAssignmentVersion: task.assignmentVersion,
    expectedTurnId: source.run?.task === taskId ? source.run.turn : null,
  }
}

function pendingStopLookup(f, original, status = 'interrupted') {
  const lookup = Promise.withResolvers()
  const rpc = f.client.rpc
  f.client.rpc = async (method, params) => {
    if (method === 'thread/read') return lookup.promise
    if (method === 'thread/turns/list') return { data: [{ id: original.expectedTurnId, status }] }
    return rpc(method, params)
  }
  return () => lookup.resolve({ thread: { id: 'A', cwd: f.p.cwd, status: { type: 'idle' } } })
}

for (const inbox of [false, true]) {
  test(
    (inbox ? 'Inbox' : 'Task') + ' stale Resume preserves a known active stop and its held question',
    async (t) => {
      const f = fixture(t)
      await f.act('usageLimits', { concurrent: 1, turns: 0, peer: 0 })
      const task = await f.assign()
      const threadId = f.a.codex
      const turnId = f.a.run.turn
      f.client.answer = () => {}
      f.client.emit('request', {
        id: id(),
        method: 'item/tool/call',
        params: {
          threadId,
          turnId,
          callId: id(),
          tool: 'relay_send',
          arguments: { to: 'B', kind: 'question', text: 'Which API?' },
        },
      })
      await flush()
      const [question] = f.p.messages
      f.client.emit('event', {
        method: 'item/started',
        params: { threadId, turnId, item: { type: 'commandExecution', id: 'cmd', command: 'private' } },
      })
      await f.act('interrupt', { worker: 'A', id: task, expectedTurnId: turnId })
      f.client.emit('offline', 'Lost interrupt confirmation')
      const issue = f.p.issues.find((i) => i.stop)
      assert.deepEqual(issue.stop.questions, [question.id])

      let status = 'inProgress'
      const rpc = f.client.rpc
      f.client.rpc = async (method, params) => {
        if (method === 'thread/read') {
          if (!status) throw new Error('History unavailable')
          return {
            thread: {
              id: threadId,
              cwd: f.p.cwd,
              status: { type: status === 'inProgress' ? 'active' : 'idle' },
            },
          }
        }
        if (method === 'thread/turns/list') return { data: [{ id: turnId, status }] }
        return rpc(method, params)
      }
      const reviewed = () => {
        const [view] = f.c.snapshot().projects
        const [current] = view.tasks
        return {
          expectedAssignmentVersion: current.assignmentVersion,
          expectedAttemptId: current.attempts.at(-1).id,
          reviewedOutcomes: resumeOutcomes(view, current).review,
        }
      }
      const resume = (review = reviewed()) => {
        return inbox
          ? f.act('resolve', { id: issue.id, answer: 'Resume', ...review })
          : f.act('resume', { id: task, ...review })
      }
      await assert.rejects(resume(), /active thread/)
      assert.equal(issue.stop.active, true)
      // A terminal lookup cannot clear the live hold if the release is rejected.
      status = 'interrupted'
      await assert.rejects(resume({ ...reviewed(), expectedAttemptId: 'stale' }))
      assert.equal(issue.stop.active, true)
      await assert.rejects(resume({ ...reviewed(), reviewedOutcomes: 'stale' }))
      // Even a valid review must keep the hold if publishing the decision fails.
      let activeAfterWrite
      const save = t.mock.method(f.c.store, 'save', () => {
        // An unrelated save at the next microtask must still see the hold.
        queueMicrotask(() => {
          activeAfterWrite = issue.stop.active
        })
        throw new Error('Queue write failed')
      })
      await assert.rejects(resume(), /Queue write failed/)
      save.mock.restore()
      assert.equal(activeAfterWrite, true)
      assert.equal(issue.stop.active, true)
      status = undefined
      await assert.rejects(resume(), /active thread/)
      for (const p of [f.p, f.c.store.load()[0]]) {
        const held = p.issues.find((i) => i.id === issue.id)
        assert.ok(!held.closed && held.stop.active)
        assert.equal(p.tasks[0].status, 'interrupted')
        assert.equal(p.messages[0].state, 'sent')
        assert.ok(!p.messages[0].attempt && !p.messages[0].dismissed)
      }
      assert.deepEqual(f.starts, ['A'])
      status = 'interrupted'
      const request = { ...reviewed(), key: id() }
      await resume(request)
      await resume(request)
      assert.ok(issue.closed)
      assert.equal(question.state, 'received')
      assert.deepEqual(f.starts, ['A', 'B'])
    },
  )
}

test('a reviewed reassignment requires the exact unchanged destination before touching either queue', async (t) => {
  const f = fixture(t)
  f.b.name = 'Builder'
  const active = reviewedMove(f, await f.assign())
  const queued = reviewedMove(f, await f.assign())
  await assert.rejects(f.act('reassign', { ...active, worker: 'Builder' }), /destination/)
  await assert.rejects(f.act('reassign', { ...active, expectedOwner: null }), /destination/)
  f.p.workers.push({ ...f.b })
  await assert.rejects(f.act('reassign', active), /destination/)
  f.p.workers.pop()
  f.b.accountId = 'work'
  await assert.rejects(f.act('reassign', active), /destination agent changed/)
  await assert.rejects(f.act('reassign', queued), /destination agent changed/)
  assert.deepEqual(f.interrupts, [])
  assert.deepEqual(f.starts, ['A'])
  assert.deepEqual(
    f.p.tasks.map((task) => [task.worker, task.status]),
    [
      ['A', 'working'],
      ['A', 'queued'],
    ],
  )
  assert.equal(f.a.run.stop, undefined)
})

test('editing the assignee validates the reviewed destination before saving any field and binds retries', async (t) => {
  const f = fixture(t)
  await f.act('pause', { paused: true })
  f.b.name = 'Builder'
  const task = await f.assign()
  const { key, worker, expectedOwner, expectedAssignmentVersion } = reviewedMove(f, task)
  const edit = { key, id: task, worker, expectedOwner, expectedAssignmentVersion, title: 'Build and test' }
  const before = structuredClone(f.p.tasks)
  await assert.rejects(f.act('editTask', { ...edit, worker: 'Builder' }), /destination/)
  await assert.rejects(f.act('editTask', { ...edit, expectedOwner: null }), /destination/)
  f.b.instructions = 'Check the updated contract'
  await assert.rejects(f.act('editTask', edit), /destination agent changed/)
  assert.deepEqual(f.p.tasks, before)
  assert.equal(f.p.calls['action:' + key], undefined)

  const current = { ...edit, expectedOwner: reviewedMove(f, task).expectedOwner }
  assert.equal(await f.act('editTask', current), task)
  assert.equal(f.p.tasks[0].worker, 'B')
  assert.equal(f.p.tasks[0].title, current.title)
  f.b.instructions = 'Changed again after the edit'
  const saved = f.p.events.length
  assert.equal(await f.act('editTask', current), task)
  await assert.rejects(f.act('editTask', edit), /different action/)
  assert.equal(f.p.events.length, saved)
  assert.deepEqual(f.starts, [])

  // Legacy callers can still edit, but a receipt without a digest cannot
  // prove that a reviewed destination was part of the saved request.
  const unbound = id()
  f.p.calls['action:' + unbound] = { result: task }
  await assert.rejects(f.act('editTask', { ...current, key: unbound }), /cannot confirm/)
  await f.act('editTask', { id: task, worker: 'A', title: 'Legacy edit' })
  assert.equal(f.p.tasks[0].worker, 'A')
})

test('the move receipt pins the reviewed destination and replays without another interruption', async (t) => {
  const f = fixture(t)
  const request = reviewedMove(f, await f.assign())
  const gate = (f.client.stop = Promise.withResolvers())
  const first = f.act('reassign', request)
  const retry = f.act('reassign', request)
  const changed = { ...request, expectedOwner: '0'.repeat(64) }
  await assert.rejects(f.act('reassign', changed), /different action/)
  gate.resolve()
  await Promise.all([first, retry])
  await f.finish('interrupted')
  f.b.instructions = 'Changed since the move'
  await f.act('reassign', request)
  await assert.rejects(f.act('reassign', changed), /different action/)
  assert.deepEqual(f.starts, ['A', 'B'])
  assert.deepEqual(f.interrupts, [request.expectedTurnId])
})

test('previewed guidance is checked again after the interrupt and final checkout observation', async (t) => {
  const f = fixture(t)
  const task = await f.assign()
  const original = { ...reviewedMove(f, task), expectedMoveBrief: briefReceipt(f.p) }
  const after = Promise.withResolvers()
  f.c.observeCheckout = () => after.promise
  await f.act('reassign', original)
  await f.finish('interrupted')
  await f.act('note', { text: 'Keep the legacy route.', decision: true })
  after.resolve({ branch: 'main', dirty: false })
  await flush()
  const [issue] = f.p.issues
  assert.match(issue.reason, /shared context changed/i)
  assert.equal(issue.stop.reviewBrief, true)
  assert.equal(f.c.snapshot().projects[0].issues[0].stop.reviewBrief, true)
  // The copy on the issue is explanatory only. Neither retry path may
  // silently opt out of the current brief after a guarded move was held.
  issue.reason = 'Interrupted during a move.'
  for (const type of ['reassign', 'editTask']) {
    const retry = { ...reviewedMove(f, task), title: 'Revised API' }
    await assert.rejects(f.act(type, retry), /shared context changed/i)
    await assert.rejects(
      f.act(type, { ...retry, expectedMoveBrief: original.expectedMoveBrief }),
      /shared context changed/i,
    )
    assert.equal(f.p.calls['action:' + retry.key], undefined)
  }
  assert.equal(f.p.tasks[0].title, 'Build API')
  assert.equal(issue.stop.move, 'B')
  assert.equal(f.p.tasks[0].status, 'interrupted')
  assert.equal(f.p.tasks[0].worker, 'A')
  assert.deepEqual(f.starts, ['A'])
  // A lost response can replay the interrupt request but cannot retry the move.
  await f.act('reassign', original)
  assert.equal(f.restart().tasks[0].worker, 'A')
  assert.deepEqual(f.interrupts, [original.expectedTurnId])
  const finishLookup = pendingStopLookup(f, original)
  const review = () => ({ ...reviewedMove(f, task), expectedMoveBrief: briefReceipt(f.p) })
  const checking = f.act('reassign', review())
  await f.act('brief', { expectedRevision: 1, goals: 'Support both APIs', constraints: '', conventions: '' })
  finishLookup()
  await assert.rejects(checking, /shared context changed/i)
  assert.equal(f.p.tasks[0].worker, 'A')
  assert.ok(!issue.closed)
  const fresh = review()
  await f.act('reassign', fresh)
  await f.act('reassign', fresh)
  assert.equal(issue.closed, 'Reassigned')
  assert.equal(f.p.tasks[0].worker, 'B')
  assert.deepEqual(f.starts, ['A', 'B'])
})

test('restart during a reviewed stop preserves brief drift even without a matching failure reason', async (t) => {
  const f = fixture(t)
  const task = await f.assign()
  const move = { ...reviewedMove(f, task), expectedMoveBrief: briefReceipt(f.p) }
  await f.act('reassign', move)
  await f.act('brief', { expectedRevision: 1, goals: 'Support both APIs', constraints: '', conventions: '' })
  const c = f.reload()
  const [p] = c.projects
  assert.equal(p.issues[0].stop.reviewBrief, true)
  assert.equal(f.restart().issues[0].stop.reviewBrief, true)
  // A display name must not bypass the guard, including on a new destination.
  p.workers.push({ id: 'C', name: 'Other', codex: 'C', chat: [] })
  const act = (type, data) => c.action({ project: p.id, type, key: id(), id: task, ...data })
  for (const type of ['reassign', 'editTask']) {
    await assert.rejects(act(type, { worker: 'Other', title: 'Moved' }), /shared context changed/i)
  }
  pendingStopLookup({ client: c.client, p }, move)()
  c.client.online = c.client.signedIn = true
  await act('pause', { paused: true })
  // Same worker, separate assignment. The hold is scoped to the original task.
  const other = await c.action({
    project: p.id,
    type: 'task',
    key: id(),
    worker: 'A',
    title: 'Separate assignment',
  })
  await act('reassign', { id: other, worker: 'B' })
  assert.equal(p.tasks.find((t) => t.id === other).worker, 'B')
  await act('editTask', { worker: 'A', title: 'Updated in place' })
  assert.equal(p.tasks[0].title, 'Updated in place')
  assert.ok(!p.issues[0].closed)
  await assert.rejects(act('editTask', { worker: 'B', title: 'Moved' }), /shared context changed/i)
  const edit = {
    ...reviewedMove({ c }, task),
    expectedMoveBrief: briefReceipt(p),
    title: 'Moved with latest brief',
  }
  await act('editTask', edit)
  await act('editTask', edit)
  assert.equal(p.issues[0].closed, 'Reassigned')
  assert.equal(p.tasks[0].worker, 'B')
  assert.deepEqual(f.starts, ['A'])
})

for (const cause of ['disconnect', 'interrupt', 'failure']) {
  test('review of unconfirmed actions and current guidance are both required after ' + cause, async (t) => {
    const f = fixture(t)
    const task = await f.assign()
    const original = { ...reviewedMove(f, task), expectedMoveBrief: briefReceipt(f.p) }
    await f.act('reassign', original)
    f.client.emit('event', {
      method: 'item/started',
      params: {
        threadId: f.a.codex,
        turnId: f.a.run.turn,
        item: { id: 'edit', type: 'fileChange', changes: [{ path: 'api.js', diff: 'partial' }] },
      },
    })
    await f.act('note', { text: 'Revised API policy', decision: true })
    if (cause === 'disconnect') f.client.emit('offline', 'Disconnected mid-edit.')
    else await f.finish(cause === 'failure' ? 'failed' : 'interrupted')
    const [issue] = f.p.issues
    assert.equal(issue.kind, cause === 'failure' ? 'failed' : 'interrupted')
    assert.equal(issue.stop.reviewBrief, true)
    const retry = reviewedMove(f, task)
    const expectedMoveBrief = briefReceipt(f.p)
    const reviewedOutcomes = moveOutcomes(
      f.p,
      f.p.tasks[0],
      retry.worker,
      retry.expectedOwner,
      'reassign',
    ).review
    await assert.rejects(f.act('reassign', { ...retry, reviewedOutcomes }), /shared context changed/i)
    await assert.rejects(f.act('reassign', { ...retry, expectedMoveBrief }), /unconfirmed actions/i)
    assert.ok(!issue.closed)
    pendingStopLookup(f, original, issue.kind)()
    await f.act('reassign', { ...retry, reviewedOutcomes, expectedMoveBrief })
    assert.equal(issue.closed, 'Reassigned')
    assert.deepEqual(f.starts, ['A', 'B'])
  })
}

for (const changed of [false, true]) {
  test(
    'a failed turn rejects the late interrupt and retains a hold only for changed guidance · ' + changed,
    async (t) => {
      const f = fixture(t)
      const task = await f.assign()
      const request = { ...reviewedMove(f, task), expectedMoveBrief: briefReceipt(f.p) }
      const gate = (f.client.stop = Promise.withResolvers())
      const moving = assert.rejects(f.act('reassign', request), /ended before/)
      await flush()
      const after = Promise.withResolvers()
      f.c.observeCheckout = () => after.promise
      await f.finish('failed')
      gate.reject(new Error('Already ended'))
      await moving
      if (changed) await f.act('note', { text: 'New contract', decision: true })
      after.resolve({ branch: 'main', dirty: false })
      await flush()
      const saved = f.restart()
      assert.equal(saved.tasks[0].status, 'failed')
      assert.equal(saved.tasks[0].worker, 'A')
      assert.equal(saved.issues[0].kind, 'failed')
      if (changed) assert.equal(saved.issues[0].stop.reviewBrief, true)
      else assert.equal(saved.issues[0].stop, undefined)
      assert.deepEqual(f.starts, ['A'])
    },
  )
}

test('a stop with current guidance leaves a legacy move available despite its reason text', async (t) => {
  const f = fixture(t)
  const task = await f.assign()
  const move = { ...reviewedMove(f, task), expectedMoveBrief: briefReceipt(f.p) }
  await f.act('reassign', move)
  f.client.emit('offline', 'Shared context changed.')
  const [issue] = f.p.issues
  assert.equal(issue.stop.reviewBrief, undefined)
  pendingStopLookup(f, move)()
  await f.act('reassign', { id: task, worker: 'B' })
  assert.equal(issue.closed, 'Reassigned')
  assert.deepEqual(f.starts, ['A', 'B'])
})

for (const choice of ['Resume', 'Dismiss', 'Cancel']) {
  test('brief review leaves ' + choice + ' available after the original turn has stopped', async (t) => {
    const f = fixture(t)
    const task = await f.assign()
    const original = { ...reviewedMove(f, task), expectedMoveBrief: briefReceipt(f.p) }
    await f.act('reassign', original)
    await f.act('note', { text: 'Updated API', decision: true })
    await f.finish('interrupted')
    const [issue] = f.p.issues
    assert.equal(issue.stop.reviewBrief, true)
    pendingStopLookup(f, original)()
    if (choice === 'Cancel') await f.act('cancel', { id: task })
    else await f.act('resolve', { id: issue.id, answer: choice })
    assert.ok(issue.closed)
    assert.equal(f.p.tasks[0].worker, 'A')
    assert.deepEqual(f.starts, choice === 'Resume' ? ['A', 'A'] : ['A'])
    if (choice === 'Cancel') assert.equal(f.p.tasks[0].status, 'cancelled')
    if (choice === 'Dismiss') {
      await f.act('reassign', { id: task, worker: 'B' })
      assert.deepEqual(f.starts, ['A', 'B'])
    }
  })
}

test('an interrupt failure clears the preview guard, including a later move without a preview', async (t) => {
  const f = fixture(t)
  const task = await f.assign()
  const gate = (f.client.stop = Promise.withResolvers())
  const original = { ...reviewedMove(f, task), expectedMoveBrief: briefReceipt(f.p) }
  const pending = f.act('reassign', original)
  gate.reject(new Error('Interrupt rejected'))
  await assert.rejects(pending, /Interrupt rejected/)
  assert.equal(f.a.run.moveBrief, undefined)
  await f.act('note', { text: 'Use the new API.', decision: true })
  delete f.client.stop
  await f.act('reassign', reviewedMove(f, task))
  await f.finish('interrupted')
  assert.deepEqual(f.starts, ['A', 'B'])
  assert.deepEqual(f.p.issues, [])
})

test('a receipt from a server that ignored the preview cannot confirm the reviewed move', async (t) => {
  const f = fixture(t)
  const request = { ...reviewedMove(f, await f.assign()), expectedMoveBrief: briefReceipt(f.p) }
  const old = { ...request, type: 'reassign', project: f.p.id }
  f.p.calls['action:' + request.key] = { actionRequest: requestDigest(old), result: request.id }
  await assert.rejects(f.act('reassign', request), /different action/)
  assert.deepEqual(f.interrupts, [])
})

test('a changed destination during interruption or stop recovery needs a fresh review', async (t) => {
  const f = fixture(t)
  const task = await f.assign()
  const original = reviewedMove(f, task)
  const after = Promise.withResolvers()
  f.c.observeCheckout = () => after.promise
  await f.act('reassign', original)
  await f.finish('interrupted')
  f.b.role = 'Review only'
  after.resolve({ branch: 'main', dirty: false })
  await flush()
  const [issue] = f.p.issues
  assert.match(issue.reason, /destination agent changed/)
  assert.equal(issue.stop.reviewBrief, undefined)
  assert.equal(issue.stop.move, 'B')
  assert.equal(f.p.tasks[0].status, 'interrupted')
  assert.equal(f.p.tasks[0].worker, 'A')
  assert.deepEqual(f.starts, ['A'])

  // A second change during the original thread lookup must leave the
  // review and its positive activity observation in place.
  issue.stop.active = true
  const finishLookup = pendingStopLookup(f, original)
  const checking = f.act('reassign', reviewedMove(f, task))
  f.b.instructions = 'Run the release checklist'
  finishLookup()
  await assert.rejects(checking, /destination agent changed/)
  assert.ok(issue.stop.active && !issue.closed)
  assert.equal(f.p.tasks[0].worker, 'A')
  assert.deepEqual(f.starts, ['A'])
  await f.act('reassign', reviewedMove(f, task))
  assert.equal(issue.closed, 'Reassigned')
  assert.equal(f.p.tasks[0].worker, 'B')
  assert.deepEqual(f.starts, ['A', 'B'])
  assert.deepEqual(f.interrupts, [original.expectedTurnId])
})

test('a stale interrupt cannot stop the next task or the retry of the same task', async (t) => {
  const { act, assign, finish, a, interrupts } = fixture(t)
  const first = await assign()
  const old = a.run.turn
  const second = await assign()
  await finish('completed')
  await assert.rejects(act('interrupt', { worker: 'A', id: first }), /assignment changed/)
  await assert.rejects(act('interrupt', { worker: 'A', expectedTurnId: old }), /turn changed/)
  const current = { id: second, expectedTurnId: a.run.turn, expectedWorker: 'A', expectedStatus: 'working' }
  await act('interrupt', { ...current, worker: 'A' })
  await finish('interrupted')
  await act('resume', { id: second })
  for (const type of ['interrupt', 'cancel', 'reassign'])
    await assert.rejects(act(type, { ...current, worker: type === 'reassign' ? 'B' : 'A' }), /turn changed/)
  assert.deepEqual(interrupts, [current.expectedTurnId])
  assert.ok(!a.run.stop)
})

test('a message-only turn accepts a matching turn token but no unrelated task ID', async (t) => {
  const { act, a, interrupts } = fixture(t)
  await act('message', { to: 'A', kind: 'message', text: 'Check schema' })
  const target = { worker: 'A', expectedTurnId: a.run.turn }
  await assert.rejects(act('interrupt', { ...target, id: 'other' }), /assignment changed/)
  await act('interrupt', target)
  assert.deepEqual(interrupts, [target.expectedTurnId])
})

test('idle controls apply only to the selected assignment, even when the worker is busy', async (t) => {
  const { act, assign, finish, p, interrupts } = fixture(t)
  await assign()
  const queued = { id: await assign(), expectedStatus: 'queued', expectedTurnId: null, expectedWorker: 'A' }
  const later = await assign()
  await act('cancel', { id: later, worker: 'A', queuedOnly: true, expectedTurnId: null })
  await assert.rejects(act('cancel', { ...queued, expectedStatus: 'waiting' }), /assignment changed/)
  await assert.rejects(act('reassign', { ...queued, worker: 'B', expectedWorker: 'B' }), /assignment changed/)
  await finish('completed')
  for (const type of ['cancel', 'reassign'])
    await assert.rejects(act(type, { ...queued, worker: 'B' }), /turn changed/)
  assert.deepEqual(interrupts, [])
  assert.deepEqual(
    p.tasks.map((x) => x.status),
    ['completed', 'working', 'cancelled'],
  )
})

test('pending moves reserve the destination through checkout observation, including while paused', async (t) => {
  const { act, assign, finish, c, p, a, starts, restart } = fixture(t)
  const task = await assign()
  const after = Promise.withResolvers()
  c.observeCheckout = () => after.promise
  await act('reassign', { id: task, worker: 'B', expectedTurnId: a.run.turn })
  await assert.rejects(act('archive', { id: 'B' }), /pending reassignment/)
  await act('pause', { paused: true })
  await finish('interrupted')
  await assert.rejects(act('archive', { id: 'B' }), /pending reassignment/)
  after.resolve({ branch: 'main', dirty: false })
  await flush()
  assert.equal(p.tasks[0].worker, 'B')
  assert.equal(p.tasks[0].status, 'queued')
  await assert.rejects(act('archive', { id: 'B' }), /open work/)
  assert.deepEqual(starts, ['A'])
  assert.equal(restart().tasks[0].worker, 'B')
  await act('pause', { paused: false })
  assert.deepEqual(starts, ['A', 'B'])
})

test('an archive already in progress prevents a move before any interrupt', async (t) => {
  const { act, assign, client, interrupts } = fixture(t)
  const task = await assign()
  const gate = (client.archive = Promise.withResolvers())
  const archive = act('archive', { id: 'B' })
  await assert.rejects(act('reassign', { id: task, worker: 'B' }), /active thread/)
  gate.resolve()
  await archive
  assert.deepEqual(interrupts, [])
})

test('a rejected interrupt on a live turn releases its pending reassignment', async (t) => {
  const { act, assign, a, b, client } = fixture(t)
  const task = await assign()
  const gate = (client.stop = Promise.withResolvers())
  const moving = act('reassign', { id: task, worker: 'B' })
  gate.reject(new Error('Cannot interrupt'))
  await assert.rejects(moving, /Cannot interrupt/)
  assert.ok(!a.run.stop && !a.run.move)
  await act('archive', { id: 'B' })
  assert.ok(b.archived)
})

test('a pending move reserves only the worker in the same project', async (t) => {
  const { act, assign, c } = fixture(t)
  const task = await assign()
  await act('reassign', { id: task, worker: 'B' })
  const other = makeProject('Other', '/other', 'main')
  const worker = { id: 'B', name: 'B', chat: [] }
  other.workers.push(worker)
  c.projects.push(other)
  await act('archive', { project: other.id, id: 'B' })
  assert.ok(worker.archived)
  await assert.rejects(act('archive', { id: 'B' }), /pending reassignment/)
})

test('a restart after acknowledgement cannot move work without a confirmed interruption', async (t) => {
  const { act, assign, restart, starts } = fixture(t)
  const task = await assign()
  await act('reassign', { id: task, worker: 'B' })
  const saved = restart()
  assert.equal(saved.tasks[0].worker, 'A')
  assert.equal(saved.tasks[0].status, 'interrupted')
  assert.equal(saved.issues[0].kind, 'interrupted')
  assert.equal(saved.workers[0].run, null)
  assert.deepEqual(starts, ['A'])
})

test('a duplicate completion after cancellation cannot stop or settle the next task', async (t) => {
  const { act, assign, a, finish, p, starts, interrupts } = fixture(t)
  const task = await assign()
  const turn = a.run.turn
  const next = await assign()
  const request = { id: task, expectedTurnId: turn, key: id() }
  await act('cancel', request)
  await finish('interrupted')
  await act('cancel', request)
  await finish('interrupted', turn)
  assert.equal(p.tasks[0].status, 'cancelled')
  assert.equal(p.tasks[0].attempts[0].status, 'cancelled')
  assert.equal(a.run.task, next)
  assert.ok(!a.run.stop)
  assert.deepEqual(starts, ['A', 'A'])
  assert.deepEqual(interrupts, [turn])
})

test('a vanished destination leaves the original owner with one recovery decision', async (t) => {
  const { act, assign, b, p, finish, starts } = fixture(t)
  const task = await assign()
  await act('reassign', { id: task, worker: 'B' })
  b.archived = true
  await finish('interrupted')
  assert.equal(p.tasks[0].worker, 'A')
  assert.equal(p.tasks[0].status, 'interrupted')
  assert.equal(p.issues.length, 1)
  assert.match(p.issues[0].reason, /destination/)
  assert.deepEqual(starts, ['A'])
})

for (const duringObservation of [false, true]) {
  test(
    'pending reassign rejects on disconnect ' +
      (duringObservation ? 'during final checkout' : 'before confirmation'),
    async (t) => {
      const { act, assign, c, client, finish, restart, starts } = fixture(t)
      const task = await assign()
      const gate = (client.stop = Promise.withResolvers())
      const after = Promise.withResolvers()
      c.observeCheckout = () => after.promise
      const key = id()
      const moving = act('reassign', { id: task, worker: 'B', key })
      if (duringObservation) await finish('interrupted')
      // The real transport rejects pending RPCs and emits offline in the same tick.
      client.online = false
      gate.reject(new Error('Offline'))
      client.emit('offline', 'Lost connection')
      await assert.rejects(moving, /ended before/)
      after.resolve({ branch: 'main', dirty: false })
      await flush()
      const saved = restart()
      assert.equal(saved.calls['action:' + key], undefined)
      assert.equal(saved.tasks[0].worker, 'A')
      assert.equal(saved.tasks[0].status, 'interrupted')
      assert.deepEqual(
        saved.issues.map((i) => i.kind),
        ['interrupted'],
      )
      assert.deepEqual(starts, ['A'])
    },
  )
}

for (const outcome of ['interrupted', 'completed', 'failed']) {
  for (const delayed of [false, true]) {
    test(
      'late interrupt rejection respects ' + outcome + (delayed ? ' during checkout' : ' after checkout'),
      async (t) => {
        const { act, assign, c, p, a, client, finish, starts } = fixture(t)
        const task = await assign()
        const gate = (client.stop = Promise.withResolvers())
        const after = Promise.withResolvers()
        c.observeCheckout = () => after.promise
        const moving = act('reassign', { id: task, worker: 'B' })
        const turn = a.run.turn
        await finish(outcome)
        if (!delayed) {
          after.resolve({ branch: 'main', dirty: false })
          await flush()
        }
        gate.reject(new Error('Already ended'))
        if (outcome === 'interrupted') await moving
        else await assert.rejects(moving, /ended before/)
        after.resolve({ branch: 'main', dirty: false })
        await flush()
        await finish(outcome, turn)
        const moved = outcome === 'interrupted'
        assert.equal(p.tasks[0].worker, moved ? 'B' : 'A')
        assert.equal(p.tasks[0].status, moved ? 'working' : outcome)
        assert.equal(p.tasks[0].attempts[0].status, outcome)
        assert.deepEqual(starts, moved ? ['A', 'B'] : ['A'])
      },
    )
  }
}

test('inactive and interrupted moves both invalidate checkout-specific check results', async (t) => {
  const { act, assign, p, finish, starts } = fixture(t)
  const task = await assign()
  const first = p.tasks[0]
  Object.assign(first, { requireCheck: true, checkGeneration: 'old', allowOverlap: true })
  await act('reassign', { id: task, worker: 'B' })
  await finish('interrupted')
  assert.notEqual(first.checkGeneration, 'old')
  assert.equal(first.worker, 'B')
  assert.equal(first.status, 'waiting')
  assert.equal(first.allowOverlap, false)
  const generation = first.checkGeneration
  await act('reassign', {
    id: task,
    worker: 'A',
    expectedTurnId: null,
    expectedWorker: 'B',
    expectedStatus: 'waiting',
  })
  assert.notEqual(first.checkGeneration, generation)
  assert.equal(first.worker, 'A')
  assert.equal(first.status, 'waiting')
  assert.deepEqual(starts, ['A'])
})
