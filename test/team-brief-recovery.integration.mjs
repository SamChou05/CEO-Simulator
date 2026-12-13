import assert from 'node:assert/strict'
import { once } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'

// Only resolve the current marker's complete groups, even when earlier
// versions of the brief, roster and reports are still present in history.
function inspect(input) {
  const active = activeMarker(input)
  function read(name) {
    const ref = active.groups[name]
    const report = name === 'relayResults'
    const prefix = (report ? '<external_' : '<') + ref.id + 'p'
    const blocks = input
      .filter((x) => x.role === (report ? 'user' : 'developer'))
      .flatMap((x) => x.content.map((p) => p.text))
      .filter((s) => s.startsWith(prefix))
    assert.equal(blocks.length % ref.parts, 0)
    return providerGroup(blocks.slice(-ref.parts), name, ref, ref.id.endsWith('v1') ? 1 : 0)
  }
  const body = read('relayBody')
  const line = body.match(/^Shared brief: (.*)$/m)[1]
  const ref = active.groups.relayBrief
  if (ref) assert.equal(line, 'use the current relayBrief group.')
  const brief = JSON.parse(ref ? read('relayBrief').match(/^Shared brief: (.*)$/)[1] : line)
  return { active, brief, body, ref, read }
}

function respond({ input, tools }) {
  if (!tools.length) return 'Prior orders complete.'
  const { active, brief, read } = inspect(input)
  if (input.at(-1).type === 'function_call_output') return 'Waiting for quote.'
  if (active.mode === 'continuation') {
    const [report] = JSON.parse(read('relayResults'))
    assert.equal(report.source, 'result')
    return 'Reviewed ' + report.text
  }
  const title = input.findLast((x) => x.role === 'user').content.at(-1).text
  const count = Number(title.match(/(\d+) cartons/)[1])
  if (active.delegate)
    return tool('relay_delegate', {
      to: 'Pricing',
      goal: 'Quote ' + count + ' cartons',
      context: 'Use current rates.',
      expected: 'Total cents.',
    })
  const rate = Number(brief.conventions.match(/Rate (\d+)$/)[1])
  const discount = Number(brief.decisions[0].match(/^Discount (\d+)$/)[1])
  return String(count * rate - discount)
}

