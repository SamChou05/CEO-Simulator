// Installed CLI with a disposable home, SQLite file, Git repository and loopback provider.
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

const policyQuestion = 'How many records should each export page hold?'
const countQuestion = 'What is the verified record count for the nightly export?'
const finding = 'CSV header excluded from record totals · verified 🧪'
const assignA = 'Confirm the export policy and pass along the routine CSV finding.'
const assignB = 'Calculate page count and records on the final page for the nightly export.'
const parts = (input, role) =>
  input.filter((x) => x.role === role).flatMap((x) => x.content.map((p) => p.text))

function context(input) {
  // A resumed native thread may also carry an older context in its history.
  const active = activeMarker(input).groups.relayBody
  const body = parts(input, 'developer').filter((text) => text.startsWith('<' + active.id + 'p'))
  return providerGroup(body.slice(-active.parts), 'relayBody', active)
}

function pageSize(input) {
  const brief = JSON.parse(context(input).split('Shared brief: ')[1].split('\n')[0])
  const rules = brief.decisions.filter((d) => d.startsWith(policyQuestion + ' '))
  assert.equal(rules.length, 1)
  return Number(rules[0].match(/Use (\d+) records per page\./)[1])
}

// Only the provider request supplies the two operands. The barrier lets B end
// its question turn before C replies, regardless of machine speed.
function script(grouped, waitForB) {
  let writer = 0,
    builder = 0,
    auditor = 0,
    resumed = 0
  let result
  const waiting = 'Waiting for the verified record count.'
  const ask = () => tool('relay_send', { to: 'C', kind: 'question', text: countQuestion })
  return async ({ input, parallel_tool_calls }) => {
    const user = parts(input, 'user').at(-1)
    if (user === assignA) {
      switch (++writer) {
        case 1:
          return tool('relay_decide', {
            question: policyQuestion,
            reason: 'Page sizes are part of the export contract.',
            recommendation: 'Use 20.',
          })
        case 2:
          return tool('relay_send', { to: 'B', kind: 'message', text: finding, defer: true })
        case 3:
          return 'Export policy recorded.'
      }
    }
    if (user === assignB) {
      switch (++builder) {
        case 1: {
          assert.ok(pageSize(input) > 0)
          assert.doesNotMatch(JSON.stringify(input), /Verified nightly record count/)
          assert.doesNotMatch(context(input), /CSV header excluded/)
          const refs = JSON.parse(
            providerGroup(parts(input, 'user'), 'relayDeferred', activeMarker(input).groups.relayDeferred),
          )
          assert.equal(refs.length, 1)
          assert.equal(refs[0].from, 'A')
          assert.equal(refs[0].text, finding)
          const ack = tool('relay_ack', { id: refs[0].id, result: 'Count data rows only.' })
          if (!grouped) return ack
          assert.match(context(input), /group independent relay_ack and relay_send calls/)
          assert.equal(parallel_tool_calls, true)
          return [ack, ask()]
        }
        case 2:
          return grouped ? waiting : ask()
        case 3:
          if (!grouped) return waiting
      }
    }
    if (user.startsWith('Relay question from B ')) {
      switch (++auditor) {
        case 1: {
          assert.ok(user.endsWith(countQuestion))
          assert.match(context(input), /forwards your final answer directly.*approval request.*replyTo/)
          const replyTo = user.match(/\(ID ([^)]+)\)/)[1]
          const count = context(input).match(/Verified nightly record count: (\d+)/)[1]
          await waitForB()
          const text = 'Verified rows: ' + count
          return grouped ? text : tool('relay_send', { to: 'B', kind: 'message', replyTo, text })
        }
        case 2:
          return 'Count sent directly.'
      }
    }
    if (user.startsWith('Relay message from C ')) {
      switch (++resumed) {
        case 1: {
          const message = user.match(/\(ID ([^)]+)\)/)[1]
          const rows = Number(user.match(/Verified rows: (\d+)/)[1])
          const size = pageSize(input)
          const pages = Math.ceil(rows / size)
          result = JSON.stringify({ pages, lastPage: rows - (pages - 1) * size })
          return tool('relay_ack', { id: message, result: 'Calculated the export layout.' })
        }
        case 2:
          return result
      }
    }
    throw new Error('Unexpected request in scripted export trial')
  }
}

