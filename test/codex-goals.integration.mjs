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
  'Relay keeps external goals dormant and disables native delegation on Relay-created threads',
  { timeout: 20000 },
  async (t) => {
    // Stop on any unsolicited turn so a regression cannot loop. Probe tool
    // discovery once per turn, without ever invoking a native agent.
    let expected = 'Synthetic history'
    const { c, root, requests } = await isolated(t, (body, n) => {
      const user = body.input.findLast((item) => item.role === 'user')
      if (!expected || user?.content[0]?.text !== expected) {
        c.close()
        throw new Error('Unexpected model request outside the scheduled assignment')
      }
      if (n % 2 === 1)
        return { type: 'tool_search_call', execution: 'client', arguments: { query: 'spawn_agent' } }
      expected = null
      return 'Synthetic result.'
    })
    // Codex can defer the entire multi_agent namespace to tool search.
    function availableTools() {
      const [request, reply] = requests.slice(-2)
      const search = reply.input.at(-1)
      assert.equal(search.type, 'tool_search_output')
      return [...request.tools, ...search.tools]
        .flatMap((x) => [x.name, ...(x.tools || []).map((tool) => tool.name)])
        .filter(Boolean)
    }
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
      config: { 'features.goals': true, 'features.multi_agent': true },
      dynamicTools: tools,
    })
    const threadId = thread.id
    const goal = async (threadId) => (await c.rpc('thread/goal/get', { threadId })).goal
    await c.rpc('turn/start', { threadId, input: input(expected) })
    await until(() => completed.length === 1, 'external seed turn')
    const external = availableTools()
    assert.ok(external.includes('create_goal'))
    assert.ok(external.includes('spawn_agent'))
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
      const names = availableTools()
      assert.ok(names.includes('relay_team') && names.includes('relay_delegate'))
      assert.deepEqual(
        names.filter((name) => ['create_goal', 'get_goal', 'update_goal'].includes(name)),
        [],
      )
      assert.doesNotMatch(JSON.stringify(requests.at(-1).input), /EXTERNAL_GOAL_ONLY/)
      return names
    }

    const source = await worker('Imported', { importId: threadId })
    await assign(source, 'Resume the worker')
    assert.equal(source.codex, threadId)
    assert.notEqual(source.managedDelegation, true)
    assert.deepEqual(await goal(threadId), original)

    const fork = await worker('Fork', { fork: source.id })
    assert.notEqual(fork.codex, threadId)
    assert.notEqual(fork.managedDelegation, true)
    assert.equal(await goal(fork.codex), null)
    await assign(fork, 'Review the fork')
    assert.equal(await goal(fork.codex), null)

    await act('archive', { id: source.id })
    await act('restore', { id: source.id })
    assert.deepEqual(await goal(threadId), original)
    await assign(source, 'Review after restore')

    // Codex 0.151 can retain the original multi-agent setting on imported
    // threads and their forks. Verify the lifecycle we control from creation.
    const managed = async (w, title) => {
      const names = await assign(w, title)
      assert.equal(w.managedDelegation, true)
      assert.deepEqual(
        names.filter((name) => name === 'spawn_agent' || name.startsWith('multi_agent')),
        [],
      )
    }
    const fresh = await worker('Fresh')
    await managed(fresh, 'Start a new worker')
    const freshId = fresh.codex
    await reconnect(c)
    await managed(fresh, 'Resume the Relay worker')
    assert.equal(fresh.codex, freshId)
    const branch = await worker('Branch', { fork: fresh.id })
    await managed(branch, 'Review the Relay fork')

    // The app-server can return idle before starting a goal continuation.
    await wait(350)
    assert.deepEqual(starts, [threadId, threadId, fork.codex, threadId, freshId, freshId, branch.codex])
    assert.deepEqual(completed, Array(starts.length).fill('completed'))
    assert.equal(requests.length, 2 * starts.length)
    await reconnect(c)
    assert.deepEqual(await goal(threadId), original)
    assert.equal(await goal(fork.codex), null)
  },
)
