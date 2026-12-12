// Installed CLI and disposable SQLite. The only model endpoint is the loopback fixture.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'

const developer = (input) =>
  input.filter((x) => x.role === 'developer').flatMap((x) => x.content.map((p) => p.text))

// Only exact, complete developer groups selected by this attempt may supply
// the answer. A resumed thread can carry older versions and repeated copies.
function inspect(input) {
  const active = activeMarker(input)
  const parts = developer(input)
  function read(prefix) {
    const ref = active.groups[prefix]
    assert.ok(ref, 'Missing ' + prefix)
    const chunks = parts.filter((part) => part.startsWith('<' + ref.id + 'p'))
    return providerGroup(chunks.slice(-ref.parts), prefix, ref, ref.id.endsWith('v1') ? 1 : 0)
  }
  const body = read('relayBody')
  assert.match(body, /relayBrief/)
  assert.doesNotMatch(body, /Units per carton|Reserve per carton/)
  const shared = read('relayBrief')
  assert.ok(shared.startsWith('Shared brief: '))
  const brief = JSON.parse(shared.slice('Shared brief: '.length))
  return { active, brief }
}

function respond({ input, tools }) {
  // Explicit native compaction receives no tools. Deliberately retain no rates.
  if (!tools.length) return 'Earlier packing work is complete.'
  const { brief } = inspect(input)
  const title = input.findLast((x) => x.role === 'user').content.at(-1).text
  const cartons = Number(/^Pack (\d+) cartons/.exec(title)[1])
  const units = Number(/^Units per carton: (\d+)/.exec(brief.goals)[1])
  const reserve = Number(/^Reserve per carton: (\d+)/.exec(brief.conventions)[1])
  return (title.includes('PRIVATE_ORDER') ? 'PRIVATE_TOTAL ' : 'Total ') + cartons * (units - reserve)
}

test(
  'the edited brief survives native compaction and cold resume and reaches a fresh peer without private chat',
  { timeout: 30000 },
  async (t) => {
    const { root, c, requests } = await isolated(t, respond)
    const file = join(root, 'brief.sqlite')
    let db = new Store(file)
    t.after(() => db.close())
    db.save(makeProject('Packing', root, 'main'))
    let relay = new Coordinator(db, c)
    const project = () => relay.projects[0]
    const act = (type, data) => relay.action({ type, key: id(), project: project().id, ...data })
    const reader = await act('worker', { name: 'Reader', role: 'Packing', instructions: 'PRIVATE_POLICY' })
    const peer = await act('worker', { name: 'Peer', role: 'Auditor' })
    const rpc = t.mock.method(c, 'rpc')
    const packets = (method) =>
      rpc.mock.calls.filter((call) => call.arguments[0] === method).map((call) => call.arguments[1])
    // Only the tail changes. Reusing earlier part names would lose the unchanged prefix.
    const original = {
      goals: 'Units per carton: 31',
      constraints: 'Storage notes 🧪 ' + '界'.repeat(2500),
      conventions: 'Reserve per carton: 9',
    }
    const revised = { ...original, conventions: 'Reserve per carton: 4' }
    async function assign(worker, count, revision) {
      const before = requests.length
      const title =
        'Pack ' + count + ' cartons using the current brief.' + (worker === reader ? ' PRIVATE_ORDER' : '')
      const key = await act('task', { worker, title })
      const task = project().tasks.find((row) => row.id === key)
      await until(() => task.status === 'completed' || project().issues.some((i) => !i.closed), title)
      assert.equal(task.status, 'completed', project().issues[0]?.reason)
      assert.equal(task.attempts.length, 1)
      assert.equal(requests.length, before + 1)
      const [attempt] = task.attempts
      assert.equal(attempt.brief.revision, revision)
      const { input } = requests.at(-1)
      const { active, brief } = inspect(input)
      assert.deepEqual([active.task, active.worker, active.attempt], [key, worker, attempt.id])
      assert.deepEqual(brief, { ...(revision === 2 ? original : revised), decisions: [] })
      assert.equal(
        task.result,
        (worker === reader ? 'PRIVATE_TOTAL ' : 'Total ') + count * (revision === 2 ? 22 : 27),
      )
      const current = input.slice(input.findLastIndex((item) => item.role === 'assistant') + 1)
      const ref = active.groups.relayBrief
      assert.ok(ref.parts >= 3)
      const fresh = developer(current).filter((part) => part.startsWith('<relayBrief'))
      assert.ok(fresh.every((part) => part.startsWith('<' + ref.id + 'p')))
      assert.ok(!fresh.length || fresh.length === ref.parts)
      return { ref, fresh: fresh.length, input }
    }
    await act('brief', { ...original, expectedRevision: 1 })
    const initial = await assign(reader, 2, 2)
    await act('brief', { ...revised, expectedRevision: 2 })
    const edited = await assign(reader, 3, 3)
    assert.notEqual(edited.ref.id, initial.ref.id)
    assert.equal(edited.fresh, edited.ref.parts)
    // Both versions really are present in this provider history.
    const history = JSON.stringify(edited.input)
    assert.ok(history.includes(initial.ref.id))
    for (const marker of ['PRIVATE_ORDER', 'PRIVATE_TOTAL', 'PRIVATE_POLICY'])
      assert.ok(history.includes(marker))
    const repeat = await assign(reader, 5, 3)
    assert.deepEqual(repeat.ref, edited.ref)
    assert.equal(repeat.fresh, 0)

    const threadId = project().workers.find((w) => w.id === reader).codex
    let compacted = false
    c.on('event', ({ method, params }) => {
      if (method === 'turn/completed' && params.threadId === threadId && params.turn.status === 'completed')
        compacted = true
    })
    await c.rpc('thread/compact/start', { threadId })
    await until(() => compacted, 'native compaction')
    const refreshed = await assign(reader, 7, 3)
    assert.equal(refreshed.ref.id, edited.ref.id + 'v1')
    assert.equal(refreshed.fresh, edited.ref.parts)

    const offline = once(c, 'offline')
    c.close()
    await offline
    for (const event of ['ready', 'offline', 'event', 'request']) c.removeAllListeners(event)
    db.close()
    db = new Store(file)
    await c.connect()
    relay = new Coordinator(db, c)
    const resumed = await assign(reader, 11, 3)
    assert.equal(packets('thread/resume').at(-1).threadId, threadId)
    assert.deepEqual(resumed.ref, edited.ref)
    assert.ok(!project().workers.find((w) => w.id === peer).codex)
    const fresh = await assign(peer, 13, 3)
    assert.deepEqual(fresh.ref, edited.ref)
    assert.equal(fresh.fresh, edited.ref.parts)
    assert.ok(!fresh.input.some((item) => item.role === 'assistant'))
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /PRIVATE_|Reserve per carton: 9/)
    const starts = packets('turn/start')
    assert.equal(starts.length, 6)
    assert.equal(new Set(starts.map((row) => row.clientUserMessageId)).size, 6)
    assert.ok(starts.slice(0, -1).every((row) => row.threadId === threadId))
    assert.notEqual(starts.at(-1).threadId, threadId)
    assert.equal(packets('turn/steer').length, 0)
    assert.equal(requests.length, 7)
    assert.equal(project().issues.length + project().messages.length, 0)
  },
)