// Inspect each attempt's final provider input. Both calls in a grouped
// response must have a distinct successful result in the same follow-up.
function verifyExchange(requests, attempt, count, expected) {
  const queries = requests.filter((r) => activeMarker(r.input).attempt === attempt.id)
  assert.equal(queries.length, count)
  const { input } = queries.at(-1)
  const exchange = input.slice(input.findLastIndex((item) => item.role === 'user') + 1)
  const calls = exchange.filter((item) => item.type === 'function_call')
  const outputs = exchange.filter((item) => item.type === 'function_call_output')
  assert.equal(calls.length, Object.keys(expected).length)
  assert.equal(outputs.length, calls.length)
  assert.equal(new Set(calls.map((c) => c.call_id)).size, calls.length)
  const results = Object.fromEntries(
    calls.map((call) => {
      const result = outputs.find((item) => item.call_id === call.call_id)
      assert.ok(result, 'Missing receipt for ' + call.name)
      return [call.name, JSON.parse(result.output)]
    }),
  )
  assert.deepEqual(results, expected)
}

async function stop(client) {
  if (!client.proc) return
  const offline = once(client, 'offline')
  client.close()
  await offline
}

async function trial(t, size, rows, grouped) {
  let p
  const { root, c, requests } = await isolated(
    t,
    script(grouped, () =>
      until(() => p.tasks.find((t) => t.title === assignB)?.status === 'waiting', 'B to wait for C'),
    ),
  )
  const path = join(root, 'trial.sqlite')
  let client = c,
    db = new Store(path)
  db.save(makeProject('Export', root, 'main'))
  const starts = [],
    tools = [],
    events = [],
    threadOps = []
  const boot = () => {
    const send = client.send.bind(client)
    client.send = (packet) => {
      if (['thread/start', 'thread/fork', 'thread/resume', 'turn/steer'].includes(packet.method))
        threadOps.push(packet.method)
      if (packet.method === 'turn/start') starts.push(packet.params)
      send(packet)
    }
    client.on('event', ({ method, params }) => {
      if (method === 'turn/started' || method === 'turn/completed') events.push({ method, ...params })
    })
    client.on('request', ({ method, params }) => {
      if (method === 'item/tool/call') tools.push(params)
    })
    const coordinator = new Coordinator(db, client)
    p = coordinator.projects[0]
    return (type, data) => coordinator.action({ type, key: id(), project: p.id, ...data })
  }
  try {
    let act = boot()
    const a = await act('worker', { name: 'A', role: 'Policy owner' })
    const b = await act('worker', { name: 'B', role: 'Export builder' })
    const auditor = await act('worker', {
      name: 'C',
      role: 'Data auditor',
      instructions: 'Verified nightly record count: ' + rows,
    })
    const first = await act('task', { worker: a, title: assignA })
    await until(() => p.issues.length, 'the policy decision')
    const [issue] = p.issues
    assert.equal(issue.task, first)
    assert.equal(issue.title, policyQuestion)
    assert.equal(issue.kind, 'question')
    const answer = 'Use ' + size + ' records per page.'
    await act('resolve', { id: issue.id, answer })
    await until(() => p.tasks[0].status === 'completed', 'A to finish')
    const [note] = p.notes
    assert.equal(note.worker, a)
    assert.equal(note.decision, true)
    assert.equal(note.issue, issue.id)
    assert.equal(note.text, policyQuestion + ' ' + answer)
    const [routine] = p.messages
    assert.ok(routine.defer && routine.state === 'sent' && !routine.attempt)
    assert.equal(starts.length, 1)
    assert.deepEqual(threadOps, ['thread/start'])
    await stop(client)
    db.close()
    db = new Store(path)
    client = new Codex()
    await client.connect()
    act = boot()
    assert.deepEqual(p.notes, [note])
    assert.deepEqual(
      p.messages.map((m) => [m.id, m.state, m.defer]),
      [[routine.id, 'sent', true]],
    )
    const thread = (worker) => p.workers.find((w) => w.id === worker).codex
    assert.ok(!thread(b) && !thread(auditor))
    const second = await act('task', { worker: b, title: assignB })
    const pending = p.tasks.find((t) => t.id === second)
    await until(
      () => pending.status === 'completed' || p.issues.some((i) => !i.closed),
      'B to calculate pages',
    )
    assert.equal(pending.status, 'completed', p.issues.find((i) => !i.closed)?.title)
    await until(() => p.workers.every((w) => !w.run), 'all turns to finish')
    await stop(client)
    // Measure persisted receipts after the two real CLI processes have stopped.
    p = db.load()[0]
    assert.equal(p.tasks.length, 2)
    const policy = p.tasks.find((t) => t.id === first)
    assert.equal(policy.result, 'Export policy recorded.')
    assert.equal(policy.attempts.length, 1)
    const task = p.tasks.find((t) => t.id === second)
    assert.equal(task.status, 'completed')
    assert.equal(p.messages.length, 3)
    const [reply, question, delivery] = p.messages
    assert.deepEqual([delivery.from, delivery.to, delivery.text], [a, b, finding])
    assert.equal(reply.text, 'Verified rows: ' + rows)
    assert.equal(delivery.id, routine.id)
    assert.deepEqual(task.attempts[0].deferred, [routine.id])
    assert.equal(delivery.attempt, task.attempts[0].id)
    for (const attempt of task.attempts)
      assert.deepEqual(attempt.brief.decisions, [{ id: note.id, revision: 1 }])
    assert.deepEqual(
      [question.from, question.to, question.task, question.text],
      [b, auditor, second, countQuestion],
    )
    assert.deepEqual([reply.from, reply.to, reply.replyTo, reply.resume], [auditor, b, question.id, second])
    assert.ok(p.messages.every((m) => m.state === 'acted' && m.receivedAt && m.actedAt))
    assert.deepEqual(
      [delivery.result, question.result, reply.result],
      ['Count data rows only.', reply.text, 'Calculated the export layout.'],
    )
    assert.equal(question.senderAttempt, task.attempts[0].id)
    assert.equal(question.attempts.length, 1)
    assert.equal(question.attempt, question.attempts[0].id)
    assert.equal(task.attempts.length, 2)
    assert.equal(reply.attempt, task.attempts[1].id)
    assert.deepEqual(threadOps, ['thread/start', 'thread/start', 'thread/start'])
    assert.equal(new Set(p.workers.map((w) => w.codex)).size, 3)
    assert.deepEqual(
      starts.map((s) => s.threadId),
      [a, b, auditor, b].map(thread),
    )
    const attempts = [policy.attempts[0], task.attempts[0], question.attempts[0], task.attempts[1]]
    assert.equal(new Set(attempts.map((a) => a.id)).size, 4)
    assert.deepEqual(
      starts.map((s) => s.clientUserMessageId),
      attempts.map((a) => a.id),
    )
    assert.deepEqual(
      attempts.map((a) => a.worker),
      [a, b, auditor, b],
    )
    assert.ok(attempts.every((a) => a.status === 'completed' && a.turn))
    for (const method of ['turn/started', 'turn/completed']) {
      const actual = events.filter((e) => e.method === method).map((e) => [e.threadId, e.turn.id])
      assert.deepEqual(actual.sort(), attempts.map((a) => [thread(a.worker), a.turn]).sort())
    }
    assert.deepEqual(
      requests
        .filter((r) => r.input.at(-1).type !== 'function_call_output')
        .map((r) => activeMarker(r.input).attempt),
      attempts.map((a) => a.id),
    )
    assert.deepEqual(
      [a, b, auditor].map((w) => p.usage.workers['worker:' + w].turns),
      [1, 2, 1],
    )
    // Verify the answer by partitioning individual records into pages.
    const pages = []
    for (let row = 0; row < rows; row++) {
      if (row % size === 0) pages.push(0)
      pages[pages.length - 1]++
    }
    assert.deepEqual(JSON.parse(task.result), { pages: pages.length, lastPage: pages.at(-1) })
    const acked = tools.filter((q) => q.tool === 'relay_ack')
    assert.deepEqual(
      acked.map((q) => [q.turnId, q.arguments.id]),
      [
        [task.attempts[0].turn, routine.id],
        [task.attempts[1].turn, reply.id],
      ],
    )
    const explicit = tools.filter((q) => q.threadId === thread(auditor))
    assert.deepEqual(
      explicit.map((q) => [q.tool, q.arguments.replyTo]),
      grouped ? [] : [['relay_send', question.id]],
    )
    verifyExchange(requests, attempts[0], 3, { relay_decide: answer, relay_send: { message: delivery.id } })
    verifyExchange(requests, attempts[1], grouped ? 2 : 3, {
      relay_ack: { acted: true },
      relay_send: { message: question.id },
    })
    verifyExchange(
      requests,
      attempts[2],
      grouped ? 1 : 2,
      grouped ? {} : { relay_send: { message: reply.id } },
    )
    verifyExchange(requests, attempts[3], 2, { relay_ack: { acted: true } })
    const questions = tools
      .filter(
        (q) => q.tool === 'relay_decide' || (q.tool === 'relay_send' && q.arguments.kind === 'question'),
      )
      .map((q) => q.arguments.question ?? q.arguments.text)
    assert.deepEqual(questions, [policyQuestion, countQuestion])
    assert.deepEqual(
      p.issues.map((i) => i.closed),
      [answer],
    )
    // JSON byte totals for the RPC and provider boundaries are separate.
    // Provider input includes repeated history on every model request.
    const bytes = (value) => Buffer.byteLength(JSON.stringify(value))
    const total = (items, key) => items.reduce((sum, item) => sum + bytes(item[key]), 0)
    const {
      model,
      reasoning: { effort },
      tools: schemas,
    } = requests[0]
    assert.ok(model && effort)
    for (const req of requests) {
      assert.equal(req.model, model)
      assert.equal(req.reasoning.effort, effort)
      assert.deepEqual(req.tools, schemas)
    }
    const toolFollowUps = requests.filter((req) => req.input.at(-1).type === 'function_call_output').length
    const metrics = {
      model,
      effort,
      toolCalls: tools.length,
      relayToolCallUtf8Bytes: tools.reduce((sum, q) => sum + bytes(q), 0),
      toolFollowUps,
      retries: requests.length - starts.length - toolFollowUps,
      providerToolSchemaUtf8Bytes: total(requests, 'tools'),
      providerRequestUtf8Bytes: requests.reduce((sum, req) => sum + bytes(req), 0),
      repeatedQuestions: questions.length - new Set(questions).size,
      humanForwards: p.messages.filter((m) => m.createdByUser || m.actedByUser || !m.from).length,
      developerDecisions: p.notes.filter((n) => n.decision).length,
      peerQuestions: p.messages.filter((m) => m.kind === 'question').length,
      deferredFindings: p.messages.filter((m) => m.defer).length,
      redundantStarts: starts.length - 4,
      turnStarts: starts.length,
      providerRequests: requests.length,
      relayContextUtf8Bytes: total(starts, 'additionalContext'),
      relayInputUtf8Bytes: total(starts, 'input'),
      providerInputUtf8Bytes: total(requests, 'input'),
      providerRelayTextUtf8Bytes: requests
        .flatMap(({ input }) => [...parts(input, 'developer'), ...parts(input, 'user')])
        .filter((text) => /^<(relayActive>|relayBody|external_relayDeferred)/.test(text))
        .reduce((sum, text) => sum + Buffer.byteLength(text), 0),
      tokenCost: null,
      inference: 'scripted loopback, real token cost unavailable',
    }
    assert.equal(metrics.repeatedQuestions, 0)
    assert.equal(metrics.humanForwards, 0)
    assert.equal(metrics.developerDecisions, 1)
    assert.equal(metrics.peerQuestions, 1)
    assert.equal(metrics.deferredFindings, 1)
    assert.equal(metrics.redundantStarts, 0)
    assert.equal(metrics.providerRequests, grouped ? 8 : 10)
    assert.equal(metrics.toolCalls, grouped ? 5 : 6)
    assert.equal(metrics.toolFollowUps, grouped ? 4 : 6)
    assert.equal(metrics.retries, 0)
    assert.ok(metrics.relayContextUtf8Bytes > 0 && metrics.relayInputUtf8Bytes > 0)
    assert.ok(metrics.providerRelayTextUtf8Bytes > 0)
    assert.ok(metrics.providerInputUtf8Bytes > metrics.providerRelayTextUtf8Bytes)
    return metrics
  } finally {
    await stop(client)
    db.close()
  }
}

test(
  'a fresh worker reuses a decision after restart and asks only the missing question',
  { timeout: 45000 },
  async (t) => {
    const size = randomInt(21, 40)
    const rows = randomInt(800, 1200)
    const pair = {}
    for (const mode of ['explicit', 'grouped']) {
      await t.test(mode, async (t) => {
        pair[mode] = await trial(t, size, rows, mode === 'grouped')
        t.diagnostic(
          (mode === 'explicit' ? 'relay-context ' : 'relay-context-grouped ') + JSON.stringify(pair[mode]),
        )
      })
    }
    if (pair.explicit && pair.grouped) {
      assert.equal(pair.grouped.model, pair.explicit.model)
      assert.equal(pair.grouped.effort, pair.explicit.effort)
      assert.ok(pair.grouped.providerRequestUtf8Bytes < pair.explicit.providerRequestUtf8Bytes)
      assert.equal(
        pair.grouped.providerToolSchemaUtf8Bytes / pair.grouped.providerRequests,
        pair.explicit.providerToolSchemaUtf8Bytes / pair.explicit.providerRequests,
      )
    }
  },
)
