import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { openStopReview } from '../server/stop-uncertain.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

// Relay loses the completion. Only the original Codex profile has the dispatched input.
function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Local', temporaryRepository(t), 'main')
  db.save(p)
  const threadId = id()
  const turn = id()
  const calls = []
  let input
  function client(name) {
    return Object.assign(new EventEmitter(), {
      provider: name === 'replacement' ? 'claude' : 'codex',
      online: true,
      signedIn: true,
      async rpc(method, params) {
        calls.push({ name, method })
        assert.equal(name, 'work')
        if (method === 'thread/start' || method === 'thread/resume' || method === 'thread/read')
          return { thread: { id: threadId, cwd: p.cwd, status: { type: 'idle' } } }
        if (method === 'turn/start') {
          input = {
            type: 'userMessage',
            id: 'input',
            clientId: params.clientUserMessageId,
            content: params.input,
          }
          return { turn: { id: turn, status: 'inProgress' } }
        }
        if (method === 'thread/turns/list') return { data: [{ id: turn, threadId, status: 'completed' }] }
        if (method === 'thread/items/list') {
          const reply = { type: 'agentMessage', id: 'reply', phase: 'final_answer', text: 'Work reply' }
          return { data: [reply, input].map((item) => ({ turnId: turn, threadId, item })) }
        }
        assert.equal(method, 'thread/name/set')
        return {}
      },
    })
  }
  function start(profile = 'work') {
    const accounts = [{ id: 'default', name: 'Default', client: client('default') }]
    if (profile !== 'missing') accounts.push({ id: 'work', name: 'Work', client: client(profile) })
    const c = new Coordinator(db, new CodexPool(accounts), undefined, {
      observeCheckout: () => ({ branch: 'main', revision: 'a'.repeat(40), dirty: false }),
    })
    const act = async (type, fields) => {
      const result = await c.action({ type, project: p.id, key: id(), ...fields })
      await flush()
      return result
    }
    return { c, act, project: c.projects[0] }
  }
  return { start, calls, turn, db }
}

for (const profile of ['missing', 'replacement']) {
  for (const stop of [false, true]) {
    test(`Resume preserves an interruption with a ${profile} profile${stop ? ' and uncertain stop' : ''}`, async (t) => {
      const { start, calls, turn, db } = fixture(t)
      const initial = start()
      const worker = await initial.act('worker', { name: 'Work', role: 'Developer', accountId: 'work' })
      const task = await initial.act('task', { worker, title: 'Review changes' })
      const [owner] = initial.project.workers
      assert.equal(owner.run.turn, turn)
      if (stop) {
        owner.run.stop = 'interrupt'
        openStopReview(initial.c, initial.project, owner, owner.run)
      }
      calls.length = 0
      const { c, act, project } = start(profile)
      const [row] = c.snapshot().projects[0].tasks
      const issue = project.issues.find((i) => i.task === task && !i.closed)
      assert.equal(row.status, 'interrupted')
      assert.equal(Boolean(issue.stop), stop)
      const expected = {
        expectedAssignmentVersion: row.assignmentVersion,
        expectedAttemptId: row.attempts[0].id,
      }
      await assert.rejects(act('resume', { id: task, ...expected }), /account|profile|provider/i)
      await assert.rejects(
        act('resolve', { id: issue.id, answer: 'Resume', ...expected }),
        /account|profile|provider/i,
      )
      c.client.emit('ready', 'default')
      await flush()
      for (const state of [project, db.load()[0]]) {
        assert.equal(state.tasks[0].status, 'interrupted')
        assert.ok(state.issues.some((i) => i.id === issue.id && !i.closed && Boolean(i.stop) === stop))
      }
      assert.deepEqual(calls, [])
      if (stop) return

      const restored = start()
      restored.c.client.emit('ready', 'work')
      await flush()
      const target = {
        task,
        worker,
        attempt: expected.expectedAttemptId,
        turn,
        expectedAssignmentVersion: expected.expectedAssignmentVersion,
      }
      const review = await restored.act('reviewRecovery', target)
      assert.ok(review.eligible, review.reason)
      await restored.act('recoverResult', { ...target, review: review.review })
      assert.equal(restored.project.issues[0].result, 'Work reply')
      assert.ok(calls.every(({ name, method }) => name === 'work' && method !== 'turn/start'))
    })
  }
}
