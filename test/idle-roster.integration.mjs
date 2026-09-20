// Installed CLI, isolated home and scripted loopback. Measure serialized UTF-8
// request bytes, including history. Synthetic usage cannot establish token cost.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { tools } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { team } from '../server/turn-context.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'
import { activeMarker, groupText, providerGroup } from './helpers/context-groups.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const settings = { model: 'gpt-5.2', effort: 'medium' }
const teamLine = /^Team and file ownership: (.+)$/m
const parts = (input, role) =>
  input.filter((x) => x.role === role).flatMap((x) => x.content.map((p) => p.text))
const goals = Array.from(
  { length: 8 },
  (_, i) => 'Return the sum in cents for café sales: ' + JSON.stringify([100 + i * 10, -7, i]),
)
function respond({ input }) {
  const amounts = JSON.parse(parts(input, 'user').at(-1).split(': ').at(-1))
  return String(amounts.reduce((a, b) => a + b, 0))
}

function measure(rows) {
  const bytes = (select) => rows.reduce((sum, r) => sum + Buffer.byteLength(JSON.stringify(select(r))), 0)
  return {
    correct: rows.length,
    requests: rows.length,
    firstInputBytes: Buffer.byteLength(JSON.stringify(rows[0].input)),
    inputBytes: bytes((r) => r.input),
    toolBytes: bytes((r) => r.tools),
    requestBytes: bytes((r) => r),
  }
}

function inspect(row, sent, task, roster, compact) {
  // Session metadata, cache keys and message IDs belong to separate native threads.
  const { input, prompt_cache_key, client_metadata, ...provider } = row
  const marker = activeMarker(input)
  const [attempt] = task.attempts
  assert.deepEqual(marker, JSON.parse(sent.additionalContext.relayActive.value))
  const {
    worker,
    task: key,
    attempt: run,
    groups: { relayBody: ref, ...groups },
    ...scope
  } = marker
  assert.deepEqual([worker, key, run], [task.worker, task.id, attempt.id])
  assert.deepEqual([scope.mode, scope.lead, scope.delegate], ['assignment', false, false])
  assert.deepEqual(groups, { relayEvidence: null, relayDeferred: null, relayResults: null })
  assert.equal(sent.clientUserMessageId, run)
  const current = input.slice(input.findLastIndex((x) => x.role === 'assistant') + 1)
  assert.equal(parts(current, 'user').at(-1), task.title)
  const chunks = (items) => parts(items, 'developer').filter((s) => s.startsWith('<' + ref.id + 'p'))
  assert.equal(chunks(current).length, compact && task.title !== goals[0] ? 0 : ref.parts)
  const body = providerGroup(chunks(input), 'relayBody', ref)
  assert.equal(body, groupText(sent.additionalContext))
  const expected = structuredClone(roster)
  const owner = expected.find((w) => w.name === 'Analyst')
  owner.assignments = compact
    ? [
        {
          status: 'working',
          taskRef: 'relayActive.task',
          goalRef: 'initial user input for relayActive.attempt',
        },
      ]
    : [{ id: key, goal: task.title, status: 'working', files: '' }]
  assert.deepEqual(JSON.parse(body.match(teamLine)[1]), expected)
  // Check the rest of the transcript too, including permissions and prior answers.
  const history = input
    .filter((x) => x.role !== 'developer' || !/^<relay(Active|Body)/.test(x.content[0].text))
    .map(({ id, ...entry }) => entry)
  return {
    scope,
    body: body.replace(teamLine, ''),
    input: sent.input,
    provider,
    history,
    roster,
  }
}

