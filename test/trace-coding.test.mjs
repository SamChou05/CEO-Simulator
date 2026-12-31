import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { ClaudeClient } from '../server/providers/claude/client.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { workflowService } from '../server/workflows.mjs'
import { traceService } from '../server/traces.mjs'
import { claudeFixture } from './helpers/claude-cli.mjs'
import { until } from './helpers/codex-loopback.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

// Drive Relay's normal dispatch, Inbox and stop paths with scripted native packets.
async function setup(t, { failStart = false, claude = false, learn = false } = {}) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const service = traceService(store.db)
  service.request({ space: 'coding', action: 'settings', enabled: true, days: 30, expected: 0 })
  const workflows = workflowService(store.db, {})
  if (learn) await workflows.request({ space: 'coding', action: 'settings', enabled: true, expected: 0 })
  const learned = () => workflows.request({ space: 'coding', action: 'inspect' })
  const runs = () => service.request({ space: 'coding', action: 'inspect' }).runs
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    close() {},
    answer() {},
    async rpc(method) {
      if (method === 'thread/start') return { thread: { id: id(), status: { type: 'idle' } } }
      if (method === 'turn/start') {
        if (failStart) throw new Error('PRIVATE_TRANSPORT_FAILURE')
        return { turn: { id: id(), status: 'inProgress' } }
      }
      return {}
    },
  })
  let transport = client
  const profile = { name: 'PRIVATE_NAME', role: 'Reviewer' }
  if (claude) {
    const { executable, home, cwd } = claudeFixture(t)
    const selection = { model: 'claude-sonnet-4-6', effort: 'medium' }
    const remote = new ClaudeClient({ executable, home, workspace: cwd, selection })
    transport = new CodexPool([
      { id: 'default', name: 'Default', client },
      { id: 'claude_demo', name: 'Claude', client: remote },
    ])
    t.after(() => transport.close())
    await transport.connect()
    Object.assign(profile, selection, { accountId: 'claude_demo', receiveDelegation: false })
  }
  const relay = new Coordinator(store, transport, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  const p = makeProject('PRIVATE_PROJECT', temporaryRepository(t), 'main')
  relay.projects.push(p)
  const action = (type, data) => relay.action({ project: p.id, type, key: id(), ...data })
  const worker = await action('worker', profile)
  const task = await action('task', { worker, title: 'PRIVATE_ASSIGNMENT', ...(learn && { review: true }) })
  await flush()
  const [w] = p.workers
  const event = (method, data, request) =>
    client.emit(request ? 'request' : 'event', {
      id: request,
      method,
      params: { threadId: w.codex, turnId: w.run.turn, ...data },
    })
  const finish = (status, items) => event('turn/completed', { turn: { id: w.run.turn, status, items } })
  return { p, runs, client, action, event, finish, task, learned }
}

test('native tools and approval outcomes are scoped, deduplicated and stripped of content', async (t) => {
  const { p, runs, action, event, finish } = await setup(t)
  const command = { type: 'commandExecution', id: 'PRIVATE_CMD_ID', command: 'PRIVATE_COMMAND' }
  const changes = [{ path: 'PRIVATE_PATH', diff: 'PRIVATE_DIFF' }]
  const patch = { type: 'fileChange', id: 'PRIVATE_FILE_ID', changes }
  const mcp = { type: 'mcpToolCall', id: 'PRIVATE_MCP_ID', server: 'PRIVATE_HOST' }
  const tokenUsage = { total: { totalTokens: 41 }, last: { totalTokens: 41 } }
  event('thread/tokenUsage/updated', { tokenUsage })
  event('thread/tokenUsage/updated', { tokenUsage })
  for (const turnId of ['unrelated', undefined]) event('item/started', { turnId, item: mcp })
  event('item/started', { item: command })
  event('item/started', { item: command })
  event('item/commandExecution/requestApproval', { itemId: command.id, command: command.command }, id())
  await action('resolve', { id: p.issues[0].id, answer: 'Allow once' })
  const failed = { ...command, exitCode: 1, status: 'completed', aggregatedOutput: 'PRIVATE_STDOUT' }
  event('item/completed', { item: failed })
  event('item/started', { item: patch })
  event('item/fileChange/requestApproval', { itemId: patch.id }, id())
  await action('resolve', { id: p.issues[0].id, answer: 'Allow once' })
  const applied = { ...patch, status: 'completed' }
  event('item/completed', { item: applied })
  event('item/started', { item: patch })
  finish('completed', [
    failed,
    applied,
    { ...mcp, status: 'completed', result: { isError: true, text: 'PRIVATE_MCP' } },
    { type: 'webSearch', id: 'PRIVATE_SEARCH_ID', query: 'PRIVATE_QUERY' },
    { type: 'agentMessage', id: id(), text: 'PRIVATE_RESPONSE' },
  ])
  const [run] = runs()
  assert.equal(run.status, 'succeeded')
  assert.equal(run.provider, 'codex')
  assert.equal(run.coverage, 'events')
  assert.equal(run.tokens, 41)
  const tools = run.events.filter((e) => e.tool)
  assert.deepEqual(
    tools.map((e) => [e.kind, e.tool]),
    [
      ['tool.started', 'command'],
      ['approval.requested', 'command'],
      ['approval.accepted', 'command'],
      ['tool.failed', 'command'],
      ['tool.started', 'file'],
      ['approval.requested', 'file'],
      ['approval.accepted', 'file'],
      ['tool.succeeded', 'file'],
      ['change.applied', 'file'],
      ['tool.failed', 'mcp'],
      ['tool.completed', 'search'],
    ],
  )
  assert.ok(tools[0].item)
  assert.equal(tools[0].item, tools[3].item)
  assert.equal(tools[4].item, tools[8].item)
  assert.notEqual(tools[0].item, tools[4].item)
  assert.doesNotMatch(JSON.stringify(run), /PRIVATE_/)

  // Native IDs can repeat in a subsequent turn on the very same worker.
  await action('task', { worker: p.workers[0].id, title: 'Follow up' })
  await flush()
  event('item/started', { item: command })
  finish('interrupted')
  const [next] = runs()
  assert.equal(next.worker, run.worker)
  assert.equal(next.events.length, 1)
  assert.ok(next.events[0].item)
  assert.notEqual(next.events[0].item, tools[0].item)
})

