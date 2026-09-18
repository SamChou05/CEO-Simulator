// node --test test/efficiency-delegated.integration.mjs
// Installed CLI, scripted Responses loopback. Measure serialized JSON, never the
// fixture's fabricated usage fields. This is a transport trial, not model quality.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readdirSync } from 'node:fs'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { input, options, tools as relayTools } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'
import { coordinationUsage, perVerified } from './helpers/coordination-usage.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const settings = { model: 'gpt-5.2', effort: 'medium' }
const regions = ['East', 'West']
const batch = (index, East, West, expected) => ({
  goal:
    'Reconcile signed amounts in cents. Return JSON [East subtotal, West subtotal, total]. Batch ' +
    index +
    ' · ' +
    JSON.stringify({ East, West }),
  expected,
})
const cases = [
  batch(1, [50, -7, 19], [20, 35, -5], [62, 50, 112]),
  batch(2, [37, -40, 1], [17, 0, 21], [-2, 38, 36]),
  batch(3, [19, -9, -10], [-1, -2, -3], [0, -6, -6]),
  batch(4, [91, 72, -3], [11, 15, -9], [160, 17, 177]),
]

const sum = (values) => values.reduce((a, b) => a + b, 0)
const answer = (east, west) => JSON.stringify([east, west, east + west])
const parts = (items, role) =>
  items.filter((x) => x.role === role).flatMap((x) => x.content.map((p) => p.text))
const toolNames = relayTools.map((x) => x.name)
const followUp = (body) => body.input.at(-1).type === 'function_call_output'
const bytes = (value) => Buffer.byteLength(JSON.stringify(value))

// No expected answers or coordinator state enter the script. The captain
// combines the two actual, current reports, not operands from an earlier turn.
function respond(path, body) {
  const text = parts(body.input, 'user').at(-1)
  const data = JSON.parse(text.split(' · ').at(-1))
  if (path !== 'delegated') return answer(sum(data.East), sum(data.West))
  if (text.startsWith('Subtotal ')) return JSON.stringify({ region: data.region, cents: sum(data.values) })
  const active = activeMarker(body.input)
  if (active.mode === 'continuation') {
    const group = active.groups.relayResults
    const current = parts(body.input, 'user').filter((s) => s.startsWith('<external_' + group.id + 'p'))
    const reports = JSON.parse(providerGroup(current, 'relayResults', group))
    assert.equal(reports.length, 2)
    const values = Object.fromEntries(
      reports.map((r) => {
        assert.equal(r.source, 'result')
        assert.equal(r.truncated, false)
        const { region, cents } = JSON.parse(r.text)
        return [region, cents]
      }),
    )
    assert.deepEqual(Object.keys(values).sort(), regions)
    return answer(values.East, values.West)
  }
  if (!followUp(body)) return tool('relay_team', {})
  const result = JSON.parse(body.input.at(-1).output)
  if (result.team) {
    for (const name of regions) assert.ok(result.team.some((w) => w.name === name && w.receiveDelegation))
  } else {
    assert.ok(result.task && regions.includes(result.worker))
    if (result.worker === 'West') return 'Waiting for both subtotals.'
  }
  const region = result.team ? 'East' : 'West'
  return tool('relay_delegate', {
    to: region,
    goal: 'Subtotal signed cents · ' + JSON.stringify({ region, values: data[region] }),
    context: 'Use only these amounts.',
    expected: 'JSON with region and cents.',
  })
}

function measure(rows) {
  return {
    queries: rows.length,
    toolFollowUps: rows.filter(followUp).length,
    inputBytes: sum(rows.map((r) => bytes(r.input))),
    toolSchemaBytes: sum(rows.map((r) => bytes(r.tools))),
  }
}

