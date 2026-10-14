import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { briefReceipt, updateBrief } from '../server/project-brief.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

// Both profiles own a native thread called "same". Only Work owns Ben's saved handle.
const handle = 'acct:work:c2FtZQ'

function fixture(t, pooled) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const cwd = temporaryRepository(t)
  const seed = makeProject('Queue', cwd, 'main')
  seed.workers = [
    { id: 'Ben', name: 'Ben', accountId: 'work', codex: handle, queuePaused: true, chat: [] },
    { id: 'Ada', name: 'Ada', codex: 'same', queuePaused: true, chat: [] },
  ]
  db.save(seed)
  const calls = []
  const replies = []
  function client(account) {
    return Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      models: [],
      async rpc(method, params) {
        calls.push([account, method, params?.threadId])
        if (method === 'thread/resume') return { thread: { id: params.threadId, cwd } }
        if (method === 'turn/start') return { turn: { id: 'turn' } }
        return {}
      },
      answer(...args) {
        replies.push(['answer', ...args])
      },
      send(packet) {
        replies.push([account, packet.id, packet.error?.message])
      },
    })
  }

  function open(restored = false) {
    const primary = client('default')
    const profiles = [{ id: 'default', name: 'Default', client: primary }]
    if (restored) profiles.push({ id: 'work', name: 'Work', client: client('work') })
    const c = new Coordinator(db, pooled || restored ? new CodexPool(profiles) : primary, undefined, {
      observeCheckout: () => ({ dirty: false, branch: 'main' }),
    })
    return { c, p: c.projects[0], primary }
  }

  const { c, p } = open()
  const view = () => c.snapshot().projects[0]
  async function act(type, data) {
    const result = await c.action({ project: p.id, key: id(), type, ...data })
    await flush()
    return result
  }
  function move(taskId) {
    const s = view()
    const task = s.tasks.find((row) => row.id === taskId)
    return act('reassign', {
      id: taskId,
      worker: 'Ben',
      expectedWorker: 'Ada',
      expectedOwner: s.workers[0].missionVersion,
      expectedAssignmentVersion: task.assignmentVersion,
      expectedStatus: task.status,
      expectedTurnId: null,
    })
  }
  async function restore() {
    assert.equal(p.workers[0].queuePaused, false)
    assert.ok(!p.workers[0].run)
    assert.deepEqual(calls, [])
    const next = open(true)
    next.c.pump(next.p)
    next.c.pump(next.p)
    await flush()
    await flush()
    assert.deepEqual(
      calls.filter(([, method]) => method === 'turn/start'),
      [['work', 'turn/start', 'same']],
    )
    assert.ok(calls.every(([account]) => account === 'work'))
    assert.equal(next.p.workers[0].codex, handle)
    return next
  }
  return { p, view, act, move, restore, calls, replies }
}

