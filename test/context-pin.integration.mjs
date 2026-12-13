// Installed CLI, local scripted responses. Run with node --test test/context-pin.integration.mjs
import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import { once } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'

const policy = 'Carton capacity'
const scoped = policy + ' / North'
const askCount = 'What is the verified item count for this shipment?'
const askScope = 'Which warehouse applies to this shipment?'
const askRule = 'What is the approved replacement for the missing packing rule?'
const pinLine = 'Required project decisions for this assignment: '
const bytes = (v) => Buffer.byteLength(JSON.stringify(v))
const parts = (input, role) =>
  input.filter((x) => x.role === role).flatMap((x) => x.content.map((c) => c.text))

function body(input) {
  const ref = activeMarker(input).groups.relayBody
  const blocks = parts(input, 'developer').filter((s) => s.startsWith('<' + ref.id + 'p'))
  return providerGroup(blocks.slice(-ref.parts), 'relayBody', ref)
}

function receipts(input, name) {
  return input
    .filter((x) => x.type === 'function_call' && x.name === name)
    .map((call) => {
      const outputs = input.filter((x) => x.type === 'function_call_output' && x.call_id === call.call_id)
      assert.equal(outputs.length, 1)
      return JSON.parse(outputs[0].output)
    })
}

// Use only the active pin or delivered lookup receipts. On a peer reply the
// native thread must still contain the lookup and any scope clarification.
function respond(retry, waitForBuilder) {
  return async ({ input }) => {
    const users = parts(input, 'user')
    const last = users.at(-1)
    const current = body(input)
    if (last.startsWith('Relay question from Builder ')) {
      assert.ok(last.endsWith(askCount))
      const count = current.match(/Verified shipment count: (\d+)/)[1]
      await waitForBuilder()
      return 'Verified items: ' + count
    }
    assert.doesNotMatch(JSON.stringify(input), /Verified shipment count:/)
    const title = users.find((s) => s.startsWith('Pack shipment using '))
    const query = title.slice('Pack shipment using '.length)
    const line = current.split('\n').find((s) => s.startsWith(pinLine))
    const reads = receipts(input, 'relay_lookup')
    let rules
    if (line) {
      assert.equal(reads.length, 0)
      rules = JSON.parse(line.slice(pinLine.length))
    } else {
      if (retry && !reads.length)
        return tool('relay_lookup', { kind: 'decision', query: 'North carton capacity' })
      if (reads.length === Number(retry)) return tool('relay_lookup', { kind: 'decision', query })
      rules = reads.at(-1).matches
      assert.ok(rules.every((x) => x.kind === 'decision' && !x.truncated))
    }
    if (rules.length !== 1) {
      const answers = receipts(input, 'relay_decide')
      if (!answers.length)
        return tool('relay_decide', {
          question: rules.length ? askScope : askRule,
          reason: 'The shipment needs one applicable current rule.',
          recommendation: 'Confirm before packing.',
        })
      assert.equal(answers.length, 1)
      rules = rules.filter((x) => x.text.startsWith(query + ' / ' + answers[0] + ':'))
    }
    assert.equal(rules.length, 1)
    const { id, revision, text } = rules[0]
    assert.ok(text.startsWith(query))
    const capacity = Number(text.match(/: (\d+) items per carton/)[1])
    if (last === title) {
      assert.doesNotMatch(JSON.stringify(input), /Verified items:/)
      if (!receipts(input, 'relay_send').length)
        return tool('relay_send', { to: 'Stock', kind: 'question', text: askCount })
      return 'Waiting for the shipment count.'
    }
    assert.ok(last.startsWith('Relay message from Stock '))
    const count = Number(last.match(/Verified items: (\d+)/)[1])
    if (!receipts(input, 'relay_ack').length)
      return tool('relay_ack', { id: last.match(/\(ID ([^)]+)\)/)[1], result: 'Count applied.' })
    assert.deepEqual(receipts(input, 'relay_ack'), [{ acted: true }])
    return JSON.stringify({ id, revision, cartons: Math.ceil(count / capacity) })
  }
}

async function stop(client) {
  if (!client.proc) return
  const offline = once(client, 'offline')
  client.close()
  await offline
}

