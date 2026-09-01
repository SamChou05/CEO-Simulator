import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Ceiling', '/fixture', 'main')
  project.workers = ['Lead', 'Docs', 'Web', 'API', 'Other'].map((name) => ({
    id: name,
    name,
    codex: name,
    lead: name === 'Lead',
    chat: [],
  }))
  db.save(project)
  const starts = []
  const first = Promise.withResolvers()
  function restart() {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, args) => {
      if (method !== 'turn/start') return {}
      starts.push(args.threadId)
      if (starts.length === 1) return first.promise
      return { turn: { id: id() } }
    }
    const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async () => {}
    const [p] = c.projects
    const view = () => c.snapshot().projects[0]
    const act = async (type, fields) => {
      const result = await c.action({ project: p.id, type, key: id(), ...fields })
      await flush()
      return result
    }
    async function ceiling(taskId, nextLimit, key = id()) {
      const { tasks, usage } = view()
      const task = tasks.find((t) => t.id === taskId)
      const root = 'task:' + taskId
      const request = {
        key,
        root,
        nextLimit,
        expectedRevision: usage.limitRevision,
        expectedAssignmentVersion: task.assignmentVersion,
        expectedWorker: task.worker,
        total: usage.roots.find((r) => r.root === root)?.total ?? 0,
        turnLimit: usage.ceilings?.[root] ?? 0,
      }
      const revision = await act('usageCeiling', request)
      assert.equal(revision, usage.limitRevision + 1)
      assert.equal(view().usage.ceilings?.[root] ?? 0, nextLimit)
      return request
    }
    return { c, p, starts, first, view, act, ceiling, restart }
  }
  return restart()
}

test('a reduced ceiling rechecks competing delegated binds and holds peer work on just that root', async (t) => {
  const { c, p, starts, first, view, act, ceiling } = fixture(t)
  const [lead, docs, web] = p.workers
  const task = await act('task', { worker: 'Lead', title: 'Release' })
  const root = 'task:' + task
  // A submitted start already counts even before the provider replies.
  assert.equal(lead.run.turn, undefined)
  assert.equal(view().usage.roots[0].total, 1)
  await ceiling(task, 3)
  first.resolve({ turn: { id: 'lead-turn' } })
  await flush()
  const gate = Promise.withResolvers()
  c.bind = async (_, w) => {
    if (w === docs || w === web) await gate.promise
  }
  for (const w of [docs, web]) c.agent(p, lead, 'relay_delegate', { to: w.name, goal: 'Prepare ' + w.name })
  c.agent(p, lead, 'relay_send', { to: 'API', kind: 'message', text: 'Check the interface' })
  assert.ok(docs.run && web.run)
  const waits = () =>
    view()
      .usage.waits.map((w) => [w.worker, w.kind, w.root])
      .sort()
  assert.deepEqual(waits(), [['API', 'capacity', root]])
  await ceiling(task, 2)
  gate.resolve()
  await flush()
  assert.deepEqual(starts, ['Lead', 'Docs'])
  assert.deepEqual(waits(), [
    ['API', 'ceiling', root],
    ['Web', 'ceiling', root],
  ])
  assert.equal(view().issues.filter((i) => i.id === 'budget:' + root).length, 1)
  assert.equal(p.tasks.find((x) => x.worker === 'Web').attempts?.length ?? 0, 0)
  assert.equal(p.messages[0].state, 'sent')
  await assert.rejects(act('usageRenew', { root, total: 2 }), /changed/)
  const other = await act('task', { worker: 'Other', title: 'Unrelated' })
  assert.deepEqual(starts, ['Lead', 'Docs', 'Other'])
  await ceiling(task, 3)
  assert.deepEqual(starts, ['Lead', 'Docs', 'Other', 'Web'])
  assert.deepEqual(waits(), [['API', 'ceiling', root]])
  await ceiling(task, 0)
  assert.deepEqual(starts, ['Lead', 'Docs', 'Other', 'Web', 'API'])
  assert.equal(p.messages[0].state, 'received')
  assert.equal(lead.run.turn, 'lead-turn')
  assert.deepEqual(waits(), [])
  assert.deepEqual(p.usage.roots[root], { turns: 4, peer: 1, total: 4 })
  assert.equal(p.usage.roots['task:' + other].total, 1)
})

