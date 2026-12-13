import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { resumeOutcomes } from '../server/move-outcomes.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

// Exercise action dispatch, usage, event routing and SQLite recovery. Only
// the connection, thread binding and checkout observation are synthetic.
function fixture(t, seed) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Recovery', '/fixture', 'main')
  p.workers = [{ id: 'A', name: 'Ada', codex: 'thread', chat: [] }]
  seed?.(p)
  db.save(p)
  const starts = []
  let c, client
  const restart = () => {
    client = Object.assign(new EventEmitter(), { signedIn: true, online: true })
    client.rpc = async (method, params) => {
      if (method !== 'turn/start') return {}
      starts.push(params)
      return client.pendingStart?.promise ?? { turn: { id: id() } }
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => client.pendingBind?.promise
    client.emit('ready')
  }
  restart()
  const view = () => structuredClone(c.snapshot().projects[0])
  const task = () => view().tasks[0]
  const issue = () => view().issues.find((i) => !i.closed && ['interrupted', 'failed'].includes(i.kind))
  const act = async (type, params) => {
    const result = await c.action({ project: p.id, type, key: id(), ...params })
    await flush()
    return result
  }
  const assign = (params = {}) => act('task', { title: 'Build feature', worker: 'A', ...params })
  const finish = async (status, turn = view().workers[0].run.turn) => {
    client.emit('event', {
      method: 'turn/completed',
      params: { threadId: 'thread', turn: { id: turn, status } },
    })
    await flush()
  }
  const disconnect = async () => {
    client.online = false
    client.emit('offline', 'Synthetic disconnect')
    await flush()
  }
  const reconnect = async () => {
    client.online = true
    client.emit('ready')
    client.emit('ready')
    await flush()
  }
  const resume = (path, expected = target(task()), key = id()) =>
    path === 'task'
      ? act('resume', { id: task().id, key, ...expected })
      : act('resolve', { id: issue().id, answer: 'Resume', key, ...expected })
  function charges(count) {
    assert.equal(starts.length, count)
    const { workers, roots } = view().usage
    assert.equal(workers[0].turns, count)
    assert.equal(roots[0]?.total ?? 0, count)
    assert.equal(new Set(starts.map((x) => x.clientUserMessageId)).size, count)
  }
  async function reject(path, expected, error) {
    const before = db.load()
    const history = db.history(p)
    const count = starts.length
    const pending = issue()
    assert.ok(pending)
    await assert.rejects(resume(path, expected), error)
    await flush()
    charges(count)
    assert.deepEqual(db.load(), before)
    assert.deepEqual(db.history(p), history)
    assert.deepEqual(issue(), pending)
  }
  return {
    act,
    assign,
    view,
    task,
    issue,
    starts,
    finish,
    resume,
    reject,
    charges,
    restart,
    disconnect,
    reconnect,
    get client() {
      return client
    },
  }
}

function target(task) {
  return {
    expectedAttemptId: task.attempts?.at(-1)?.id ?? null,
    expectedAssignmentVersion: task.assignmentVersion,
  }
}

