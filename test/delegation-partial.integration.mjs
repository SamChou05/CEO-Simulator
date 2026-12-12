// Installed app-server, disposable Git checkout and scripted Responses loopback.
// A single response can contain two tool calls with independent outcomes.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, Store } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const goal = 'Review available regional reports.'
const regions = ['East', 'West']
const parts = (items, role) =>
  items.filter((x) => x.role === role).flatMap((x) => x.content.map((p) => p.text))

function respond(body) {
  const title = parts(body.input, 'user').at(-1)
  if (title !== goal) return 'Checked ' + title
  const active = activeMarker(body.input)
  if (active.mode === 'continuation') {
    assert.equal(active.delegate, false)
    const current = body.input.slice(body.input.findLastIndex((x) => x.role === 'assistant') + 1)
    const reports = JSON.parse(
      providerGroup(parts(current, 'user'), 'relayResults', active.groups.relayResults),
    )
    assert.equal(reports.length, 1)
    assert.equal(reports[0].source, 'result')
    assert.equal(reports[0].id, 'R1')
    return 'Reviewed: ' + reports[0].text
  }
  if (body.input.at(-1).type === 'function_call_output') return 'Waiting for the accepted report.'
  assert.equal(body.parallel_tool_calls, true)
  assert.equal(active.delegate, true)
  return regions.map((to) =>
    tool('relay_delegate', { to, goal: to, context: 'Read only.', expected: 'Regional report.' }),
  )
}

// Match by call ID, never by a presumed execution or response order.
function outcomes(input) {
  const calls = input.filter((x) => x.type === 'function_call')
  const outputs = input.filter((x) => x.type === 'function_call_output')
  assert.equal(outputs.length, 2)
  assert.equal(new Set(calls.map((x) => x.call_id)).size, 2)
  assert.deepEqual(calls.map((x) => JSON.parse(x.arguments).to).sort(), regions)
  return calls.map((call) => {
    assert.equal(call.name, 'relay_delegate')
    const output = outputs.find((x) => x.call_id === call.call_id)
    assert.ok(output)
    return { name: JSON.parse(call.arguments).to, result: JSON.parse(output.output) }
  })
}

for (const policy of ['limit', 'opt-out']) {
  test('two delegate calls, one accepted under ' + policy, { timeout: 20000 }, async (t) => {
    const { c, requests } = await isolated(t, respond)
    const db = new Store(':memory:')
    t.after(() => db.close())
    const relay = new Coordinator(db, c)
    const project = await relay.action({ type: 'open', key: id(), cwd: temporaryRepository(t) })
    const act = (type, args) => relay.action({ project, type, key: id(), ...args })
    const captain = await act('worker', { name: 'Captain', role: 'Lead', lead: true })
    // Reject the first target in the opt-out case. A denial cannot cancel a valid sibling.
    for (const name of regions)
      await act('worker', {
        name,
        role: 'Reviewer',
        receiveDelegation: policy === 'limit' || name !== 'East',
      })
    const p = relay.projects.find((row) => row.id === project)
    const rpc = t.mock.method(c, 'rpc')
    const starts = [],
      tools = []
    c.on('event', ({ method, params }) => {
      if (method === 'turn/started') starts.push(params)
      if (method === 'item/completed' && params.item.type === 'dynamicToolCall') tools.push(params.item)
    })
    const parentId = await act('task', {
      worker: captain,
      title: goal,
      delegation: { mode: 'existing', limit: policy === 'limit' ? 1 : 2 },
    })
    const live = p.tasks.find((x) => x.id === parentId)
    await until(() => live.status === 'completed' || p.issues.length, 'lead review')
    assert.equal(live.status, 'completed', p.issues[0]?.reason)
    await wait(200)
    const offline = once(c, 'offline')
    c.close()
    await offline

    assert.equal(requests.length, 4)
    const replies = requests.filter((x) => x.input.at(-1).type === 'function_call_output')
    assert.equal(replies.length, 1)
    const pair = outcomes(replies[0].input)
    const success = pair.find((x) => x.result?.task)
    const denied = pair.find((x) => typeof x.result === 'string')
    assert.ok(success && denied)
    assert.equal(success.result.worker, success.name)
    if (policy === 'limit') assert.match(denied.result, /lifetime delegation limit/)
    else {
      assert.equal(denied.name, 'East')
      assert.match(denied.result, /does not accept assignments/)
    }
    assert.deepEqual(tools.map((item) => item.arguments.to).sort(), regions)
    for (const item of tools) {
      assert.equal(item.tool, 'relay_delegate')
      assert.equal(item.success, item.arguments.to === success.name)
    }

    const saved = db.load().find((x) => x.id === project)
    const parent = saved.tasks.find((x) => x.id === parentId)
    assert.equal(parent.status, 'completed')
    const worker = saved.workers.find((w) => w.name === success.name)
    const rejected = saved.workers.find((w) => w.name === denied.name)
    assert.equal(saved.workers.length, 3)
    assert.equal(saved.tasks.length, 2)
    const child = saved.tasks.find((x) => x.id === success.result.task)
    assert.equal(child.parent, parentId)
    assert.equal(child.worker, worker.id)
    assert.equal(child.delegatedByLead, true)
    assert.equal(child.status, 'completed')
    assert.equal(child.result, 'Checked ' + success.name)
    assert.deepEqual(parent.deps, [child.id])
    assert.equal(parent.result, 'Reviewed: ' + child.result)
    assert.equal(child.attempts.length, 1)
    assert.equal(parent.attempts.length, 2)
    assert.deepEqual(parent.attempts[1].delegatedReports, [
      { task: child.id, worker: worker.id, attempt: child.attempts[0].id },
    ])
    assert.equal(parent.attempts[0].delegatedReports, undefined)

    const review = requests.at(-1).input
    const active = activeMarker(review)
    assert.equal(active.attempt, parent.attempts[1].id)
    const current = review.slice(review.findLastIndex((x) => x.role === 'assistant') + 1)
    const body = providerGroup(parts(current, 'developer'), 'relayBody', active.groups.relayBody)
    const sources = JSON.parse(body.match(/^Prerequisite sources: (.+)$/m)[1])
    assert.deepEqual(
      sources.map((s) => [s.id, s.task, s.worker, s.lastAttempt.id]),
      [['R1', child.id, worker.id, child.attempts[0].id]],
    )

    // Count actual starts and saved Relay turns. The synthetic token meter is not a bill.
    const lead = saved.workers.find((w) => w.id === captain)
    const submitted = rpc.mock.calls.filter((x) => x.arguments[0] === 'turn/start')
    const expected = [lead.codex, lead.codex, worker.codex].sort()
    assert.deepEqual(submitted.map((x) => x.arguments[1].threadId).sort(), expected)
    assert.deepEqual(starts.map((x) => x.threadId).sort(), expected)
    assert.equal(new Set(starts.map((x) => x.turn.id)).size, 3)
    assert.deepEqual(saved.usage.roots, { ['task:' + parentId]: { turns: 3, total: 3, peer: 0 } })
    assert.equal(saved.usage.workers['worker:' + captain].turns, 2)
    assert.equal(saved.usage.workers['worker:' + worker.id].turns, 1)
    assert.equal(saved.usage.workers['worker:' + rejected.id], undefined)
    assert.equal(rejected.chat.length, 0)
  })
}
