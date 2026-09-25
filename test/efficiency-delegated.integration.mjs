// node --test test/efficiency-delegated.integration.mjs
// Set RELAY_TRIAL_GOALS=12 to repeat the four pairs of reports on the same threads.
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
const batch = (East, West, expected) => (index) => ({
  goal:
    'Reconcile signed amounts in cents. Return JSON [East subtotal, West subtotal, total]. Batch ' +
    index +
    ' · ' +
    JSON.stringify({ East, West }),
  expected,
})
const batches = [
  batch([50, -7, 19], [20, 35, -5], [62, 50, 112]),
  batch([37, -40, 1], [17, 0, 21], [-2, 38, 36]),
  batch([19, -9, -10], [-1, -2, -3], [0, -6, -6]),
  batch([91, 72, -3], [11, 15, -9], [160, 17, 177]),
]

// Distinct goal labels, intentionally identical helper inputs and reports.
const goals = process.env.RELAY_TRIAL_GOALS ?? '4'
assert.ok(['4', '12'].includes(goals), 'RELAY_TRIAL_GOALS must be 4 or 12')
const cases = Array.from({ length: Number(goals) }, (_, i) => batches[i % batches.length](i + 1))

const sum = (values) => values.reduce((a, b) => a + b, 0)
const answer = (east, west) => JSON.stringify([east, west, east + west])
const parts = (items, role) =>
  items.filter((x) => x.role === role).flatMap((x) => x.content.map((p) => p.text))
const toolNames = relayTools.map((x) => x.name)
const followUp = (body) => body.input.at(-1).type === 'function_call_output'
const bytes = (value) => Buffer.byteLength(JSON.stringify(value))

// Resolve only the current dispatch's content-addressed group, even with many
// older rosters in history. This trial uses the default delegation policy.
function dispatchPeers(body, active) {
  assert.equal(body.parallel_tool_calls, true)
  assert.equal(active.mode, 'assignment')
  assert.ok(active.lead && active.delegate)
  assert.equal(active.delegation, undefined)
  const group = active.groups.relayBody
  const current = parts(body.input, 'developer').filter((s) => s.startsWith('<' + group.id + 'p'))
  const text = providerGroup(current, 'relayBody', group)
  assert.match(text, /group independent relay_delegate calls to distinct existing peers/)
  assert.doesNotMatch(text, /Check relay_team before delegating/)
  assert.doesNotMatch(
    body.tools.find((x) => x.name === 'relay_delegate').description,
    /Check relay_team first/,
  )
  const roster = JSON.parse(text.match(/^Team and file ownership: (.+)$/m)[1])
  assert.ok(
    roster.some((w) => w.lead && w.assignments.some((a) => a.id === active.task && a.status === 'working')),
  )
  assert.equal(new Set(roster.map((w) => w.name.toLowerCase())).size, roster.length)
  const peers = roster
    .filter(
      (w) =>
        !w.lead &&
        w.receiveDelegation === true &&
        !w.queuePaused &&
        w.canDelegateTo !== false &&
        w.assignments.length === 0,
    )
    .map((w) => w.name)
    .sort()
  assert.deepEqual(peers, regions)
  return peers
}