for (const path of ['task', 'inbox']) {
  test(
    path + ' and the other Resume control share a review but start one retry across restart',
    async (t) => {
      const f = fixture(t)
      const task = await f.assign()
      f.client.emit('event', {
        method: 'item/started',
        params: {
          threadId: 'thread',
          turnId: f.view().workers[0].run.turn,
          item: { type: 'commandExecution', id: 'cmd', command: 'private command' },
        },
      })
      await f.finish('failed')
      const p = f.view()
      const [row] = p.tasks
      const review = resumeOutcomes(p, row)
      assert.equal(review.rows.length, 1)
      const issue = f.issue().id
      const common = { ...target(row), reviewedOutcomes: review.review }
      const actions = {
        task: { type: 'resume', key: id(), id: task, ...common },
        inbox: { type: 'resolve', key: id(), id: issue, answer: 'Resume', ...common },
      }
      const request = ({ type, ...fields }) => f.act(type, fields)
      f.restart()
      await f.reject(path, target(row), /unconfirmed actions/i)
      const other = path === 'task' ? 'inbox' : 'task'
      const results = await Promise.allSettled([request(actions[path]), request(actions[other])])
      assert.equal(results[0].status, 'fulfilled')
      assert.equal(results[1].status, 'rejected')
      assert.match(results[1].reason.message, /already resolved|interrupted or failed/)
      assert.match(
        groupText(f.starts[1].additionalContext),
        /Unconfirmed outcomes from this thread for 1 command\./,
      )
      assert.doesNotMatch(JSON.stringify(f.starts[1]), /private command/)
      await f.finish('completed')
      f.restart()
      await request(actions[path])
      assert.equal(f.task().status, 'completed')
      assert.equal(f.task().attempts.length, 2)
      f.charges(2)
    },
  )

  test(path + ' Resume racing the other control dispatches one recovery turn', async (t) => {
    const f = fixture(t)
    const task = await f.assign()
    await f.finish('interrupted')
    const expected = target(f.task())
    const issue = f.issue().id
    const launch = {
      task: () => f.act('resume', { id: task, ...expected }),
      inbox: () => f.act('resolve', { id: issue, answer: 'Resume', ...expected }),
    }
    const other = path === 'task' ? 'inbox' : 'task'
    const results = await Promise.allSettled([launch[path](), launch[other]()])
    assert.equal(results[0].status, 'fulfilled')
    assert.equal(results[1].status, 'rejected')
    assert.match(results[1].reason.message, /already resolved|interrupted or failed/)
    assert.equal(f.task().attempts.length, 2)
    assert.equal(f.issue(), undefined)
    f.charges(2)
  })

  test(
    path + ' Resume rejects a previous interruption when the assignment itself is unchanged',
    async (t) => {
      const f = fixture(t)
      await f.assign()
      await f.finish('interrupted')
      const old = target(f.task())
      const firstIssue = f.issue().id
      await f.resume(path, old)
      await f.finish('interrupted')
      f.restart()
      const current = target(f.task())
      assert.equal(current.expectedAssignmentVersion, old.expectedAssignmentVersion)
      assert.notEqual(current.expectedAttemptId, old.expectedAttemptId)
      assert.notEqual(f.issue().id, firstIssue)
      await assert.rejects(f.act('resolve', { id: firstIssue, answer: 'Resume', ...old }), /already resolved/)
      await f.reject(path, old, /newer attempt/)
      await f.reject(path, { ...current, expectedAttemptId: null }, /newer attempt/)
      f.charges(2)
      await f.resume(path, current)
      f.charges(3)
      assert.equal(f.task().status, 'working')
      assert.equal(f.issue(), undefined)
      await f.finish('completed')
      assert.equal(f.task().status, 'completed')
    },
  )

  test(
    path + ' Resume checks edits and reconfirmed decision scope before changing a failure or charging it',
    async (t) => {
      const f = fixture(t)
      const decision = await f.act('note', { text: 'Use v1', decision: true })
      const task = await f.assign({ decisionRefs: [{ id: decision, revision: 1 }] })
      await f.finish('failed')
      const original = target(f.task())
      await f.act('editTask', { id: task, worker: 'A', title: 'Build revised feature', ...original })
      const edited = target(f.task())
      assert.equal(edited.expectedAttemptId, original.expectedAttemptId)
      await f.reject(path, original, /assignment changed/i)
      await f.act('note', { id: decision, expectedRevision: 1, text: 'Use v2' })
      await f.act('confirmDecision', {
        task,
        expectedAssignmentVersion: f.task().assignmentVersion,
        id: decision,
        previousRevision: 1,
        revision: 2,
      })
      f.restart()
      const current = target(f.task())
      assert.equal(current.expectedAttemptId, edited.expectedAttemptId)
      assert.notEqual(current.expectedAssignmentVersion, edited.expectedAssignmentVersion)
      await f.reject(path, edited, /assignment changed/i)
      f.charges(1)
      await f.resume(path, current)
      f.charges(2)
      assert.equal(f.starts[1].input[0].text, 'Build revised feature')
      assert.deepEqual(f.task().attempts.at(-1).decisionRefs, [{ id: decision, revision: 2 }])
      assert.match(groupText(f.starts[1].additionalContext), /Use v2/)
    },
  )

  test(
    path + ' Resume cannot dispatch work against a now-outdated decision without confirmation',
    async (t) => {
      const f = fixture(t)
      const decision = await f.act('note', { text: 'Use v1', decision: true })
      const task = await f.assign({ decisionRefs: [{ id: decision, revision: 1 }] })
      await f.finish('interrupted')
      const current = target(f.task())
      await f.act('note', { id: decision, expectedRevision: 1, text: 'Use v2' })
      await f.resume(path, current)
      assert.equal(f.task().status, 'waiting')
      assert.ok(f.view().issues.some((i) => i.kind === 'decision change'))
      f.charges(1)
      await f.act('confirmDecision', {
        task,
        expectedAssignmentVersion: f.task().assignmentVersion,
        id: decision,
        previousRevision: 1,
        revision: 2,
      })
      f.charges(2)
    },
  )
}