test('a lost start consumes the ceiling, and renewal never resets lifetime use on reassignment', async (t) => {
  const { c, p, starts, first, view, act, ceiling } = fixture(t)
  await act('pause', { paused: true })
  const task = await act('task', { worker: 'Lead', title: 'Retry' })
  const root = 'task:' + task
  await ceiling(task, 1)
  await act('pause', { paused: false })
  assert.deepEqual(starts, ['Lead'])
  first.reject(new Error('Lost acknowledgement'))
  await flush()
  assert.equal(view().tasks[0].attempts[0].turn, undefined)
  await act('resume', { id: task })
  assert.equal(view().usage.waits[0].kind, 'ceiling')
  assert.deepEqual(starts, ['Lead'])
  await act('usageLimits', { expectedRevision: view().usage.limitRevision, turns: 1 })
  await ceiling(task, 2)
  assert.equal(view().usage.waits[0].kind, 'turns')
  assert.deepEqual(starts, ['Lead'])
  await act('usageRenew', { root, total: 1 })
  assert.deepEqual(starts, ['Lead', 'Lead'])
  assert.deepEqual(p.usage.roots[root], { turns: 1, peer: 0, total: 2 })
  const [lead] = p.workers
  await c.finish(p, lead, { id: lead.run.turn, status: 'interrupted' })
  await act('reassign', { id: task, worker: 'Docs' })
  const [wait] = view().usage.waits
  assert.deepEqual([wait.worker, wait.kind, wait.root], ['Docs', 'ceiling', root])
  await act('usageLimits', { expectedRevision: view().usage.limitRevision, turns: 0 })
  assert.deepEqual(starts, ['Lead', 'Lead'])
  await ceiling(task, 3)
  assert.deepEqual(starts, ['Lead', 'Lead', 'Docs'])
  assert.equal(p.usage.roots[root].total, 3)
})

test('restart, resume, queue changes and moving the assignment preserve a pending submission charge', async (t) => {
  const before = fixture(t)
  await before.act('pause', { paused: true })
  const task = await before.act('task', { worker: 'Lead', title: 'Original' })
  const root = 'task:' + task
  const request = await before.ceiling(task, 1)
  await before.act('pause', { paused: false })
  assert.equal(before.p.workers[0].run.turn, undefined)
  assert.deepEqual(before.starts, ['Lead'])

  // Crash with the provider acknowledgement still unresolved.
  const { c, p, starts, act, view, ceiling } = before.restart()
  c.client.emit('ready')
  await act('resume', { id: task })
  assert.equal(view().usage.waits[0].kind, 'ceiling')
  await act('editTask', { id: task, worker: 'Lead', title: 'Revised', deps: [] })
  await act('reassign', { id: task, worker: 'Docs' })
  const other = await act('task', { worker: 'Docs', title: 'Unrelated' })
  assert.deepEqual(starts, ['Lead'])
  await act('prioritize', { id: other, worker: 'Docs' })
  assert.deepEqual(starts, ['Lead', 'Docs'])
  assert.equal(view().usage.waits.length, 0)
  const w = p.workers.find((w) => w.id === 'Docs')
  await c.finish(p, w, { id: w.run.turn, status: 'completed' })
  await flush()
  assert.deepEqual(
    view().usage.waits.map((w) => [w.worker, w.kind, w.root]),
    [['Docs', 'ceiling', root]],
  )
  assert.equal(await act('usageCeiling', request), 1)
  await assert.rejects(
    act('usageCeiling', { ...request, key: id(), nextLimit: 2, turnLimit: 1, expectedRevision: 1, total: 1 }),
    /assignment changed/,
  )
  assert.deepEqual(starts, ['Lead', 'Docs'])
  const key = id()
  c.store.db.exec(`CREATE TEMP TRIGGER fail BEFORE INSERT ON history
    BEGIN SELECT RAISE(ABORT, 'history unavailable'); END`)
  await assert.rejects(ceiling(task, 2, key), /history unavailable/)
  c.store.db.exec('DROP TRIGGER fail')
  c.pump(p)
  await flush()
  assert.equal(p.usage.ceilings[root], 1)
  assert.equal(view().usage.waits[0].kind, 'ceiling')
  assert.deepEqual(starts, ['Lead', 'Docs'])
  const raise = await ceiling(task, 2, key)
  assert.deepEqual(starts, ['Lead', 'Docs', 'Docs'])
  assert.equal(await act('usageCeiling', raise), 2)
  assert.equal(p.usage.roots[root].total, 2)
  assert.equal(p.usage.roots['task:' + other].total, 1)
  assert.equal(p.usage.ceilings[root], 2)
  assert.equal(p.tasks.find((t) => t.id === task).attempts.length, 2)
})