// No expected answers or coordinator state enter the script. The captain
// combines the two actual, current reports, not operands from an earlier turn.
function respond(path, body) {
  const text = parts(body.input, 'user').at(-1)
  const data = JSON.parse(text.split(' · ').at(-1))
  if (path === 'solo' || path === 'relaySolo') return answer(sum(data.East), sum(data.West))
  if (text.startsWith('Subtotal ')) return JSON.stringify({ region: data.region, cents: sum(data.values) })
  const active = activeMarker(body.input)
  if (active.mode === 'continuation') {
    const group = active.groups.relayResults
    const current = parts(body.input, 'user').filter((s) => s.startsWith('<external_' + group.id + 'p'))
    // Later batches can select an identical earlier report pair. Validate
    // the last complete copy against the active digest and part numbers.
    assert.equal(current.length % group.parts, 0)
    const reports = JSON.parse(providerGroup(current.slice(-group.parts), 'relayResults', group))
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
  const delegate = (region) =>
    tool('relay_delegate', {
      to: region,
      goal: 'Subtotal signed cents · ' + JSON.stringify({ region, values: data[region] }),
      context: 'Use only these amounts.',
      expected: 'JSON with region and cents.',
    })
  if (!followUp(body)) {
    if (path === 'parallel') return dispatchPeers(body, active).map(delegate)
    return tool('relay_team', {})
  }
  const result = JSON.parse(body.input.at(-1).output)
  if (result.team) {
    for (const name of regions) assert.ok(result.team.some((w) => w.name === name && w.receiveDelegation))
    return delegate('East')
  }
  assert.ok(result.task && regions.includes(result.worker))
  if (path === 'delegated' && result.worker === 'East') return delegate('West')
  return 'Waiting for both subtotals.'
}

// Inspect actual tool outputs and the confirmed review receipt. A correct
// combined answer cannot excuse losing a child, a charge or a model query.
function verifyDelegation(path, p, task, children, rows, expected) {
  const batch = path === 'parallel'
  const initial = rows.filter((r) => !followUp(r)).map((r) => activeMarker(r.input).attempt)
  const attempts = [task, ...children].flatMap((t) => t.attempts.map((a) => a.id))
  assert.equal(attempts.length, 4)
  assert.equal(new Set(attempts).size, 4)
  assert.deepEqual(initial.sort(), attempts.sort())
  assert.equal(task.attempts.length, 2)
  assert.equal(new Set([task.id, ...children.map((x) => x.id)]).size, 3)
  assert.deepEqual(p.usage.roots['task:' + task.id], { turns: 4, total: 4, peer: 0 })
  const follow = rows.filter(followUp)
  assert.equal(follow.length, batch ? 1 : 3)
  for (const r of follow) assert.equal(activeMarker(r.input).attempt, task.attempts[0].id)
  const input = follow.at(-1).input
  const exchange = input.slice(input.findLastIndex((x) => x.role === 'user') + 1)
  const calls = exchange.filter((x) => x.type === 'function_call' && x.name === 'relay_delegate')
  assert.equal(calls.length, 2)
  assert.equal(new Set(calls.map((x) => x.call_id)).size, 2)
  const reports = task.attempts[1].delegatedReports
  assert.equal(reports.length, 2)
  for (const [i, name] of regions.entries()) {
    const call = calls.find((x) => JSON.parse(x.arguments).to === name)
    assert.ok(call?.call_id, 'Missing delegation to ' + name)
    const output = exchange.filter((x) => x.type === 'function_call_output' && x.call_id === call.call_id)
    assert.equal(output.length, 1)
    const receipt = JSON.parse(output[0].output)
    assert.equal(receipt.worker, name)
    const child = children.find((x) => x.id === receipt.task)
    assert.ok(child, 'Unknown child ID for ' + name)
    assert.equal(p.workers.find((w) => w.id === child.worker).name, name)
    assert.deepEqual(JSON.parse(child.result), { region: name, cents: expected[i] })
    assert.deepEqual(
      reports.find((x) => x.task === child.id),
      { task: child.id, worker: child.worker, attempt: child.attempts[0].id },
    )
  }
}

// Whole serialized items own their leading comma. Count the two array
// brackets as fresh overhead on each request. Schemas never enter this sum.
function inputKind(item) {
  if (['function_call', 'function_call_output'].includes(item.type)) return 'exchanges'
  const text = item.content?.[0]?.text ?? ''
  if (item.role === 'developer' && text.startsWith('<relayActive>')) return 'markers'
  if (item.role === 'developer' && text.startsWith('<relayBody')) return 'bodies'
  if (item.role === 'user' && text.startsWith('<external_relayResults')) return 'results'
  return 'other'
}

// Verify the prior request is an exact prefix on each uncompacted thread.
// A follow-up replays the same captain's input, never a helper's request.
function groupedInput({ project, runs }) {
  const history = new Map()
  const byPhase = {}
  const byWorker = {}
  const empty = () => ({ markers: 0, bodies: 0, results: 0, exchanges: 0, other: 0 })
  const total = (row) => sum(Object.values(row))
  const perGoal = runs.map((rows) => {
    let newBytes = 0
    let replayBytes = 0
    const repeatedBodyLineBytes = { fresh: 0, replay: 0 }
    for (const row of rows) {
      const { input } = row
      const active = activeMarker(input)
      const task = project.tasks.find((t) => t.id === active.task)
      const worker = project.workers.find((w) => w.id === active.worker)
      assert.equal(task.worker, worker.id)
      assert.ok(task.attempts.some((a) => a.id === active.attempt && a.worker === worker.id))
      let phase = 'dispatch'
      if (followUp(row)) phase = 'toolFollowUp'
      else if (task.parent) phase = 'helper'
      else if (active.mode === 'continuation') phase = 'review'
      assert.equal(worker === project.workers[0], phase !== 'helper')

      const prior = history.get(worker.id) ?? { input: [], counts: empty(), lines: new Set(), repeats: 0 }
      const offset = prior.input.length
      assert.ok(
        JSON.stringify(input.slice(0, offset)) === JSON.stringify(prior.input),
        worker.name + ' input prefix changed during ' + phase,
      )
      const added = input.slice(offset)
      const fresh = empty()
      for (const [i, item] of added.entries()) fresh[inputKind(item)] += bytes(item) + Number(offset + i > 0)
      assert.equal(fresh.markers > 0, !followUp(row))
      const appended = total(fresh) + 2
      const replayed = total(prior.counts)
      assert.equal(replayed + appended, bytes(input))

      // A subset of bodies, never added to input totals. Compare complete
      // lines in the same thread, excluding wrappers, separators and quotes.
      repeatedBodyLineBytes.replay += prior.repeats
      if (fresh.bodies) {
        const body = providerGroup(parts(added, 'developer'), 'relayBody', active.groups.relayBody)
        for (const line of body.split('\n')) {
          if (prior.lines.has(line)) {
            const size = bytes(line) - 2
            repeatedBodyLineBytes.fresh += size
            prior.repeats += size
          }
          prior.lines.add(line)
        }
      }

      const agent = (byWorker[worker.name] ??= { requests: 0, newBytes: 0, replayBytes: 0 })
      agent.requests++
      agent.newBytes += appended
      agent.replayBytes += replayed
      newBytes += appended
      replayBytes += replayed
      const stats = (byPhase[phase] ??= { requests: 0, fresh: empty(), replay: empty() })
      stats.requests++
      stats.fresh.other += 2 // Array brackets never enter the reusable prefix.
      for (const key of Object.keys(fresh)) {
        stats.fresh[key] += fresh[key]
        stats.replay[key] += prior.counts[key]
        prior.counts[key] += fresh[key]
      }
      history.set(worker.id, { ...prior, input })
    }
    assert.equal(newBytes + replayBytes, measure(rows).inputBytes)
    return { newBytes, replayBytes, repeatedBodyLineBytes }
  })
  const n = runs.length
  assert.equal(byWorker.Captain.requests, 3 * n)
  for (const name of regions) assert.equal(byWorker[name].requests, n)
  assert.equal(byPhase.dispatch.requests, n)
  assert.equal(byPhase.toolFollowUp.requests, n)
  assert.equal(byPhase.helper.requests, 2 * n)
  assert.equal(byPhase.review.requests, n)
  assert.ok(byPhase.toolFollowUp.fresh.exchanges && byPhase.review.fresh.results)
  const inputBytes = measure(runs.flat()).inputBytes
  assert.equal(sum(Object.values(byPhase).map((r) => total(r.fresh) + total(r.replay))), inputBytes)
  assert.equal(sum(Object.values(byWorker).map((r) => r.newBytes + r.replayBytes)), inputBytes)
  return { byPhase, byWorker, perGoal }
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
  goals + ' matched goals on direct Codex, solo Relay, separate and batched delegation',
  { timeout: 45000 },
  async (t) => {
    // All Relay scenarios expose identical tools. Only the active trial chooses the script.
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
    const parallel = project(3)
    coordinator.projects.push(relaySolo, delegated, parallel)
    const act = (p, type, fields) => coordinator.action({ type, project: p.id, key: id(), ...fields })
    await act(relaySolo, 'worker', { name: 'Analyst', role: 'Reconcile' })
    for (const p of [delegated, parallel]) {
      await act(p, 'worker', { name: 'Captain', role: 'Reconcile', lead: true })
      for (const name of regions) await act(p, 'worker', { name, role: 'Subtotal' })
    }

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
      parallel: { project: parallel, runs: [] },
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
          if (helpers.length) verifyDelegation(path, p, task, children, requests.slice(from), expected)
          else assert.equal(p.usage.roots['task:' + task.id].total, 1)
          const threads = p.workers.map((w) => w.codex)
          trial.threads ??= threads
          assert.deepEqual(threads, trial.threads)
          output = task.result
        }
        scenario = undefined
        const rows = requests.slice(from)
        if (!p || p === relaySolo) assert.equal(rows.length, 1)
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
    assert.equal(new Set(threads).size, 8)
    assert.deepEqual(readdirSync(cwd), ['.git'])
    assert.deepEqual(sideEffects, [])
    for (const p of [relaySolo, delegated, parallel])
      assert.equal(p.notes.length + p.messages.length + p.issues.length, 0)
    assert.equal(requests.length, sum(Object.values(paths).map((trial) => trial.runs.flat().length)))
    for (const request of requests) {
      assert.equal(request.model, settings.model)
      assert.equal(request.reasoning.effort, settings.effort)
    }
    for (const args of sent) assert.equal(args.cwd, cwd)
    // A duplicate event on one helper cannot stand in for a missing sibling.
    const key = (thread, turn) => JSON.stringify([thread, turn])
    const expected = sent.map((x) => key(x.threadId, x.turnId)).sort()
    assert.equal(new Set(expected).size, expected.length)
    for (const method of ['turn/started', 'turn/completed']) {
      const actual = packets
        .filter((e) => e.method === method)
        .map(({ params }) => key(params.threadId, params.turn.id))
      assert.deepEqual(actual.sort(), expected)
    }
    assert.ok(finished.every((q) => q.turn.status === 'completed'))
    assert.ok(
      tools.every(
        ({ threadId, item }) =>
          [paths.delegated.threads[0], paths.parallel.threads[0]].includes(threadId) && item.success,
      ),
    )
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
      // Relay ledger turns, independent of the unknown provider token cost.
      const project = paths[path].project
      const charges = project ? sum(Object.values(project.usage.roots).map((x) => x.total)) : null
      if (project) {
        assert.equal(charges, turnStarts)
        for (const w of project.workers)
          assert.equal(project.usage.workers['worker:' + w.id].turns, count(w.codex))
      }
      const usage = coordinationUsage(events, { provenance: 'scripted' })
      assert.equal(usage.turns, turnStarts)
      assert.equal(usage.invalidEvents, 0)
      assert.equal(usage.reportedTurns, 0)
      assert.equal(usage.tokens, null)
      assert.equal(usage.complete, false)
      // Two independent calls can share one follow-up query.
      // Compare actual turn IDs too: a native wake has no matching Relay or solo RPC.
      const unsolicitedStarts = usage.byTurn.filter(
        (row) => !submitted.some((s) => s.threadId === row.threadId && s.turnId === row.turnId),
      ).length
      const extraSubmissions = submitted.length - cases.length * (threads.length > 1 ? 4 : 1)
      const extraQueries =
        totals.queries - cases.length * (path === 'parallel' ? 5 : path === 'delegated' ? 7 : 1)
      report[path] = {
        correct: runs.length,
        turnStarts,
        charges,
        helperStarts,
        unsolicitedStarts,
        extraSubmissions,
        extraQueries,
        retries: totals.queries - turnStarts - totals.toolFollowUps,
        toolCalls: tools.filter(belongs).length,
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
    report.parallel.inputBreakdown = groupedInput(paths.parallel)
    t.diagnostic('relay-efficiency-delegated ' + JSON.stringify(report))
    for (const result of Object.keys(paths).map((name) => report[name])) {
      assert.equal(result.queries, sum(result.perGoal.map((r) => r.queries)))
      assert.equal(result.unsolicitedStarts, 0)
      assert.equal(result.extraSubmissions, 0)
      assert.equal(result.extraQueries, 0)
      assert.equal(result.retries, 0)
    }
    assert.equal(sent.length, starts.length)
    // Reject any extra submissions, native wakeups or retried provider calls.
    const n = cases.length
    assert.deepEqual(threads.map(count), [n, n, 2 * n, n, n, 2 * n, n, n])
    assert.equal(starts.length, 10 * n)
    for (const path of ['delegated', 'parallel']) {
      const calls = tools.filter((x) => x.threadId === paths[path].threads[0])
      const pair = ['relay_delegate', 'relay_delegate']
      assert.deepEqual(
        calls.map((x) => x.item.tool),
        cases.flatMap(() => (path === 'parallel' ? pair : ['relay_team', ...pair])),
      )
    }
    assert.equal(report.solo.queries, n)
    assert.equal(report.relaySolo.queries, n)
    assert.equal(report.delegated.queries, 7 * n)
    assert.equal(report.delegated.toolFollowUps, 3 * n)
    assert.equal(report.parallel.queries, 5 * n)
    assert.equal(report.parallel.toolFollowUps, n)
  },
)
