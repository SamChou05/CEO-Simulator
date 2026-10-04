// Installed CLI with a scripted loopback. RELAY_TRIAL_GOALS=12 extends the same histories.
// Count reserialized request bytes including history. The loopback's token fields are synthetic.
import assert from 'node:assert/strict'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'

const goals = Number(process.env.RELAY_TRIAL_GOALS ?? 4)
assert.ok([4, 12].includes(goals))
const bytes = (value) => Buffer.byteLength(JSON.stringify(value))
const briefLine = (brief) => 'Shared brief: ' + JSON.stringify({ ...brief, decisions: [] })
function guidance(fee) {
  const brief = {
    goals: 'Reconcile café sales in cents.',
    constraints: 'Subtract the fee once, then add the approved adjustment.',
    conventions: 'Fee ' + fee,
  }
  const padding = 2048 - Buffer.byteLength(briefLine(brief))
  const example = ' Preserve signed refunds.'
  brief.goals += example.repeat(Math.ceil(padding / example.length)).slice(0, padding)
  assert.equal(Buffer.byteLength(briefLine(brief)), 2048)
  return brief
}

// Read only the active digest, including when the CLI retained a previous intact copy.
function decode(input) {
  const active = activeMarker(input)
  function group(name) {
    const ref = active.groups[name]
    const external = name === 'relayResults'
    const prefix = (external ? '<external_' : '<') + ref.id + 'p'
    const parts = input
      .filter((x) => x.role === (external ? 'user' : 'developer'))
      .flatMap((x) => x.content.map((p) => p.text))
      .filter((x) => x.startsWith(prefix))
    assert.equal(parts.length % ref.parts, 0)
    return providerGroup(parts.slice(-ref.parts), name, ref)
  }
  const body = group('relayBody')
  const shared = active.groups.relayBrief && group('relayBrief')
  const text = shared ? body.replace('Shared brief: use the current relayBrief group.', () => shared) : body
  const pins = JSON.parse(text.match(/^Required project decisions for this assignment: (.+)$/m)[1])
  return { active, group, shared, text, pins }
}

// Derive the final result from both delegated reports and this turn's actual guidance.
function respond({ input, parallel_tool_calls }) {
  const { active, group, text, pins } = decode(input)
  if (active.mode === 'continuation') {
    const reports = JSON.parse(group('relayResults'))
    assert.equal(reports.length, 2)
    const { conventions } = JSON.parse(text.match(/^Shared brief: (.+)$/m)[1])
    const fee = Number(conventions.slice('Fee '.length))
    const adjustment = Number(pins[0].text.slice('Add '.length))
    return String(Number(reports[0].text) + Number(reports[1].text) - fee + adjustment)
  }
  if (input.at(-1).type === 'function_call_output') return 'Waiting for the subtotals.'
  const data = JSON.parse(
    input
      .findLast((x) => x.role === 'user')
      .content.at(-1)
      .text.split(' · ')
      .at(-1),
  )
  if (!active.lead) return String(data[0] + data[1])
  assert.ok(active.delegate && parallel_tool_calls)
  return Object.entries(data).map(([to, values]) =>
    tool('relay_delegate', { to, goal: 'Subtotal · ' + JSON.stringify(values), expected: 'Signed cents' }),
  )
}

