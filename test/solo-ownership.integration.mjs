// Installed CLI, disposable SQLite and native thread history, loopback model only.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'
import { activeMarker, groupText, providerGroup } from './helpers/context-groups.mjs'

const parts = (input, role) =>
  input.filter((x) => x.role === role).flatMap((x) => x.content.map((part) => part.text))

// Codex can suppress an unchanged body, but the active marker must still
// select every byte of its current group in the actual model input.
function inspect(input, sent, task, version, split) {
  const current = input.slice(input.findLastIndex((x) => x.role === 'assistant') + 1)
  const active = activeMarker(input)
  assert.deepEqual(active, JSON.parse(sent.additionalContext.relayActive.value))
  assert.deepEqual(
    [active.worker, active.task, active.attempt, active.mode],
    [task.worker, task.id, task.attempts[0].id, 'assignment'],
  )
  assert.deepEqual([active.lead, active.delegate], [false, false])
  assert.equal(parts(current, 'user').at(-1), task.title)
  const { relayBody: ref, relayAssignment, ...others } = active.groups
  assert.deepEqual(others, { relayEvidence: null, relayDeferred: null, relayResults: null })
  const chunks = (items) => parts(items, 'developer').filter((text) => text.startsWith('<' + ref.id + 'p'))
  const fresh = chunks(current)
  assert.ok(!fresh.length || fresh.length === ref.parts)
  const body = providerGroup(chunks(input).slice(-ref.parts), 'relayBody', ref, version)
  assert.equal(body, groupText(sent.additionalContext, 'relayBody', version))
  const team = JSON.parse(body.split('Team and file ownership: ')[1].split('\n')[0])
  // Each new scoped assignment has a distinct Relay task ID. Its parts
  // must all reach this request even if Codex reuses the entire body.
  const assignmentParts = parts(current, 'developer').filter((text) => text.startsWith('<relayAssignment'))
  if (split) {
    assert.ok(relayAssignment)
    const wire = providerGroup(assignmentParts, 'relayAssignment', relayAssignment, version)
    assert.equal(wire, groupText(sent.additionalContext, 'relayAssignment', version))
    assert.deepEqual(JSON.parse(wire), {
      assignment: { id: task.id, goal: task.title, status: 'working', files: task.files },
      context: task.context || '',
      expected: task.expected,
    })
    assert.equal(wire.split(task.files).length, 2)
    assert.deepEqual(
      body.split('\n').filter((line) => /^(Context|File scope|Expected result):/.test(line)),
      [
        'Context: use the current relayAssignment.context',
        'File scope: use the current relayAssignment.assignment.files',
        'Expected result: use the current relayAssignment.expected',
      ],
    )
    for (const text of [task.files, task.title, task.id, task.context, task.expected])
      if (text) assert.ok(!body.includes(text))
  } else {
    assert.equal(relayAssignment, undefined)
    assert.deepEqual(assignmentParts, [])
    assert.ok(!body.includes('relayAssignment'))
  }
  return { body, ref, team, fresh: fresh.length, relayAssignment }
}

