// Installed CLI on loopback. Size the decoded JSON requests, including repeated
// history on every call. Scripted responses do not measure tokens or cost.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'

const bytes = (value) => Buffer.byteLength(JSON.stringify(value))
const parts = (input, role) =>
  input.filter((x) => x.role === role).flatMap((x) => x.content.map((p) => p.text))
const teamLine = /^Team and file ownership: (.+)$/m
const references = [
  'Context: use the current relayAssignment.context',
  'File scope: use the current relayAssignment.assignment.files',
  'Expected result: use the current relayAssignment.expected',
].join('\n')

// Resolve only digest-matching developer blocks available in this request.
// Only the goal is user text. Scope, refunds and batch IDs must come from the current snapshot.
function read(input) {
  const marker = activeMarker(input)
  const history = parts(input, 'developer')
  const current = input.slice(input.findLastIndex((x) => x.role === 'assistant') + 1)
  function resolve(name) {
    const ref = marker.groups[name]
    const matches = (text) => text.startsWith('<' + ref.id + 'p')
    const chunks = history.filter(matches).slice(-ref.parts)
    const fresh = parts(current, 'developer').filter(matches).length
    assert.ok(!fresh || fresh === ref.parts)
    return { text: providerGroup(chunks, name, ref), fresh }
  }
  const body = resolve('relayBody')
  const roster = JSON.parse(body.text.match(teamLine)[1])
  const self = roster.find((w) => w.name === 'Analyst')
  assert.equal(roster.flatMap((w) => w.assignments).length, 1)
  const [row] = self.assignments
  let data
  let inline = body.text
  if (marker.groups.relayAssignment) {
    const group = resolve('relayAssignment')
    assert.ok(group.fresh)
    data = JSON.parse(group.text)
    assert.deepEqual(row, { status: 'working', assignmentRef: 'relayAssignment.assignment' })
    assert.ok(body.text.endsWith(references))
    // Expand only these fixture references. Compare every other byte of the
    // received instructions (including idle peers and policy) to the control.
    self.assignments = [data.assignment]
    inline =
      body.text
        .slice(0, -references.length)
        .replace(teamLine, () => 'Team and file ownership: ' + JSON.stringify(roster)) +
      (data.context ? 'Context: ' + data.context + '\n' : '') +
      'File scope: ' +
      data.assignment.files +
      '\nExpected result: ' +
      data.expected
  } else {
    // The simple fixture ends with exactly these fields, with no evidence
    // or dependencies. Empty context omits the entire line in this layout.
    const [, context = '', files, expected] = body.text.match(
      /^(?:Context: ([\s\S]*?)\n)?File scope: ([\s\S]*?)\nExpected result: ([\s\S]*)$/m,
    )
    assert.equal(row.files, files)
    data = { assignment: row, context, expected }
  }
  const { goal, files, id } = data.assignment
  assert.equal(id, marker.task)
  assert.equal(goal, parts(current, 'user').at(-1))
  // Script a deterministic check from the delivered job alone.
  const [, units, price] = goal.match(/^Calculate (\d+) sales at (\d+) cents each\.$/)
  const refund = data.context ? Number(data.context.match(/^Refund (\d+) cents\./)[1]) : 0
  const batch = data.expected.match(/batch (\d+)/)[1]
  const answer = 'Batch ' + batch + ': ' + (units * price - refund) + ' cents — ' + files
  return { marker, inline, fresh: body.fresh, roster, data, answer }
}

function measure(rows) {
  const sum = (select) => rows.reduce((n, r) => n + bytes(select(r)), 0)
  return {
    requests: rows.length,
    firstRequestBytes: bytes(rows[0]),
    inputBytes: sum((r) => r.input),
    schemaBytes: sum((r) => r.tools),
    requestBytes: sum((r) => r),
    perCallBytes: rows.map(bytes),
    perCallInputBytes: rows.map((r) => bytes(r.input)),
  }
}

