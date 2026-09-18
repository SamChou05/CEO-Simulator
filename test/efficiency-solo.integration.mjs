// One installed app-server, two fresh native threads and the same read-only work.
// The loopback usage counters are synthetic. JSON byte counts include full history.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { input, options } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'
import { coordinationUsage, perVerified } from './helpers/coordination-usage.mjs'

const days = 8
const title = (day) =>
  `Reconcile batch-${day}.json. Start with the previous closing balances (initially zero). ` +
  'Apply posted unit deltas once per ID within this batch. Return only closing JSON balances for café and tea.'
const prompt = (body) => body.input.findLast((item) => item.role === 'user').content.at(-1).text
const bytes = (value) => Buffer.byteLength(JSON.stringify(value), 'utf8')
const relayTool = (t) => t.name?.startsWith('relay_')

// Both paths must read each batch through the CLI. The responder has no
// access to the checkout, task store or expected totals, only model input.
function respond(body) {
  const day = /^Reconcile batch-(\d+)\.json/.exec(prompt(body))[1]
  const last = body.input.at(-1)
  if (last.type !== 'function_call_output')
    return tool('exec_command', { cmd: `cat batch-${day}.json`, login: false })
  const rows = JSON.parse(last.output.trimEnd().split('\n').at(-1))
  const previous = body.input.findLast((item) => item.role === 'assistant')
  const balances = previous ? JSON.parse(previous.content.at(-1).text) : { café: 0, tea: 0 }
  const seen = new Set()
  for (const [id, sku, units, status] of rows) {
    if (status !== 'posted' || seen.has(id)) continue
    seen.add(id)
    balances[sku] += units
  }
  return JSON.stringify(balances)
}

// The ledger adds day + 6 coffees and 3 * day teas. Check the closed form
// independently of the responder and of the other thread's answers.
function accept(text, day) {
  const series = (day * (day + 1)) / 2
  assert.deepEqual(JSON.parse(text), { café: series + 6 * day, tea: 3 * series })
}

// A native request can include earlier context again as conversation history.
// Count the bytes actually carried each time, including those earlier copies.
function contextBytes(requests) {
  let markers = 0
  let bodies = 0
  let firstBody
  for (const { input } of requests) {
    const parts = input
      .filter((item) => item.role === 'developer')
      .flatMap((item) => item.content.map((part) => part.text))
    for (const part of parts) {
      if (part.startsWith('<relayActive>')) markers += Buffer.byteLength(part)
      if (part.startsWith('<relayBody')) bodies += Buffer.byteLength(part)
    }
    if (!markers) continue
    const current = activeMarker(input).groups.relayBody
    // This fixture changes the user task, never the worker's scope or authority.
    firstBody ??= current
    assert.deepEqual(current, firstBody)
    const body = providerGroup(parts, 'relayBody', current)
    assert.match(body, /Inventory analyst/)
    assert.doesNotMatch(body, /Reconcile batch-/)
  }
  return { markers, bodies }
}

function report(rows, events) {
  const { turns, reportedTurns, invalidEvents, complete, tokens, byTurn } = coordinationUsage(events, {
    provenance: 'scripted',
  })
  assert.equal(turns, rows.length)
  assert.equal(invalidEvents, 0)
  assert.equal(complete, false)
  assert.equal(reportedTurns, 0)
  assert.equal(tokens, null)
  assert.deepEqual(
    byTurn.map((row) => row.turnId),
    rows.map((row) => row.turn),
  )
  const starts = new Set(events.filter((e) => e.method === 'turn/started').map((e) => e.params.turn.id))
  assert.ok(rows.every((row) => starts.has(row.turn)))
  const toolCalls = rows.reduce((sum, row) => sum + row.commands, 0)

  const requests = rows.flatMap((row) => row.requests)
  const total = (key) => requests.reduce((sum, request) => sum + bytes(request[key]), 0)
  const inputBytes = total('input')
  const toolBytes = total('tools')
  return {
    wallMs: Number(rows.at(-1).elapsed.toFixed(2)),
    verifiedCompletions: rows.length,
    logicalTurns: turns,
    // Each command needs one additional model response in this script.
    retries: requests.length - toolCalls - turns,
    toolCalls,
    unwantedWakeUps: starts.size - rows.length,
    providerRequests: requests.length,
    inputBytes,
    toolBytes,
    contextTextBytes: contextBytes(requests),
    perVerified: perVerified(rows.length, requests.length, inputBytes, toolBytes, tokens),
    reportedTurns,
    tokens,
  }
}