test(
  'four matched goals on direct Codex, solo Relay and delegated Relay threads',
  { timeout: 45000 },
  async (t) => {
    // Both Relay scenarios expose identical tools. Only the active trial chooses the script.
    let scenario
    const { c, requests } = await isolated(
      t,
      (body) => {
        assert.ok(scenario, 'Unexpected query outside a goal')
        return respond(scenario, body)
      },
      [],
    )
    const cwd = temporaryRepository(t)
    // The helper's bootstrap thread has Relay developer instructions. Use a
    // clean native thread with matching safety settings instead, no Relay tools.
    const { sandbox, approvalPolicy, approvalsReviewer, config } = options(cwd)
    const { thread: solo } = await c.rpc('thread/start', {
      cwd,
      sandbox,
      approvalPolicy,
      approvalsReviewer,
      config,
    })
    assert.equal(solo.modelProvider, 'relay_mock')
    const db = new Store(':memory:')
    t.after(() => db.close())
    const coordinator = new Coordinator(db, c)
    const project = (workerLimit) =>
      Object.assign(makeProject('Ledger', cwd, 'main'), settings, { workerLimit })
    const relaySolo = project(1)
    const delegated = project(3)
    coordinator.projects.push(relaySolo, delegated)
    const act = (p, type, fields) => coordinator.action({ type, project: p.id, key: id(), ...fields })
    await act(relaySolo, 'worker', { name: 'Analyst', role: 'Reconcile' })
    await act(delegated, 'worker', { name: 'Captain', role: 'Reconcile', lead: true })
    for (const name of regions) await act(delegated, 'worker', { name, role: 'Subtotal' })

    const starts = [],
      finished = [],
      outputs = new Map(),
      tools = []
    const packets = [],
      sideEffects = []
    c.on('event', (packet) => {
      const { method, params } = packet
      if (['turn/started', 'turn/completed', 'thread/tokenUsage/updated'].includes(method))
        packets.push(packet)
      if (method === 'turn/started') starts.push(params.threadId)
      if (method === 'turn/completed') finished.push(params)
      if (method !== 'item/completed') return
      if (['commandExecution', 'fileChange'].includes(params.item.type)) sideEffects.push(params.item.type)
      if (params.item.type === 'dynamicToolCall') tools.push(params)
      if (params.threadId === solo.id && params.item.type === 'agentMessage')
        outputs.set(params.turnId, params.item.text)
    })
    const sent = []
    const rpc = c.rpc.bind(c)
    c.rpc = async (method, args) => {
      if (method !== 'turn/start') return rpc(method, args)
      const row = { threadId: args.threadId, cwd: args.cwd }
      sent.push(row)
      const reply = await rpc(method, args)
      row.turnId = reply.turn.id
      return reply
    }
    const paths = {
      solo: { threads: [solo.id], runs: [] },
      relaySolo: { project: relaySolo, runs: [] },
      delegated: { project: delegated, runs: [] },
    }
    for (const { goal, expected } of cases) {
      for (const [path, trial] of Object.entries(paths)) {
        scenario = path
        const from = requests.length
        const p = trial.project
        let output
        if (!p) {
          const { turn } = await c.rpc('turn/start', {
            threadId: solo.id,
            cwd,
            input: input(goal),
            ...settings,
          })
          await until(() => finished.some((q) => q.turn.id === turn.id), 'direct completion')
          output = outputs.get(turn.id)
        } else {
          const [owner, ...helpers] = p.workers
          const parent = await act(p, 'task', { worker: owner.id, title: goal })
          const task = p.tasks.find((row) => row.id === parent)
          await until(() => task.status === 'completed' || p.issues.length, path + ' completion')
          assert.equal(task.status, 'completed', p.issues[0]?.reason)
          assert.equal(activeMarker(requests[from].input).task, parent)
          const children = p.tasks.filter((x) => x.parent === parent)
          assert.deepEqual(children.map((x) => x.worker).sort(), helpers.map((w) => w.id).sort())
          assert.ok(children.every((x) => x.status === 'completed' && x.delegatedByLead))
          const threads = p.workers.map((w) => w.codex)
          trial.threads ??= threads
          assert.deepEqual(threads, trial.threads)
          output = task.result
        }
        scenario = undefined
        const rows = requests.slice(from)
        assert.deepEqual(JSON.parse(output), expected, path + ' reconciliation')
        for (const row of rows) {
          const advertised = row.tools.map((x) => x.name).filter((name) => name?.startsWith('relay_'))
          assert.deepEqual(advertised, p ? toolNames : [])
        }
        const user = parts(rows[0].input, 'user')
        assert.equal(user.at(-1), goal)
        for (const earlier of cases.slice(0, trial.runs.length)) assert.ok(user.includes(earlier.goal))
        trial.runs.push(rows)
      }
    }

    // Keep counting after the last completion and through process exit. No
    // deduplication, sampling, or exclusion of repeated input prefixes.
    await wait(300)
    const offline = once(c, 'offline')
    c.close()
    await offline
    const threads = Object.values(paths).flatMap((trial) => trial.threads)
    assert.equal(new Set(threads).size, 5)
    assert.deepEqual(readdirSync(cwd), ['.git'])
    assert.deepEqual(sideEffects, [])
    for (const p of [relaySolo, delegated])
      assert.equal(p.notes.length + p.messages.length + p.issues.length, 0)
    assert.equal(requests.length, sum(Object.values(paths).map((trial) => trial.runs.flat().length)))
    for (const request of requests) {
      assert.equal(request.model, settings.model)
      assert.equal(request.reasoning.effort, settings.effort)
    }
    for (const args of sent) assert.equal(args.cwd, cwd)
    assert.equal(finished.length, starts.length)
    assert.ok(finished.every((q) => q.turn.status === 'completed'))
    assert.ok(tools.every(({ threadId, item }) => threadId === paths.delegated.threads[0] && item.success))
    assert.equal(relaySolo.tasks.length, cases.length)
    assert.ok(!relaySolo.workers[0].lead)
    const count = (thread) => starts.filter((x) => x === thread).length
    const report = { provenance: 'scripted', ...settings, goals: cases.length }
    for (const [path, { threads, runs }] of Object.entries(paths)) {
      const helperStarts = sum(threads.slice(1).map(count))
      const turnStarts = count(threads[0]) + helperStarts
      const totals = measure(runs.flat())
      const belongs = (row) => threads.includes(row.threadId)
      const events = packets.filter((e) => belongs(e.params))
      const submitted = sent.filter(belongs)
      const usage = coordinationUsage(events, { provenance: 'scripted' })
      assert.equal(usage.turns, turnStarts)
      assert.equal(usage.invalidEvents, 0)
      assert.equal(usage.reportedTurns, 0)
      assert.equal(usage.tokens, null)
      assert.equal(usage.complete, false)
      // This script has one query per start plus one per successful tool.
      // Compare actual turn IDs too: a native wake has no matching Relay or solo RPC.
      const unsolicitedStarts = usage.byTurn.filter(
        (row) => !submitted.some((s) => s.threadId === row.threadId && s.turnId === row.turnId),
      ).length
      const extraSubmissions = submitted.length - cases.length * (path === 'delegated' ? 4 : 1)
      const extraQueries = totals.queries - cases.length * (path === 'delegated' ? 7 : 1)
      report[path] = {
        correct: runs.length,
        turnStarts,
        helperStarts,
        unsolicitedStarts,
        extraSubmissions,
        extraQueries,
        retries: totals.queries - turnStarts - tools.filter(belongs).length,
        ...totals,
        perGoal: runs.map(measure),
        perVerified: perVerified(
          runs.length,
          totals.queries,
          totals.inputBytes,
          totals.toolSchemaBytes,
          usage.tokens,
        ),
        tokens: usage.tokens,
        reportedTurns: usage.reportedTurns,
        costUSD: null,
      }
    }
    t.diagnostic('relay-efficiency-delegated ' + JSON.stringify(report))
    for (const result of [report.solo, report.relaySolo, report.delegated]) {
      assert.equal(result.queries, sum(result.perGoal.map((r) => r.queries)))
      assert.equal(result.unsolicitedStarts, 0)
      assert.equal(result.extraSubmissions, 0)
      assert.equal(result.extraQueries, 0)
      assert.equal(result.retries, 0)
    }
    assert.equal(sent.length, starts.length)
    // Reject any extra submissions, native wakeups or retried provider calls.
    const n = cases.length
    assert.deepEqual(threads.map(count), [n, n, 2 * n, n, n])
    assert.equal(starts.length, 6 * n)
    assert.deepEqual(
      tools.map(({ item }) => item.tool),
      cases.flatMap(() => ['relay_team', 'relay_delegate', 'relay_delegate']),
    )
    assert.equal(report.solo.queries, n)
    assert.equal(report.relaySolo.queries, n)
    assert.equal(report.delegated.queries, 7 * n)
    assert.equal(report.delegated.toolFollowUps, tools.length)
  },
)