test('a dropped start response, repeated ready events and a transport retry cannot dispatch twice', async (t) => {
  const f = fixture(t)
  const task = await f.assign()
  await f.disconnect()
  await f.reconnect()
  f.charges(1)
  const old = target(f.task())
  const retry = id()
  const gate = (f.client.pendingStart = Promise.withResolvers())
  const duplicate = () => f.resume('task', old, retry)
  await Promise.all([duplicate(), duplicate()])
  f.charges(2)
  await f.disconnect()
  await f.reconnect()
  await duplicate()
  assert.equal(f.task().status, 'interrupted')
  assert.equal(f.task().attempts.at(-1).turn, undefined)
  await f.reject('task', old, /newer attempt/)
  await f.reject('inbox', old, /newer attempt/)
  delete f.client.pendingStart
  await f.resume('inbox')
  const live = f.view().workers[0].run
  gate.resolve({ turn: { id: 'late' } })
  await flush()
  await f.finish('completed', 'late')
  assert.equal(f.view().workers[0].run.turn, live.turn)
  await f.finish('completed')
  f.restart()
  assert.equal(await duplicate(), task)
  assert.equal(f.task().status, 'completed')
  f.charges(3)
})

test('disconnect during binding gives the interruption a distinct uncharged attempt', async (t) => {
  const f = fixture(t, (p) => {
    p.workers[0].imported = true
  })
  await f.assign()
  await f.finish('interrupted')
  const old = target(f.task())
  const gate = (f.client.pendingBind = Promise.withResolvers())
  await f.resume('task')
  const reserved = f.view().workers[0].run.key
  await f.disconnect()
  gate.resolve()
  await flush()
  await f.reconnect()
  f.restart()
  f.charges(1)
  const latest = f.task().attempts.at(-1)
  assert.equal(latest.id, reserved)
  assert.equal(latest.status, 'interrupted')
  assert.equal(latest.turn, undefined)
  await f.reject('task', old, /newer attempt/)
  await f.reject('inbox', old, /newer attempt/)
  await f.resume('inbox')
  f.charges(2)
})

test('a legacy interruption without an attempt accepts null once and never fabricates a turn', async (t) => {
  const f = fixture(t, (p) => {
    p.workers[0].run = { task: 'old', key: 'legacy-key', turn: 'legacy-turn' }
    p.tasks = [{ id: 'old', worker: 'A', title: 'Legacy work', status: 'working', deps: [] }]
  })
  const legacy = target(f.task())
  assert.equal(legacy.expectedAttemptId, null)
  f.charges(0)
  await f.resume('task', legacy)
  await f.finish('interrupted')
  await f.reject('inbox', legacy, /newer attempt/)
  f.charges(1)
})