async function trial(t, scenario, pinned, workload) {
  const { capacity, count } = workload
  const withdrawn = scenario === 'withdrawn'
  const retry = scenario === 'retry'
  const query = scenario === 'ambiguous' ? policy : scoped
  const clarify = !pinned && (withdrawn || query === policy)
  let task
  const { root, c, requests } = await isolated(
    t,
    respond(retry, () => until(() => task.status === 'waiting', 'builder to wait')),
  )
  const path = join(root, 'pin.sqlite')
  let client = c,
    db = new Store(path)
  const starts = [],
    tools = []
  function boot() {
    const send = client.send.bind(client)
    client.send = (packet) => {
      if (packet.method === 'turn/start') starts.push(packet.params)
      send(packet)
    }
    client.on('request', ({ method, params }) => {
      if (method === 'item/tool/call') tools.push(params)
    })
    const relay = new Coordinator(db, client)
    const [p] = relay.projects
    const act = (type, data) => relay.action({ type, project: p.id, key: id(), ...data })
    return { p, act, relay }
  }
  try {
    db.save(makeProject('Packing', root, 'main'))
    const before = boot()
    const builder = await before.act('worker', { name: 'Builder', role: 'Packing' })
    const auditor = await before.act('worker', {
      name: 'Stock',
      role: 'Inventory',
      instructions: 'Verified shipment count: ' + count,
    })
    await before.act('worker', { name: 'Planner', role: 'Operations', instructions: 'PRIVATE_PLANNER' })
    const decision = (text) => before.act('note', { decision: true, text })
    const source = await decision(scoped + ': 12 items per carton. RETIRED_RULE')
    const current = scoped + ': ' + capacity + ' items per carton.'
    await before.act('note', { id: source, expectedRevision: 1, text: current })
    // Put the competing scope first in unqualified results. Neither rule
    // fits in the ten-decision window that goes to every worker.
    const south = await decision(policy + ' / South: 56 items per carton.')
    await before.act('note', { text: scoped + ': PRIVATE_FINDING' })
    for (let i = 0; i < 10; i++) await decision('Use UTC for manifest ' + i + '.')
    await stop(client)
    db.close()
    db = new Store(path)
    client = new Codex()
    await client.connect()
    const { p, act, relay } = boot()
    assert.ok(p.workers.every((w) => !w.codex))
    assert.equal(requests.length, 0)
    const note = p.notes.find((n) => n.id === source)
    assert.equal(note.revision, 2)
    assert.equal(note.text, current)
    assert.match(note.history[0].text, /RETIRED_RULE/)
    const ref = { id: note.id, revision: note.revision }
    const assignment = {
      worker: builder,
      title: 'Pack shipment using ' + query,
      ...(pinned && { decisionRefs: [ref] }),
    }
    if (withdrawn) await act('pause', { paused: true })
    const key = await act('task', assignment)
    task = p.tasks.find((x) => x.id === key)
    if (withdrawn) {
      await act('deleteNote', { id: source, expectedRevision: 2 })
      await act('pause', { paused: false })
    }
    if (clarify) {
      await until(() => p.issues.length, 'one developer clarification')
      const [issue] = p.issues
      assert.equal(issue.kind, 'question')
      assert.equal(issue.task, key)
      assert.equal(issue.title, withdrawn ? askRule : askScope)
      assert.equal(p.messages.length, 0)
      if (!withdrawn) await act('resolve', { id: issue.id, answer: 'North' })
    }
    if (withdrawn) {
      // Compare at the review boundary. Neither path has a replacement.
      const open = relay.snapshot().projects[0].issues.filter((x) => !x.closed)
      assert.equal(open.length, 1)
      assert.equal(open[0].task, key)
      assert.equal(open[0].kind, pinned ? 'decision change' : 'question')
      if (pinned) assert.match(open[0].reason, /withdrawn/)
      assert.ok(!task.result)
      assert.equal(p.messages.length, 0)
    } else {
      await until(() => task.status === 'completed' && p.workers.every((w) => !w.run), 'packing result')
      assert.deepEqual(JSON.parse(task.result), { ...ref, cartons: Math.floor((count - 1) / capacity) + 1 })
      assert.equal(p.messages.length, 2)
      const question = p.messages.find((m) => m.kind === 'question')
      const reply = p.messages.find((m) => m.replyTo === question.id)
      assert.deepEqual([question.from, question.to, question.text], [builder, auditor, askCount])
      assert.equal(reply.text, 'Verified items: ' + count)
      assert.equal(question.senderAttempt, task.attempts[0].id)
      assert.deepEqual([reply.from, reply.to], [auditor, builder])
      assert.ok(p.messages.every((m) => m.state === 'acted'))
      assert.equal(task.attempts.length, 2)
      assert.equal(question.attempts.length, 1)
      assert.equal(reply.attempt, task.attempts[1].id)
      assert.ok(p.issues.every((i) => i.closed))
    }
    assert.equal(p.issues.length, Number(clarify))
    const attempts = [...(task.attempts || []), ...p.messages.flatMap((m) => m.attempts || [])]
    assert.equal(attempts.length, withdrawn ? Number(!pinned) : 3)
    assert.deepEqual(starts.map((s) => s.clientUserMessageId).sort(), attempts.map((a) => a.id).sort())
    assert.equal(new Set(attempts.map((a) => a.turn)).size, attempts.length)
    assert.ok(attempts.every((a) => a.turn && (withdrawn || a.status === 'completed')))
    for (const a of task.attempts || []) assert.deepEqual(a.decisionRefs || [], pinned ? [ref] : [])
    const queries = tools.filter((q) => q.tool === 'relay_lookup').map((q) => q.arguments)
    const expected = pinned ? [] : retry ? ['North carton capacity', query] : [query]
    assert.deepEqual(
      queries,
      expected.map((query) => ({ kind: 'decision', query })),
    )
    assert.deepEqual(
      tools.slice(queries.length).map((q) => q.tool),
      [...(clarify ? ['relay_decide'] : []), ...(!withdrawn ? ['relay_send', 'relay_ack'] : [])],
    )
    const followups = requests.filter((r) => r.input.at(-1).type === 'function_call_output')
    assert.deepEqual(
      requests
        .filter((r) => r.input.at(-1).type !== 'function_call_output')
        .map((r) => activeMarker(r.input).attempt),
      starts.map((s) => s.clientUserMessageId),
    )
    if (!pinned) {
      const reads = receipts(followups.at(queries.length - 1).input, 'relay_lookup')
      if (retry) assert.deepEqual(reads[0], { matches: [] })
      const matches = reads.at(-1).matches
      assert.deepEqual(
        matches.map((n) => n.id),
        withdrawn ? [] : query === policy ? [south, source] : [source],
      )
      if (!withdrawn)
        assert.deepEqual(matches.at(-1), {
          ...ref,
          text: current,
          at: note.at,
          kind: 'decision',
          truncated: false,
        })
    }
    for (const { input, model, reasoning, tools } of requests) {
      const settings = { model, effort: reasoning.effort, tools }
      workload.settings ??= settings
      assert.deepEqual(settings, workload.settings)
      const wire = JSON.stringify(input)
      assert.doesNotMatch(wire, /PRIVATE_|RETIRED_RULE|12 items per carton/)
      if (withdrawn) assert.ok(!wire.includes(current))
      if (query !== policy || pinned) assert.ok(!wire.includes('56 items per carton'))
      // The problem is outside the recent window. Only the builder may
      // receive it, through the chosen channel, including on its return.
      const builderTurn = task.attempts.some((a) => a.id === activeMarker(input).attempt)
      const lines = body(input)
        .split('\n')
        .filter((s) => s.startsWith(pinLine))
      assert.deepEqual(
        lines.map((s) => JSON.parse(s.slice(pinLine.length))),
        pinned && builderTurn ? [[{ ...ref, text: current }]] : [],
      )
      if (!builderTurn || (!pinned && !receipts(input, 'relay_lookup').length))
        assert.ok(!wire.includes(current))
    }
    const retries = requests.length - starts.length - followups.length
    assert.equal(retries, 0)
    assert.equal(followups.length, tools.length - Number(withdrawn && !pinned))
    const sum = (pick) => requests.reduce((n, r) => n + bytes(pick(r)), 0)
    return {
      outcome: withdrawn ? 'needs review' : 'verified',
      pinSelections: task.decisionRefs?.length ?? 0,
      openReviews: relay.snapshot().projects[0].issues.filter((i) => !i.closed).length,
      developerClarifications: p.issues.length,
      peerQuestions: p.messages.filter((m) => m.kind === 'question').length,
      lookupCalls: queries.length,
      lookupRetries: Math.max(0, queries.length - 1),
      starts: starts.length,
      requests: requests.length,
      retries,
      inputBytes: sum((r) => r.input),
      schemaBytes: sum((r) => r.tools),
      requestBytes: sum((r) => r),
      tokens: null,
    }
  } finally {
    await stop(client)
    db.close()
  }
}

test(
  'scoped lookup versus an explicit pin after restart, scripted loopback',
  { timeout: 60000 },
  async (t) => {
    const workload = { capacity: randomInt(21, 40), count: randomInt(800, 1200) }
    // One miss then a scoped retry uses the same task as the scoped pin.
    // For an ambiguous title, the pin is itself an explicit scope decision.
    for (const scenario of ['scoped', 'retry', 'ambiguous', 'withdrawn']) {
      for (const pinned of scenario === 'retry' ? [false] : [false, true]) {
        const name = scenario + '-' + (pinned ? 'pin' : 'lookup')
        await t.test(name, async (t) => {
          const metrics = await trial(t, scenario, pinned, workload)
          t.diagnostic('relay-context-pin ' + JSON.stringify({ name, ...metrics }))
        })
      }
    }
  },
)