// Use a new CLI and scripted server for each arm. That resets native response
// numbering too, so history doesn't grow from msg_9 to msg_10 in just one arm.
async function run(t, owners, goals, candidate, changing, guidance) {
  const workers = owners.length
  const split = candidate && !changing
  const delivered = []
  const { root, c, requests } = await isolated(t, ({ input }) => {
    const turn = read(input)
    delivered.push(turn)
    return turn.answer
  })
  const db = new Store(':memory:')
  t.after(() => db.close())
  const relay = new Coordinator(db, c)

  const p = Object.assign(makeProject('Exports', root, 'main'), {
    workerLimit: workers,
    model: 'gpt-5.2',
    effort: 'medium',
  })
  relay.projects.push(p)
  if (!candidate) {
    // Ordinary four-argument preview retains the inline scope and roster.
    const context = relay.context.bind(relay)
    relay.context = (...args) => context(...args.slice(0, 4))
  }
  const turns = []
  c.on('event', ({ method, params }) => {
    if (method === 'turn/started') turns.push([params.threadId, params.turn.id])
  })
  const controls = []
  const expected = []
  const names = owners.map((_, i) => (i ? 'Peer ' + i : 'Analyst'))
  const act = (type, fields) => relay.action({ type, project: p.id, ...fields })
  for (const [i, key] of owners.entries()) await act('worker', { key, name: names[i], role: 'Reviewer' })
  if (guidance) {
    await act('brief', {
      key: id(),
      goals: 'Reconcile each batch independently.',
      constraints: Array.from(
        { length: 40 },
        (_, i) => 'Ledger ' + (i + 1) + ' accepts positive sales and negative adjustments.',
      ).join('\n'),
      conventions: 'Report refunds with the matching batch.',
      expectedRevision: 1,
    })
    await act('note', { key: id(), decision: true, text: 'Subtract refunds in cents.' })
  }
  const owner = p.workers.find((w) => w.id === owners[0])
  for (const [i, job] of goals.entries()) {
    // Alternate the source of drift. Neither a new team member name nor
    // edited guidance should trigger an extra group on that assignment.
    if (changing) {
      if (workers === 1 || i % 2 === 0) {
        await act('brief', {
          key: id(),
          goals: 'Report for week ' + i,
          constraints: p.brief.constraints || '',
          conventions: '',
          expectedRevision: p.briefRevision ?? 1,
        })
      } else {
        names[1] = 'Reviewer ' + i
        await act('editWorker', { key: id(), id: owners[1], name: names[1], role: 'Reviewer' })
      }
    }
    await act('task', job)
    const task = p.tasks.find((t) => t.id === job.key)
    await until(() => task.status === 'completed' || p.issues.length, job.title)
    assert.equal(task.status, 'completed', p.issues[0]?.reason)
    const net = (i + 2) * (150 + i) - (job.context ? (i + 1) * 5 : 0)
    assert.equal(task.result, `Batch ${i + 1}: ${net} cents — ${job.files}`)
    assert.equal(task.attempts.length, 1)
    const [attempt] = task.attempts
    expected.push([owner.codex, attempt.turn])
    assert.equal(requests.length, expected.length)
    const request = requests.at(-1)
    const { marker, inline, fresh, roster, data } = delivered.at(-1)
    assert.deepEqual(data, {
      assignment: { id: job.key, goal: job.title, status: 'working', files: job.files },
      context: job.context,
      expected: job.expected,
    })
    const { attempt: runId, groups, ...authority } = marker
    assert.deepEqual([marker.mode, marker.lead, marker.delegate], ['assignment', false, false])
    assert.deepEqual([runId, marker.worker, marker.task], [attempt.id, job.worker, job.key])
    assert.equal(!!groups.relayAssignment, split && i > 0)
    assert.equal(groups.relayBrief, undefined)
    assert.equal(groups.relayInstructions, undefined)
    assert.deepEqual([groups.relayResults, groups.relayDeferred, groups.relayEvidence], [null, null, null])
    assert.equal(!!fresh, !split || i <= 1)
    assert.deepEqual(
      roster.map((w) => w.name),
      names,
    )
    if (changing) assert.ok(inline.includes(p.brief.goals))
    if (guidance) {
      const brief = JSON.parse(inline.match(/^Shared brief: (.+)$/m)[1])
      assert.deepEqual(brief, { ...p.brief, decisions: ['Subtract refunds in cents.'] })
    }
    assert.equal(request.model, 'gpt-5.2')
    assert.equal(request.reasoning.effort, 'medium')
    assert.deepEqual(request.tools, requests[0].tools)
    controls.push({ authority, inline, instructions: request.instructions })
  }
  assert.deepEqual(p.issues, [])
  assert.deepEqual(p.messages, [])
  const stopped = once(c, 'offline')
  c.close()
  await stopped
  assert.deepEqual(turns, expected)
  assert.equal(new Set(turns.map(([thread]) => thread)).size, 1)
  assert.equal(new Set(turns.map(([, turn]) => turn)).size, goals.length)
  assert.equal(requests.length, goals.length)

  return { metrics: measure(requests), controls, tools: requests[0].tools }
}