test('matched solo inventory reconciliation in Relay and ordinary Codex', { timeout: 30000 }, async (t) => {
  const { c, root, requests } = await isolated(t, respond)
  const cwd = join(root, 'inventory')
  execFileSync('git', ['init', '--quiet', '-b', 'main', cwd])
  for (let day = 1; day <= days; day++) {
    const sale = [3, 'café', -4, 'posted']
    writeFileSync(
      join(cwd, `batch-${day}.json`),
      JSON.stringify([
        [1, 'café', 10 + day, 'posted'],
        [2, 'tea', 3 * day, 'posted'],
        sale,
        [4, 'tea', -9, 'void'],
        sale,
      ]),
    )
  }
  const db = new Store(':memory:')
  t.after(() => db.close())
  const relay = new Coordinator(db, c)
  const act = (type, data) => relay.action({ type, key: id(), ...data })
  const project = await act('open', { cwd })
  const worker = await act('worker', { project, name: 'Auditor', role: 'Inventory analyst' })
  const p = relay.projects.find((row) => row.id === project)
  const [w] = p.workers
  const events = []
  const done = new Map()
  c.on('event', (packet) => {
    const { method, params } = packet
    if (['turn/started', 'turn/completed', 'thread/tokenUsage/updated'].includes(method)) events.push(packet)
    if (method === 'turn/completed') done.set(params.turn.id, params.turn.status)
  })
  const rpc = t.mock.method(c, 'rpc')
  async function run(isRelay) {
    const rows = []
    // Include first binding and completion observation, exclude setup and history reads.
    const start = performance.now()
    let thread
    if (!isRelay) {
      const config = options(cwd)
      delete config.developerInstructions
      thread = (await c.rpc('thread/start', config)).thread.id
    }
    for (let day = 1; day <= days; day++) {
      const offset = requests.length
      const text = title(day)
      let turn, key
      if (isRelay) {
        key = await act('task', { project, worker, title: text })
        const task = p.tasks.find((t) => t.id === key)
        await until(() => task.status === 'completed' && !w.run, 'Relay completion ' + day)
        thread ??= w.codex
        assert.equal(w.codex, thread)
        assert.equal(task.attempts.length, 1)
        turn = task.attempts[0].turn
        accept(task.result, day)
      } else {
        const result = await c.rpc('turn/start', { threadId: thread, cwd, input: input(text) })
        turn = result.turn.id
        await until(() => done.has(turn), 'direct completion ' + day)
      }
      const elapsed = performance.now() - start
      assert.equal(done.get(turn), 'completed')
      const pair = requests.slice(offset)
      assert.equal(pair.length, 2)
      assert.equal(pair[0].input.at(-1).role, 'user')
      assert.equal(pair[1].input.at(-1).type, 'function_call_output')
      for (const request of pair) {
        assert.equal(prompt(request), text)
        assert.equal(request.tools.some(relayTool), isRelay)
        if (isRelay) assert.equal(activeMarker(request.input).task, key)
        else assert.doesNotMatch(JSON.stringify(request.input), /<relayActive>/)
      }
      rows.push({ turn, requests: pair, elapsed })
    }
    const history = await c.history(thread)
    assert.equal(history.length, days)
    for (const [index, { id, items }] of history.entries()) {
      const row = rows[index]
      assert.equal(id, row.turn)
      const day = index + 1
      const commands = items.filter((item) => item.type === 'commandExecution')
      row.commands = commands.length
      assert.equal(commands.length, 1)
      assert.equal(commands[0].cwd, cwd)
      assert.equal(commands[0].exitCode, 0)
      assert.equal(commands[0].id, row.requests[1].input.at(-1).call_id)
      const users = items.filter((x) => x.type === 'userMessage')
      assert.deepEqual(
        users.flatMap((x) => x.content.map((c) => c.text)),
        [title(day)],
      )
      const replies = items.filter((x) => x.type === 'agentMessage')
      assert.equal(replies.length, 1)
      accept(replies[0].text, day)
    }
    return { thread, rows }
  }
  const managed = await run(true)
  const direct = await run(false)
  const bindings = await Promise.all(
    rpc.mock.calls.filter((call) => call.arguments[0] === 'thread/start').map((call) => call.result),
  )
  assert.equal(bindings.length, 2)
  assert.notEqual(managed.thread, direct.thread)
  assert.deepEqual(
    bindings.map((b) => b.thread.id),
    [managed.thread, direct.thread],
  )
  assert.deepEqual(bindings[0].sandbox, bindings[1].sandbox)
  for (const binding of bindings) {
    assert.equal(binding.thread.modelProvider, 'relay_mock')
    assert.equal(binding.cwd, cwd)
    assert.equal(binding.sandbox.type, 'workspaceWrite')
    assert.equal(binding.sandbox.networkAccess, false)
    assert.equal(binding.approvalPolicy, 'on-request')
    assert.equal(binding.approvalsReviewer, 'user')
  }
  assert.deepEqual(new Set(events.map((e) => e.params.threadId)), new Set([managed.thread, direct.thread]))
  assert.equal(done.size, days * 2)
  assert.equal(requests.length, days * 4)
  assert.equal(p.issues.length + p.messages.length, 0)
  const {
    model,
    reasoning: { effort },
  } = requests[0]
  assert.ok(model && effort)
  const nativeTools = requests[0].tools.filter((t) => !relayTool(t))
  for (const req of requests) {
    assert.equal(req.model, model)
    assert.equal(req.reasoning.effort, effort)
    assert.deepEqual(
      req.tools.filter((t) => !relayTool(t)),
      nativeTools,
    )
  }
  const prefix = ({ thread, rows }, count) => {
    const side = events.filter((e) => e.params.threadId === thread)
    const next = side.findIndex((e) => e.method === 'turn/started' && e.params.turn.id === rows[count]?.turn)
    return report(rows.slice(0, count), next < 0 ? side : side.slice(0, next))
  }
  const compare = (count) => {
    const pair = { relay: prefix(managed, count), direct: prefix(direct, count) }
    for (const result of Object.values(pair)) {
      assert.equal(result.retries, 0)
      assert.equal(result.unwantedWakeUps, 0)
    }
    assert.equal(pair.relay.providerRequests, pair.direct.providerRequests)
    return pair
  }
  t.diagnostic(
    'relay-efficiency-solo ' +
      JSON.stringify({
        provenance: 'scripted',
        model,
        effort,
        first: compare(1),
        session: compare(days),
      }),
  )
})