test(
  'eight non-lead assignments with three idle peers retain ownership and reuse the active body',
  { timeout: 30000 },
  async (t) => {
    const { c, requests } = await isolated(t, respond)
    const cwd = temporaryRepository(t)
    const db = new Store(':memory:')
    t.after(() => db.close())
    const relay = new Coordinator(db, c)
    const full = Object.assign(makeProject('Sales', cwd, 'main'), settings, { workerLimit: 4 })
    const compact = structuredClone({ ...full, id: id() })
    relay.projects.push(full, compact)
    const context = relay.context.bind(relay)
    // Restore only the roster before the real encoder hashes and chunks it.
    relay.context = (p, ...args) => {
      const text = context(p, ...args)
      return p === full
        ? text.replace(teamLine, () => 'Team and file ownership: ' + JSON.stringify(team(p)))
        : text
    }
    const rpc = t.mock.method(c, 'rpc')
    const starts = () =>
      rpc.mock.calls.filter((call) => call.arguments[0] === 'turn/start').map((call) => call.arguments[1])
    const events = []
    c.on('event', ({ method, params }) => {
      if (method === 'turn/started' || method === 'turn/completed')
        events.push([method, params.threadId, params.turn.id])
    })
    const expected = []
    const controls = []
    for (const p of [full, compact]) {
      const act = (type, fields) => relay.action({ type, key: id(), project: p.id, ...fields })
      await act('worker', { name: 'Captain', role: 'Coordinator', lead: true })
      const worker = await act('worker', { name: 'Analyst', role: 'Reconcile sales' })
      await act('worker', { name: 'Writer', role: 'Documentation' })
      await act('worker', { name: 'Reviewer', role: 'Quality', receiveDelegation: false })
      const roster = team(p)
      assert.equal(roster.length, 4)
      const owner = p.workers.find((w) => w.id === worker)
      let thread
      for (const [i, title] of goals.entries()) {
        const key = await act('task', { worker, title })
        const task = p.tasks.find((x) => x.id === key)
        await until(() => task.status === 'completed' || p.issues.length, title)
        assert.equal(task.status, 'completed', p.issues[0]?.reason)
        assert.equal(task.result, String(93 + i * 11))
        assert.equal(task.attempts.length, 1)
        const [attempt] = task.attempts
        thread ??= owner.codex
        assert.equal(owner.codex, thread)
        expected.push(['turn/started', thread, attempt.turn], ['turn/completed', thread, attempt.turn])
        assert.equal(starts().length, expected.length / 2)
        assert.equal(requests.length, expected.length / 2)
        const sent = starts().at(-1)
        assert.equal(sent.threadId, thread)
        const row = requests.at(-1)
        assert.equal(row.model, settings.model)
        assert.equal(row.reasoning.effort, settings.effort)
        assert.deepEqual(
          row.tools.filter((x) => x.name?.startsWith('relay_')).map((x) => x.name),
          tools.map((x) => x.name),
        )
        const check = inspect(row, sent, task, roster, p === compact)
        if (p === full) controls.push(check)
        else assert.deepEqual(check, controls[i])
      }
      assert.equal(new Set(p.tasks.map((t) => t.id)).size, goals.length)
      assert.deepEqual(team(p), roster)
      assert.equal(p.tasks.length, goals.length)
      assert.deepEqual(p.issues, [])
      assert.deepEqual(p.messages, [])
    }
    const stopped = once(c, 'offline')
    c.close()
    await stopped
    assert.deepEqual(events, expected)
    assert.equal(starts().length, goals.length * 2)
    assert.equal(new Set(starts().map((x) => x.threadId)).size, 2)
    assert.equal(new Set(starts().map((x) => x.clientUserMessageId)).size, goals.length * 2)
    assert.equal(requests.length, goals.length * 2)
    const baseline = measure(requests.slice(0, goals.length))
    const candidate = measure(requests.slice(goals.length))
    assert.equal(candidate.toolBytes, baseline.toolBytes)
    assert.ok(candidate.inputBytes < baseline.inputBytes)
    t.diagnostic(
      'relay-idle-roster ' + JSON.stringify({ provenance: 'scripted', ...settings, baseline, candidate }),
    )
  },
)