async function run(t, period, inline) {
  const { root, c, requests } = await isolated(t, respond, [])
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(
    Object.assign(makeProject('Ledger', root, 'main'), {
      model: 'gpt-5.2',
      effort: 'medium',
      workerLimit: 3,
    }),
  )
  const relay = new Coordinator(db, c)
  const [p] = relay.projects
  const act = (type, fields) => relay.action({ type, key: id(), project: p.id, ...fields })
  const worker = await act('worker', { name: 'Captain', role: 'Reconcile', lead: true })
  for (const name of ['East', 'West']) await act('worker', { name, role: 'Subtotal' })
  const pin = await act('note', { text: 'Add 1', decision: true })
  const rpc = t.mock.method(c, 'rpc')
  const previews = new Map()
  // Both arms retain normal tool schemas and layout rules. Only the inline arm
  // disables medium proposals. Save a plain preview for each worker's own turn.
  const context = relay.context.bind(relay)
  t.mock.method(relay, 'context', (project, w, task, deferred, split) => {
    if (split) previews.set(w.run.key, context(project, w, task, deferred))
    return context(project, w, task, deferred, inline ? !!split : split)
  })
  const splitAttempts = new Set()
  for (let i = 0; i < goals; i++) {
    const edition = Math.floor(i / period)
    const brief = guidance(3 + edition)
    if (i % period === 0) await act('brief', { ...brief, expectedRevision: 1 + edition })
    const text = 'Add ' + (i + 1)
    if (i) await act('note', { id: pin, text, expectedRevision: i })
    const decisionRefs = [{ id: pin, revision: i + 1 }]
    const values = { East: [30 + i, -5], West: [20, 2 * i] }
    const title = 'Delegate both subtotals and apply current guidance · ' + JSON.stringify(values)
    const from = requests.length
    const key = await act('task', { worker, title, decisionRefs })
    const parent = p.tasks.find((x) => x.id === key)
    await until(() => parent.status === 'completed' || p.issues.length, title)
    assert.equal(parent.status, 'completed', p.issues[0]?.reason)
    assert.equal(parent.result, String(25 + i + (20 + 2 * i) - (3 + edition) + (i + 1)))
    const children = p.tasks.filter((x) => x.parent === key)
    assert.equal(children.length, 2)
    assert.equal(parent.attempts.length, 2)
    assert.equal(p.usage.roots['task:' + key].total, 4)
    const reports = parent.attempts[1].delegatedReports
    assert.equal(reports.length, 2)
    for (const child of children) {
      assert.ok(child.delegatedByLead && child.status === 'completed')
      assert.equal(child.attempts.length, 1)
      assert.deepEqual(
        reports.find((r) => r.task === child.id),
        { task: child.id, worker: child.worker, attempt: child.attempts[0].id },
      )
    }
    const attempts = new Map()
    for (const task of [parent, ...children]) {
      assert.deepEqual(task.decisionRefs, decisionRefs)
      for (const attempt of task.attempts) {
        assert.deepEqual(attempt.decisionRefs, decisionRefs)
        assert.deepEqual(attempt.brief, { revision: 2 + edition, decisions: decisionRefs })
        attempts.set(attempt.id, task)
      }
    }
    const rows = requests.slice(from)
    assert.equal(rows.length, 5)
    const seen = new Set()
    for (const row of rows) {
      const { active, shared, text: delivered, pins } = decode(row.input)
      const task = attempts.get(active.attempt)
      assert.deepEqual([active.task, active.worker], [task.id, task.worker])
      if (row.input.at(-1).type === 'function_call_output')
        assert.equal(active.attempt, parent.attempts[0].id)
      else seen.add(active.attempt)
      assert.equal(delivered, previews.get(active.attempt))
      assert.equal(delivered.match(/^Shared brief: .+$/m)[0], briefLine(brief))
      assert.deepEqual(pins, [{ ...decisionRefs[0], text }])
      if (shared) {
        assert.ok(!inline && i % period !== 0)
        assert.equal(shared, briefLine(brief))
        splitAttempts.add(active.attempt)
      }
    }
    assert.equal(seen.size, 4)
  }
  const starts = rpc.mock.calls
    .filter((r) => r.arguments[0] === 'turn/start')
    .map((r) => r.arguments[1].clientUserMessageId)
  assert.equal(starts.length, 4 * goals)
  assert.deepEqual(new Set(starts), new Set(previews.keys()))
  assert.equal(requests.length, 5 * goals)
  assert.equal(p.issues.length, 0)
  const tools = requests[0].tools
  for (const row of requests) assert.deepEqual(row.tools, tools)
  const total = (select) => requests.reduce((n, row) => n + bytes(select(row)), 0)
  return {
    tools,
    metrics: {
      starts: starts.length,
      requests: requests.length,
      splitAttempts: splitAttempts.size,
      inputBytes: total((r) => r.input),
      schemaBytes: total((r) => r.tools),
      requestBytes: total((r) => r),
    },
  }
}

for (const period of [goals, 3, 2]) {
  const scenario = period === goals ? 'stable' : 'edit every ' + period
  test('team brief, ' + scenario, { timeout: 60000 }, async (t) => {
    const runs = []
    for (const inline of [true, false])
      await t.test(inline ? 'inline' : 'candidate', async (sub) => {
        runs.push(await run(sub, period, inline))
      })
    if (runs.length !== 2) return // The failing subtest reports the cause.
    const [a, b] = runs
    assert.deepEqual(a.tools, b.tools)
    const inline = a.metrics,
      candidate = b.metrics
    t.diagnostic('team-brief ' + JSON.stringify({ goals, scenario, briefBytes: 2048, inline, candidate }))
    assert.ok(candidate.splitAttempts > 0)
    assert.equal(inline.schemaBytes, candidate.schemaBytes)
    // A second-goal review can publish the split just before an edit retires it.
    // Bound that waste even when no request can reuse the group.
    for (const field of ['inputBytes', 'requestBytes']) {
      if (period === 2) assert.ok(candidate[field] <= inline[field] * 1.005, field)
      else assert.ok(candidate[field] < inline[field], field)
    }
  })
}