for (const [label, workers, changing, guidance = false] of [
  ['no peers or guidance', 1, false],
  ['stable solo guidance', 1, false, true],
  ['changing solo guidance', 1, true, true],
  ['9 idle peers', 10, false],
  ['changing guidance and roster', 10, true],
]) {
  test('eight changing file scopes with ' + label, { timeout: 30000 }, async (t) => {
    const owners = Array.from({ length: workers }, () => id())
    const goals = Array.from({ length: 8 }, (_, i) => ({
      key: id(),
      worker: owners[0],
      title: 'Calculate ' + (i + 2) + ' sales at ' + (150 + i) + ' cents each.',
      // A cleared field must not inherit the previous refund from history.
      context: i === 3 ? '' : 'Refund ' + (i + 1) * 5 + ' cents.\nPreserve café receipts.',
      expected: 'Return net cents and paths for batch ' + (i + 1) + '.',
      files: 'src/café/export-' + (i + 1) + '.ts' + (i % 2 ? '\ntest/export-' + (i + 1) + '.test.ts' : ''),
    }))

    const arms = []
    for (const candidate of [false, true]) {
      await t.test(candidate ? 'candidate' : 'inline', async (sub) => {
        arms.push(await run(sub, owners, goals, candidate, changing, guidance))
      })
    }
    if (arms.length !== 2) return // The failing subtest reports its own assertion.
    const [base, trial] = arms
    assert.deepEqual(trial.controls, base.controls)
    assert.deepEqual(trial.tools, base.tools)
    const inline = base.metrics
    const candidate = trial.metrics
    // Full requests include CLI metadata that can vary even with identical input.
    let saved = 0
    const cumulativeSavedBytes = inline.perCallBytes.map((bytes, i) => {
      saved += bytes - candidate.perCallBytes[i]
      return saved
    })
    t.diagnostic(
      'scoped-assignment ' +
        JSON.stringify({
          provenance: 'scripted',
          tokens: null,
          workers,
          goals: goals.length,
          callsPerAttempt: 1,
          changing,
          guidance,
          split: !changing,
          inline,
          candidate,
          cumulativeSavedBytes,
        }),
    )
    assert.equal(candidate.schemaBytes, inline.schemaBytes)
    if (changing) assert.deepEqual(candidate.perCallInputBytes, inline.perCallInputBytes)
    else {
      assert.equal(candidate.perCallInputBytes[0], inline.perCallInputBytes[0])
      assert.ok(candidate.inputBytes < inline.inputBytes)
      assert.ok(candidate.requestBytes < inline.requestBytes)
    }
  })
}