async function heldRetry(t, kind = 'handoff') {
  const f = fixture(t)
  const { act, c, p, first, ceiling } = f
  const [lead, docs] = p.workers
  const root = await act('task', { worker: lead.id, title: 'Review release' })
  first.resolve({ turn: { id: 'lead' } })
  await flush()
  await ceiling(root, 2)
  const { message } = c.agent(p, lead, 'relay_send', { to: docs.id, kind, text: 'Check the release' })
  await flush()
  await c.finish(p, lead, { id: lead.run.turn, status: 'completed' })
  await c.finish(p, docs, { id: docs.run.turn, status: 'failed' })
  const failure = p.issues.find((i) => !i.closed && i.message === message)
  await act('resolve', { id: failure.id, answer: 'Resume' })
  return { ...f, root, retry: { id: message, expectedIssue: failure.id } }
}

test('a failed handoff retry can leave a ceiling hold without a new charge, even after restart', async (t) => {
  const before = await heldRetry(t)
  const { root, retry } = before
  await before.act('task', { worker: 'Docs', title: 'Unrelated' })
  const { c, p, act, starts, view } = before.restart()
  c.client.emit('ready')
  await flush()
  const [m] = p.messages
  const history = structuredClone(m.attempts)
  assert.equal(view().usage.waits[0].retryIssue, retry.expectedIssue)
  assert.equal(view().messages[0].canWithdraw, undefined)
  assert.deepEqual(starts, ['Lead', 'Docs'])
  const dismiss = { ...retry, key: id() }
  c.store.db.exec(
    "CREATE TEMP TRIGGER reject BEFORE INSERT ON history BEGIN SELECT RAISE(ABORT, 'offline'); END",
  )
  await assert.rejects(act('dismissRetry', dismiss), /offline/)
  assert.equal(m.dismissed, undefined)
  assert.equal(view().usage.waits[0].retryIssue, retry.expectedIssue)
  assert.deepEqual(starts, ['Lead', 'Docs'])
  c.store.db.exec('DROP TRIGGER reject')
  assert.equal(await act('dismissRetry', dismiss), m.id)
  assert.equal(await act('dismissRetry', dismiss), m.id)
  assert.equal(m.dismissed, true)
  assert.equal(m.state, 'received')
  assert.deepEqual(m.attempts, history)
  assert.equal(p.issues[0].closed, 'Resume')
  assert.equal(p.usage.roots['task:' + root].total, 2)
  assert.equal(p.usage.ceilings['task:' + root], 2)
  assert.deepEqual(view().usage.waits, [])
  assert.deepEqual(starts, ['Lead', 'Docs', 'Docs'])
  assert.equal(p.workers[1].run.task, p.tasks[1].id)
  await assert.rejects(act('ack', { id: m.id, result: 'Late reply' }))
  await assert.rejects(act('dismissRetry', retry))
  const [stored] = c.store.load()
  assert.equal(stored.messages[0].dismissed, true)
  assert.deepEqual(stored.messages[0].attempts, history)
})

test('an earlier failed delivery cannot dismiss a live turn or its next retry', async (t) => {
  const { c, p, root, retry, act, ceiling, view, starts } = await heldRetry(t)
  await ceiling(root, 3)
  const docs = p.workers[1]
  await assert.rejects(act('dismissRetry', retry))
  await c.finish(p, docs, { id: docs.run.turn, status: 'interrupted' })
  const [issue] = p.issues
  await act('resolve', { id: issue.id, answer: 'Resume' })
  assert.notEqual(issue.id, retry.expectedIssue)
  assert.equal(view().usage.waits[0].retryIssue, issue.id)
  await assert.rejects(act('dismissRetry', retry))
  await assert.rejects(act('dismissRetry', { id: retry.id }))
  assert.equal(p.messages[0].dismissed, undefined)
  await act('dismissRetry', { ...retry, expectedIssue: issue.id })
  await ceiling(root, 4)
  assert.deepEqual(starts, ['Lead', 'Docs', 'Docs'])
})

