// Installed CLI, disposable SQLite and native thread history, loopback model only.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'
import { activeMarker, groupText, providerGroup } from './helpers/context-groups.mjs'

const parts = (input, role) =>
  input.filter((x) => x.role === role).flatMap((x) => x.content.map((part) => part.text))

// Codex can suppress an unchanged body, but the active marker must still
// select every byte of its current group in the actual model input.
function inspect(input, sent, task, version) {
  const current = input.slice(input.findLastIndex((x) => x.role === 'assistant') + 1)
  const active = activeMarker(input)
  assert.deepEqual(active, JSON.parse(sent.additionalContext.relayActive.value))
  assert.deepEqual(
    [active.worker, active.task, active.attempt, active.mode],
    [task.worker, task.id, task.attempts[0].id, 'assignment'],
  )
  assert.deepEqual([active.lead, active.delegate], [false, false])
  assert.equal(parts(current, 'user').at(-1), task.title)
  const { relayBody: ref, ...others } = active.groups
  assert.deepEqual(others, { relayEvidence: null, relayDeferred: null, relayResults: null })
  const chunks = (items) => parts(items, 'developer').filter((text) => text.startsWith('<' + ref.id + 'p'))
  const fresh = chunks(current)
  assert.ok(!fresh.length || fresh.length === ref.parts)
  const body = providerGroup(chunks(input).slice(-ref.parts), 'relayBody', ref, version)
  assert.equal(body, groupText(sent.additionalContext, 'relayBody', version))
  const team = JSON.parse(body.split('Team and file ownership: ')[1].split('\n')[0])
  return { body, ref, team, fresh: fresh.length }
}

test(
  'solo assignment history resolves through resume and native compaction until another worker joins',
  { timeout: 30000 },
  async (t) => {
    const { root, c, requests } = await isolated(t, () => 'Reviewed.')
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
    async function assign(title, version = 0, solo = true) {
      const before = requests.length
      const key = await act('task', { worker, title })
      const task = project().tasks.find((t) => t.id === key)
      await until(() => task.status === 'completed' || project().issues.some((i) => !i.closed), title)
      assert.equal(task.status, 'completed', project().issues[0]?.reason)
      assert.equal(task.attempts.length, 1)
      assert.equal(requests.length, before + 1)
      const starts = packets('turn/start')
      assert.equal(starts.length, ++count)
      const sent = starts.at(-1)
      thread ??= sent.threadId
      assert.equal(sent.threadId, thread)
      assert.equal(sent.clientUserMessageId, task.attempts[0].id)
      const row = inspect(requests.at(-1).input, sent, task, version)
      assert.ok(row.ref.parts > 1)
      if (solo) {
        assert.deepEqual(
          row.team.map((w) => w.name),
          ['Reader'],
        )
        assert.equal(Object.hasOwn(row.team[0], 'assignments'), false)
        assert.ok(!row.body.includes(title) && !row.body.includes(key))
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
    await act('worker', { name: 'Writer', role: 'Author' })
    const shared = await assign('Review settlement', 0, false)
    assert.notEqual(shared.ref.id, cold.ref.id)
    assert.deepEqual(shared.team.map((w) => w.name).sort(), ['Reader', 'Writer'])
    const task = project().tasks.find((t) => t.title === 'Review settlement')
    assert.deepEqual(shared.team.find((w) => w.name === 'Reader').assignments, [
      { id: task.id, goal: task.title, status: 'working', files: '' },
    ])
    assert.deepEqual(shared.team.find((w) => w.name === 'Writer').assignments, [])
    assert.equal(new Set(packets('turn/start').map((x) => x.clientUserMessageId)).size, 7)
    assert.equal(project().tasks.length, 7)
    assert.equal(packets('turn/steer').length, 0)
  },
)