for (const pooled of [false, true]) {
  const mode = pooled ? 'default-only pool' : 'single connection'
  test(mode + ' allows a reviewed queued move and task queue resume without borrowing Default', async (t) => {
    const { act, move, view, restore } = fixture(t, pooled)
    const task = await act('task', { worker: 'Ada', title: 'Review' })
    await move(task)
    const s = view()
    assert.equal(s.tasks[0].worker, 'Ben')
    assert.ok(!s.workers[0].threadAccountMismatch)
    const expectedVersion = s.tasks[0].resumeQueueVersion
    assert.ok(expectedVersion)
    const request = { key: id(), id: task, worker: 'Ben', expectedVersion }
    await act('resumeTaskQueue', request)
    await act('resumeTaskQueue', request)
    assert.equal(view().tasks[0].status, 'queued')
    const { p } = await restore()
    assert.equal(p.workers[0].run.task, task)
    assert.deepEqual(
      p.tasks[0].attempts.map((a) => a.accountId),
      ['work'],
    )
  })

  test(mode + ' can resume a receipt but delivery waits for the exact profile', async (t) => {
    const { act, view, restore, replies } = fixture(t, pooled)
    const message = await act('message', { to: 'Ben', kind: 'message', text: 'Review this' })
    const expectedVersion = view().messages[0].resumeVersion
    assert.ok(expectedVersion)
    await act('resumeRecipient', { id: message, worker: 'Ben', expectedVersion })
    assert.equal(view().messages[0].state, 'sent')
    assert.equal(view().messages[0].attempt, undefined)
    const { p, primary } = await restore()
    assert.equal(p.workers[0].run.delivery, message)
    assert.equal(p.messages[0].state, 'received')
    const params = { threadId: 'same', turnId: 'turn' }
    primary.emit('event', {
      method: 'item/agentMessage/delta',
      params: { ...params, itemId: 'i', delta: 'wrong' },
    })
    primary.emit('request', {
      id: 2,
      method: 'item/commandExecution/requestApproval',
      params: { ...params, command: 'test' },
    })
    await flush()
    assert.deepEqual(replies, [['default', 2, 'No matching active turn']])
    assert.ok(!p.workers[0].run.output)
    assert.deepEqual(p.issues, [])
  })

  test(mode + ' rejects malformed and foreign saved handles even after a queue review', async (t) => {
    const { p, view, act, move, calls } = fixture(t, pooled)
    const task = await act('task', { worker: 'Ben', title: 'Waiting' })
    const other = await act('task', { worker: 'Ada', title: 'Review' })
    const message = await act('message', { to: 'Ben', kind: 'message', text: 'Review this' })
    const versions = () => {
      const s = view()
      return [s.tasks.find((row) => row.id === task).resumeQueueVersion, s.messages[0].resumeVersion]
    }
    const [taskVersion, messageVersion] = versions()
    assert.ok(taskVersion && messageVersion)
    for (const bad of ['same', 'acct:other:c2FtZQ', handle + ':extra', handle + '==']) {
      p.workers[0].codex = bad
      assert.equal(view().workers[0].threadAccountMismatch, true)
      assert.deepEqual(versions(), [undefined, undefined])
      await assert.rejects(move(other), /does not match its account/)
      await assert.rejects(act('resumeTaskQueue', { id: task, worker: 'Ben', expectedVersion: taskVersion }))
      await assert.rejects(
        act('resumeRecipient', { id: message, worker: 'Ben', expectedVersion: messageVersion }),
      )
    }
    assert.equal(p.workers[0].queuePaused, true)
    assert.deepEqual(calls, [])
  })

  test(mode + ' can confirm shared guidance on queued moves without restoring the connection', async (t) => {
    const { p, view, act, calls } = fixture(t, pooled)
    for (const title of ['Scope', 'Style']) {
      const attempt = id()
      p.tasks.push({
        id: id(),
        title,
        worker: 'Ben',
        status: 'waiting',
        deps: [],
        at: 3,
        attempts: [{ id: attempt, worker: 'Ada', status: 'interrupted', startedAt: 1, endedAt: 2 }],
        moveNote: {
          worker: 'Ben',
          attempt,
          holdForBrief: true,
          previewMatched: true,
          atMove: briefReceipt(p),
        },
      })
    }
    updateBrief(p, { expectedRevision: 1, goals: 'Updated', constraints: '', conventions: '' })
    const s = view()
    const items = s.tasks.map((task) => ({
      task: task.id,
      worker: task.worker,
      expectedAssignmentVersion: task.assignmentVersion,
      expectedOwner: s.workers[0].missionVersion,
    }))
    const brief = briefReceipt(s)
    await act('confirmMoveBriefs', { brief, items })
    for (const task of view().tasks) assert.deepEqual(task.moveNote.confirmedBrief, brief)
    assert.deepEqual(calls, [])
  })

  test(mode + ' cannot close an interruption by moving it to an absent account', async (t) => {
    const { p, act, move, calls } = fixture(t, pooled)
    const task = await act('task', { worker: 'Ada', title: 'Review' })
    p.tasks[0].status = 'interrupted'
    p.issues.push({ id: 'issue', kind: 'interrupted', worker: 'Ada', task, at: 1, title: 'Check turn' })
    await assert.rejects(move(task), /account is unavailable/)
    assert.equal(p.tasks[0].worker, 'Ada')
    assert.ok(!p.issues[0].closed)
    assert.deepEqual(calls, [])
  })
}