test('dismissing a held question retry stops the waiting sender and retains the previous receipt', async (t) => {
  const { retry, act, starts, p, restart } = await heldRetry(t, 'question')
  assert.equal(p.tasks[0].status, 'waiting')
  await act('dismissRetry', retry)
  const f = restart()
  f.c.client.emit('ready')
  await flush()
  assert.equal(f.p.tasks[0].status, 'interrupted')
  assert.equal(f.p.tasks[0].attempts[0].dismissedQuestion, retry.id)
  assert.equal(f.p.messages[0].state, 'received')
  assert.equal(f.p.messages[0].dismissed, true)
  assert.deepEqual(
    f.view().issues.filter((i) => !i.closed),
    [],
  )
  assert.deepEqual(starts, ['Lead', 'Docs'])
})

test('a held task-bound answer cannot be dismissed as a standalone retry', async (t) => {
  const { c, p, act, starts, first, view, ceiling } = fixture(t)
  const [lead, docs] = p.workers
  const root = await act('task', { worker: lead.id, title: 'Ask for details' })
  first.resolve({ turn: { id: 'lead' } })
  await flush()
  await ceiling(root, 3)
  const { message } = c.agent(p, lead, 'relay_send', { to: docs.id, kind: 'question', text: 'Which file?' })
  await flush()
  await c.finish(p, lead, { id: lead.run.turn, status: 'completed' })
  const rpc = c.client.rpc
  c.client.rpc = async (method, args) => {
    if (method === 'turn/start') throw new Error('Lost response')
    return rpc(method, args)
  }
  docs.run.output = 'api.ts'
  await c.finish(p, docs, { id: docs.run.turn, status: 'completed' })
  await flush()
  c.client.rpc = rpc
  const [issue] = p.issues
  const [answer] = p.messages
  assert.equal(answer.replyTo, message)
  assert.equal(answer.resume, root)
  await act('resolve', { id: issue.id, answer: 'Resume' })
  const [wait] = view().usage.waits
  assert.equal(wait.message, answer.id)
  assert.equal(wait.retryIssue, undefined)
  await assert.rejects(act('dismissRetry', { id: answer.id, expectedIssue: issue.id }))
  await ceiling(root, 4)
  assert.equal(lead.run.task, root)
  assert.equal(lead.run.delivery, answer.id)
  assert.equal(answer.state, 'received')
  assert.deepEqual(starts, ['Lead', 'Docs', 'Lead'])
})

test('an unconfirmed direct question retry can be dismissed under a project turn hold', async (t) => {
  const { act, first, p, view, starts } = fixture(t)
  await act('usageLimits', { concurrent: 0, peer: 0, turns: 1 })
  const worker = 'Docs'
  const message = await act('message', { to: worker, kind: 'question', text: 'Which route?' })
  first.reject(new Error('Lost acknowledgment'))
  await flush()
  const [issue] = p.issues
  await act('resolve', { id: issue.id, answer: 'Resume' })
  const retry = { id: message, expectedIssue: issue.id }
  assert.equal(view().usage.waits[0].kind, 'turns')
  await act('pauseWorker', { worker, paused: true, expectedRevision: 0 })
  await assert.rejects(act('dismissRetry', retry))
  await act('pauseWorker', { worker, paused: false, expectedRevision: 1 })
  assert.equal(view().usage.waits[0].retryIssue, issue.id)
  await act('dismissRetry', retry)
  const [m] = p.messages
  assert.equal(m.dismissed, true)
  assert.equal(m.state, 'sent')
  assert.equal(m.receivedAt, undefined)
  assert.deepEqual(starts, [worker])
  assert.equal(view().usage.roots[0].total, 1)
  assert.deepEqual(view().usage.waits, [])
})