test('declines, changed patches and provider retirements do not imply execution', async (t) => {
  const { p, runs, event, action, finish } = await setup(t)
  event('item/commandExecution/requestApproval', { itemId: 'cmd' }, id())
  await action('resolve', { id: p.issues[0].id, answer: 'Decline' })
  event('item/fileChange/requestApproval', { itemId: 'edit' }, id())
  event('item/fileChange/patchUpdated', { itemId: 'edit', changes: [{ path: 'a', diff: 'new' }] })
  const requestId = id()
  event('item/permissions/requestApproval', { permissions: { network: { enabled: true } } }, requestId)
  event('serverRequest/resolved', { requestId })
  finish('failed')
  const [run] = runs()
  assert.equal(run.status, 'failed')
  assert.deepEqual(
    run.events.filter((e) => e.tool).map((e) => e.kind),
    [
      'approval.requested',
      'approval.rejected',
      'approval.requested',
      'approval.rejected',
      'approval.requested',
      'approval.resolved',
    ],
  )
})

test('an unacknowledged start or disconnect closes the trace without recording provider errors', async (t) => {
  for (const failStart of [true, false]) {
    const { client, runs } = await setup(t, { failStart })
    if (!failStart) client.emit('offline', 'PRIVATE_DISCONNECT')
    assert.deepEqual(
      runs().map((r) => r.status),
      [failStart ? 'failed' : 'interrupted'],
    )
    assert.doesNotMatch(JSON.stringify(runs()), /PRIVATE_/)
  }
})

test('cancellation is recorded only if the interruption beats completion', async (t) => {
  for (const status of ['completed', 'interrupted']) {
    const { runs, action, task, finish } = await setup(t)
    await action('cancel', { id: task })
    finish(status)
    assert.deepEqual(
      runs().map((r) => r.status),
      [status === 'completed' ? 'succeeded' : 'cancelled'],
    )
  }
})

test('direct Claude uses summary coverage and omits even an echoed prompt from the CLI fixture', async (t) => {
  const { runs, p } = await setup(t, { claude: true })
  await until(() => !p.workers[0].run, 'Claude fixture')
  assert.equal(p.tasks[0].status, 'completed', p.issues[0]?.reason)
  const [run] = runs()
  assert.equal(run.status, 'succeeded')
  assert.equal(run.provider, 'claude')
  assert.equal(run.operation, 'chat')
  assert.equal(run.coverage, 'summary')
  assert.doesNotMatch(JSON.stringify(run), /PRIVATE_/)
})

test('steering is a decision within a run and does not retain its text', async (t) => {
  const { p, runs, action } = await setup(t)
  const worker = p.workers[0]
  await action('chat', { worker: worker.id, expectedTurnId: worker.run.turn, text: 'PRIVATE_STEER' })
  assert.deepEqual(
    runs().flatMap((r) => r.events.map((e) => e.kind)),
    ['steer.accepted'],
  )
  assert.doesNotMatch(JSON.stringify(runs()), /PRIVATE/)
})

test('a reviewed assignment learns only its visible final answer after the committed Inbox decision', async (t) => {
  const { p, action, event, finish, learned, runs } = await setup(t, { learn: true })
  const item = { type: 'agentMessage', id: id(), phase: 'final_answer', text: 'Found two overdue handoffs.' }
  event('item/completed', { item: { ...item, id: id(), phase: 'commentary', text: 'INTERNAL' } })
  event('item/completed', { item })
  finish('completed', [item])
  assert.equal((await learned()).examples.length, 0)
  assert.equal(p.issues[0].kind, 'review')
  await action('resolve', { id: p.issues[0].id, answer: 'Accept result' })
  const snapshot = await learned()
  assert.equal(snapshot.examples.length, 1)
  assert.equal(snapshot.examples[0].result, item.text)
  assert.equal(snapshot.examples[0].request, 'PRIVATE_ASSIGNMENT')
  assert.equal(snapshot.examples[0].outcome, 'applied')
  assert.doesNotMatch(JSON.stringify(snapshot), /INTERNAL/)
  assert.doesNotMatch(JSON.stringify(runs()), /PRIVATE|handoffs/)
})