test(
  'automatic child and lead review use current medium guidance after cold resume and native compaction',
  { timeout: 60000 },
  async (t) => {
    const { root, c, requests } = await isolated(t, respond)
    const file = join(root, 'team.sqlite')
    let db = new Store(file)
    t.after(() => db.close())
    db.save(makeProject('Orders', root, 'main'))
    let relay = new Coordinator(db, c)
    const project = () => relay.projects[0]
    const act = (type, args) => relay.action({ project: project().id, key: id(), type, ...args })
    const lead = await act('worker', {
      name: 'Lead',
      role: 'Manager',
      lead: true,
      instructions: 'LEAD_PRIVATE',
    })
    const helper = await act('worker', {
      name: 'Pricing',
      role: 'Estimator',
      instructions: 'PRICING_PRIVATE',
    })
    const thread = () => project().workers.find((w) => w.id === helper).codex
    const decision = await act('note', { text: 'Discount 1', decision: true })
    const spy = t.mock.method(c, 'rpc')
    const calls = (method) =>
      spy.mock.calls.filter((x) => x.arguments[0] === method).map((x) => x.arguments[1])
    const refs = []
    for (let n = 1; n <= 12; n++) {
      if (n === 5) {
        const prior = thread()
        const offline = once(c, 'offline')
        c.close()
        await offline
        for (const event of ['ready', 'offline', 'event', 'request']) c.removeAllListeners(event)
        db.close()
        db = new Store(file)
        await c.connect()
        relay = new Coordinator(db, c)
        assert.equal(thread(), prior)
      }
      if (n === 8) {
        const threadId = thread()
        let done = false
        c.on('event', ({ method, params }) => {
          if (
            method === 'turn/completed' &&
            params.threadId === threadId &&
            params.turn.status === 'completed'
          )
            done = true
        })
        await c.rpc('thread/compact/start', { threadId })
        await until(() => done, 'pricing compaction')
      }
      const rate = n < 12 ? 7 : 9
      const discount = n < 11 ? 1 : 3
      const brief = {
        goals: 'Quote in cents',
        constraints: 'Café orders. '.repeat(170),
        conventions: 'Rate ' + rate,
      }
      if (n === 1 || n === 12) await act('brief', { ...brief, expectedRevision: n === 1 ? 1 : 2 })
      if (n === 11) await act('note', { id: decision, expectedRevision: 1, text: 'Discount 3' })
      const before = requests.length
      const key = await act('task', { title: 'Price ' + n + ' cartons', worker: lead })
      const p = project()
      const task = p.tasks.find((t) => t.id === key)
      await until(() => task.status === 'completed' || p.issues.length, 'order ' + n)
      assert.equal(task.status, 'completed', p.issues[0]?.reason)
      const children = p.tasks.filter((t) => t.parent === key)
      assert.equal(children.length, 1)
      const [child] = children
      assert.equal(child.worker, helper)
      assert.equal(child.delegatedByLead, true)
      assert.equal(child.result, String(n * rate - discount))
      assert.equal(task.result, 'Reviewed ' + child.result)
      assert.equal(task.attempts.length, 2)
      assert.equal(child.attempts.length, 1)
      assert.deepEqual(task.attempts[1].delegatedReports, [
        { task: child.id, worker: helper, attempt: child.attempts[0].id },
      ])
      const rows = requests.slice(before)
      assert.equal(rows.length, 4)
      const follow = rows.find((r) => r.input.at(-1).type === 'function_call_output')
      assert.equal(activeMarker(follow.input).attempt, task.attempts[0].id)
      assert.equal(JSON.parse(follow.input.at(-1).output).task, child.id)
      const turns = rows.filter((r) => r !== follow).map((r) => inspect(r.input))
      assert.equal(turns.length, 3)
      for (const [owner, attempt] of [
        [task, task.attempts[0]],
        [child, child.attempts[0]],
        [task, task.attempts[1]],
      ]) {
        const { active, body, brief: current, ref } = turns.find((x) => x.active.attempt === attempt.id)
        const packet = calls('turn/start').find((x) => x.clientUserMessageId === attempt.id)
        assert.deepEqual(active, JSON.parse(packet.additionalContext.relayActive.value))
        const review = attempt === task.attempts[1]
        assert.deepEqual(
          [active.task, active.worker, active.lead, active.delegate, active.mode],
          [
            owner.id,
            owner.worker,
            owner === task,
            owner === task && !review,
            review ? 'continuation' : 'assignment',
          ],
        )
        assert.deepEqual(current, { ...brief, decisions: ['Discount ' + discount] })
        assert.deepEqual(attempt.brief, {
          revision: n < 12 ? 2 : 3,
          decisions: [{ id: decision, revision: n < 11 ? 1 : 2 }],
        })
        assert.match(body, owner === child ? /PRICING_PRIVATE/ : /LEAD_PRIVATE/)
        assert.doesNotMatch(body, owner === child ? /LEAD_PRIVATE/ : /PRICING_PRIVATE/)
        if (owner === child && ref) refs.push([n, ref.id])
      }
    }
    assert.equal(requests.length, 49)
    assert.equal(calls('turn/start').length, 36)
    assert.equal(new Set(calls('turn/start').map((r) => r.clientUserMessageId)).size, 36)
    assert.ok(calls('thread/resume').some((r) => r.threadId === thread()))
    assert.equal(calls('turn/steer').length, 0)
    assert.equal(project().messages.length, 0)
    // Confirmed repeats qualify independently after restart and after compaction.
    // Changing the decision and then the brief retires the split each time.
    const first = refs[0]?.[1]
    assert.deepEqual(refs, [
      [3, first],
      [4, first],
      [7, first],
      [10, first + 'v1'],
    ])
  },
)