test(
  'solo and idle-team ownership survive history reuse, restart and native compaction',
  { timeout: 30000 },
  async (t) => {
    const lookup = 'Inspect ownership'
    const { root, c, requests } = await isolated(t, ({ input, tools }) => {
      if (
        tools.length &&
        parts(input, 'user').at(-1) === lookup &&
        input.at(-1).type !== 'function_call_output'
      )
        return tool('relay_team', { rosterOnly: true })
      return 'Reviewed.'
    })
    const file = join(root, 'relay.sqlite')
    let db = new Store(file)
    t.after(() => db.close())
    db.save(makeProject('Ownership', root, 'main'))
    const rpc = t.mock.method(c, 'rpc')
    const packets = (method) =>
      rpc.mock.calls.filter((call) => call.arguments[0] === method).map((call) => call.arguments[1])
    let relay = new Coordinator(db, c)
    const project = () => relay.projects[0]
    const act = (type, data) => relay.action({ type, project: project().id, key: id(), ...data })
    const worker = await act('worker', {
      name: 'Reader',
      role: 'Reviewer',
      instructions: 'Keep this intact ' + '界'.repeat(1100),
    })
    let count = 0,
      thread
    async function assign(title, version = 0, files = '', details = {}, split = false) {
      const before = requests.length
      const key = await act('task', { worker, title, files, ...details })
      const task = project().tasks.find((t) => t.id === key)
      await until(() => task.status === 'completed' || project().issues.some((i) => !i.closed), title)
      assert.equal(task.status, 'completed', project().issues[0]?.reason)
      assert.equal(task.attempts.length, 1)
      assert.equal(requests.length, before + (title === lookup ? 2 : 1))
      const starts = packets('turn/start')
      assert.equal(starts.length, ++count)
      const sent = starts.at(-1)
      thread ??= sent.threadId
      assert.equal(sent.threadId, thread)
      assert.equal(sent.clientUserMessageId, task.attempts[0].id)
      const solo = project().workers.length === 1
      const exact = [{ id: key, goal: title, status: 'working', files }]
      const row = inspect(requests[before].input, sent, task, version, split)
      assert.ok(row.ref.parts > 1)
      if (solo) {
        assert.deepEqual(
          row.team.map((w) => w.name),
          ['Reader'],
        )
        if (files) {
          assert.deepEqual(row.team[0].assignments, exact)
          assert.ok(row.body.includes('File scope: ' + files))
        } else {
          assert.equal(Object.hasOwn(row.team[0], 'assignments'), false)
          assert.ok(!row.body.includes(title) && !row.body.includes(key))
        }
      } else {
        const self = row.team.find((w) => w.name === 'Reader')
        assert.deepEqual(row.team.find((w) => w.name === 'Writer').assignments, [])
        assert.deepEqual(
          self.assignments,
          split
            ? [{ status: 'working', assignmentRef: 'relayAssignment.assignment' }]
            : files
              ? exact
              : [
                  {
                    status: 'working',
                    taskRef: 'relayActive.task',
                    goalRef: 'initial user input for relayActive.attempt',
                  },
                ],
        )
        if (!files) assert.ok(!row.body.includes(key) && !row.body.includes(title))
        if (title === lookup) {
          const output = requests.at(-1).input.at(-1)
          assert.equal(output.type, 'function_call_output')
          const live = JSON.parse(output.output).team
          assert.deepEqual(live.find((w) => w.name === 'Reader').assignments, exact)
        }
      }
      return row
    }
    const first = await assign('Review inventory')
    const repeat = await assign('Review shipping')
    assert.deepEqual(repeat.ref, first.ref)
    assert.equal(repeat.fresh, 0)

    async function restart() {
      const offline = once(c, 'offline')
      c.close()
      await offline
      for (const event of ['ready', 'offline', 'event', 'request']) c.removeAllListeners(event)
      db.close()
      db = new Store(file)
      await c.connect()
      relay = new Coordinator(db, c)
    }
    await restart()
    const resumed = await assign('Review refunds')
    assert.equal(packets('thread/resume').at(-1).threadId, thread)
    assert.deepEqual(resumed.ref, first.ref)
    async function compact() {
      let compacted = false
      const observe = ({ method, params }) => {
        if (method === 'turn/completed' && params.threadId === thread) compacted = true
      }
      c.on('event', observe)
      await c.rpc('thread/compact/start', { threadId: thread })
      await until(() => compacted, 'native compaction')
      c.off('event', observe)
    }
    await compact()
    const refreshed = await assign('Review tax', 1)
    assert.equal(refreshed.body, first.body)
    assert.equal(refreshed.ref.id, first.ref.id + 'v1')
    assert.equal(refreshed.fresh, first.ref.parts)
    const warm = await assign('Review fees', 1)
    assert.deepEqual(warm.ref, refreshed.ref)
    assert.equal(warm.fresh, 0)

    // Close the CLI before Relay can refresh the compacted history.
    await compact()
    await restart()
    const cold = await assign('Review credits')
    assert.equal(cold.body, first.body)
    assert.equal(cold.fresh, first.ref.parts)
    await assign('Review solo scope', 0, 'solo.ts')
    await act('worker', { name: 'Writer', role: 'Author' })
    const shared = await assign('Review settlement')
    assert.notEqual(shared.ref.id, cold.ref.id)
    assert.deepEqual(shared.team.map((w) => w.name).sort(), ['Reader', 'Writer'])
    const retained = await assign(lookup)
    assert.deepEqual(retained.ref, shared.ref)
    assert.equal(retained.fresh, 0)
    await compact()
    const teamRefresh = await assign('Review returns', 1)
    assert.equal(teamRefresh.body, shared.body)
    assert.equal(teamRefresh.fresh, shared.ref.parts)
    await restart()
    const teamCold = await assign('Review receipts')
    assert.deepEqual(teamCold.ref, shared.ref)
    const initial = await assign('Review draft', 0, 'draft.ts')
    assert.ok(initial.body.includes('File scope: draft.ts'))
    const scoped = await assign('Review ledger', 0, 'ledger.ts', {}, true)
    assert.notEqual(scoped.ref.id, shared.ref.id)
    const updated = await assign(
      lookup,
      0,
      'totals.ts',
      {
        context: '界'.repeat(1300) + ' · reconcile balances',
        expected: 'List unmatched payments',
      },
      true,
    )
    assert.ok(updated.relayAssignment.parts > 1)
    assert.notEqual(updated.relayAssignment.id, scoped.relayAssignment.id)
    assert.deepEqual(updated.ref, scoped.ref)
    assert.equal(updated.fresh, 0)

    // Recent decisions can change independently of ownership. Pinning a
    // decision would intentionally opt the task out of this optimization.
    const decision = await act('note', { text: 'Round in cents', decision: true })
    await compact()
    const changed = await assign('Check decision', 1, 'rates.ts')
    assert.ok(changed.body.includes('Round in cents'))
    const revised = await assign(
      'Review rounding',
      1,
      'rounding.ts',
      { context: 'Check negative values' },
      true,
    )
    assert.equal(revised.fresh, revised.ref.parts)
    assert.notEqual(revised.relayAssignment.id, updated.relayAssignment.id)
    const decisions = (row) => JSON.parse(row.body.match(/^Shared brief: (.+)$/m)[1]).decisions
    assert.deepEqual(decisions(revised), ['Round in cents'])
    await restart()
    await act('note', { id: decision, text: 'Round in mills', expectedRevision: 1 })
    const coldScoped = await assign('Review rates', 0, 'rates.ts')
    assert.ok(coldScoped.body.includes('Round in mills'))
    const restored = await assign('Review precision', 0, 'precision.ts', {}, true)
    assert.equal(packets('thread/resume').at(-1).threadId, thread)
    assert.deepEqual(decisions(restored), ['Round in mills'])
    assert.notEqual(restored.relayAssignment.id, revised.relayAssignment.id)
    await assign('Review final summary')
    assert.equal(new Set(packets('turn/start').map((x) => x.clientUserMessageId)).size, 19)
    assert.equal(project().tasks.length, 19)
    assert.equal(packets('turn/steer').length, 0)
  },
)
