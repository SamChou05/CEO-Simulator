// Run with node --test test/codex-goals.integration.mjs
import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { input, tools } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'

async function reconnect(c) {
  const stopped = once(c, 'offline')
  c.close()
  await stopped
  await c.connect()
}

test(
  'Relay leaves an external goal untouched across resume, fork, restore and ordinary assignments',
  { timeout: 20000 },
  async (t) => {
    // One synthetic answer per explicit assignment. Stop the fixture if a
    // native goal unexpectedly starts a turn, so a regression cannot loop.
    let expected = 'Synthetic history'
    const { c, root, requests } = await isolated(t, (body) => {
      const user = body.input.findLast((item) => item.role === 'user')
      if (!expected || user?.content[0]?.text !== expected) {
        c.close()
        throw new Error('Unexpected model request outside the scheduled assignment')
      }
      expected = null
      return 'Synthetic result.'
    })
    const starts = []
    const completed = []
    c.on('event', ({ method, params }) => {
      if (method === 'turn/started') starts.push(params.threadId)
      if (method === 'turn/completed') completed.push(params.turn.status)
    })

    // Simulate a goal-enabled client. Set the objective only after unloading
    // the thread, since setting an active goal on a live thread starts work.
    const { thread } = await c.rpc('thread/start', {
      cwd: root,
      sandbox: 'read-only',
      approvalPolicy: 'never',
      config: { 'features.goals': true },
      dynamicTools: tools,
    })
    const threadId = thread.id
    const goal = async (threadId) => (await c.rpc('thread/goal/get', { threadId })).goal
    await c.rpc('turn/start', { threadId, input: input(expected) })
    await until(() => completed.length === 1, 'external seed turn')
    assert.ok(requests[0].tools.some((x) => x.name === 'create_goal'))
    await reconnect(c)
    assert.equal(await goal(threadId), null)
    const { goal: original } = await c.rpc('thread/goal/set', {
      threadId,
      objective: 'EXTERNAL_GOAL_ONLY',
      status: 'active',
      tokenBudget: 500,
    })
    assert.equal(original.status, 'active')
    await reconnect(c)

    const db = new Store(':memory:')
    t.after(() => db.close())
    const coordinator = new Coordinator(db, c)
    const p = makeProject('Goals', root, 'main')
    coordinator.projects.push(p)
    const act = (type, data) => coordinator.action({ type, key: id(), project: p.id, ...data })
    const worker = async (name, extra) => {
      const key = await act('worker', { name, role: 'Reviewer', ...extra })
      return p.workers.find((w) => w.id === key)
    }
    const assign = async (w, title) => {
      expected = title
      const key = await act('task', { worker: w.id, title })
      const task = p.tasks.find((x) => x.id === key)
      await until(() => task.status === 'completed' || p.issues.some((i) => !i.closed), title)
      assert.equal(task.status, 'completed', p.issues[0]?.reason)
      assert.equal(task.result, 'Synthetic result.')
      const body = requests.at(-1)
      assert.ok(body.tools.some((x) => x.name === 'relay_team'))
      assert.ok(!body.tools.some((x) => ['create_goal', 'get_goal', 'update_goal'].includes(x.name)))
      assert.doesNotMatch(JSON.stringify(body.input), /EXTERNAL_GOAL_ONLY/)
    }

    const source = await worker('Imported', { importId: threadId })
    await assign(source, 'Resume the worker')
    assert.equal(source.codex, threadId)
    assert.deepEqual(await goal(threadId), original)

    const fork = await worker('Fork', { fork: source.id })
    assert.notEqual(fork.codex, threadId)
    assert.equal(await goal(fork.codex), null)
    await assign(fork, 'Review the fork')
    assert.equal(await goal(fork.codex), null)

    await act('archive', { id: source.id })
    await act('restore', { id: source.id })
    assert.deepEqual(await goal(threadId), original)
    await assign(source, 'Review after restore')
    const fresh = await worker('Fresh')
    await assign(fresh, 'Start a new worker')

    // The app-server can return idle before starting a goal continuation.
    await wait(350)
    assert.deepEqual(starts, [threadId, threadId, fork.codex, threadId, fresh.codex])
    assert.deepEqual(completed, Array(5).fill('completed'))
    assert.equal(requests.length, 5)
    await reconnect(c)
    assert.deepEqual(await goal(threadId), original)
    assert.equal(await goal(fork.codex), null)
  },
)
