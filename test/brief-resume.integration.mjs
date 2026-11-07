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
  const shared = read('relayBrief')
  const body = read('relayBody')
  assert.match(body, /relayBrief/)
  assert.doesNotMatch(body, /Units per carton|Reserve per carton|Samples per order/)
  assert.ok(shared.startsWith('Shared brief: '))
  const brief = JSON.parse(shared.slice('Shared brief: '.length))
  const job = active.groups.relayAssignment && JSON.parse(read('relayAssignment'))
  return { active, brief, body, job }
}

function respond({ input, tools }) {
  // Explicit native compaction receives no tools. Deliberately retain no rates.
  if (!tools.length) return 'Earlier packing work is complete.'
  const { brief } = inspect(input)
  const title = input.findLast((x) => x.role === 'user').content.at(-1).text
  const cartons = Number(/^Pack (\d+) cartons/.exec(title)[1])
  const units = Number(/^Units per carton: (\d+)/.exec(brief.goals)[1])
  const reserve = Number(/^Reserve per carton: (\d+)/.exec(brief.conventions)[1])
  const samples = Number(/^Samples per order: (\d+)/.exec(brief.decisions[0])[1])
  return (
    (title.includes('PRIVATE_ORDER') ? 'PRIVATE_TOTAL ' : 'Total ') + (cartons * (units - reserve) - samples)
  )
}

for (const solo of [false, true]) {
  const scenario = solo ? 'File-scoped solo' : 'Team'
  const name = scenario + ' brief and decision edits survive compaction and cold resume'
  test(name, { timeout: 30000 }, async (t) => {
    const { root, c, requests } = await isolated(t, respond)
    const file = join(root, 'brief.sqlite')
    let db = new Store(file)
    t.after(() => db.close())
    db.save(makeProject('Packing', root, 'main'))
    let relay = new Coordinator(db, c)
    const project = () => relay.projects[0]
    const act = (type, data) => relay.action({ type, key: id(), project: project().id, ...data })
    const reader = await act('worker', { name: 'Reader', role: 'Packing', instructions: 'PRIVATE_POLICY' })
    const addPeer = () => act('worker', { name: 'Peer', role: 'Auditor' })
    let peer = solo ? undefined : await addPeer()
    const decision = await act('note', { decision: true, text: 'Samples per order: 3' })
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
    async function assign(worker, count, revision, decisionRevision = 1) {
      const samples = decisionRevision === 1 ? 3 : 7
      const before = requests.length
      const title =
        'Pack ' + count + ' cartons using the current brief.' + (worker === reader ? ' PRIVATE_ORDER' : '')
      const files = solo && worker === reader ? 'orders/' + count + '.csv' : undefined
      const key = await act('task', { worker, title, files })
      const task = project().tasks.find((row) => row.id === key)
      await until(() => task.status === 'completed' || project().issues.some((i) => !i.closed), title)
      assert.equal(requests.length, before + 1)
      const { input } = requests.at(-1)
      const { active, brief, body, job } = inspect(input)
      assert.equal(task.status, 'completed', project().issues[0]?.reason)
      assert.equal(task.attempts.length, 1)
      const [attempt] = task.attempts
      assert.deepEqual(attempt.brief, {
        revision,
        decisions: [{ id: decision, revision: decisionRevision }],
      })
      if (files) {
        const team = JSON.parse(body.match(/^Team and file ownership: (.+)$/m)[1])
        assert.equal(team.length, 1)
        const assignment = { id: key, goal: title, status: 'working', files }
        if (job) {
          assert.match(body, /^File scope: use the current relayAssignment\.assignment\.files$/m)
          assert.deepEqual(team[0].assignments, [
            { status: 'working', assignmentRef: 'relayAssignment.assignment' },
          ])
          assert.deepEqual(job.assignment, assignment)
        } else {
          assert.equal(body.match(/^File scope: (.+)$/m)[1], files)
          assert.deepEqual(team[0].assignments, [assignment])
        }
      }
      assert.deepEqual([active.task, active.worker, active.attempt], [key, worker, attempt.id])
      assert.deepEqual(brief, {
        ...(revision === 2 ? original : revised),
        decisions: ['Samples per order: ' + samples],
      })
      assert.equal(
        task.result,
        (worker === reader ? 'PRIVATE_TOTAL ' : 'Total ') + (count * (revision === 2 ? 22 : 27) - samples),
      )
      const current = input.slice(input.findLastIndex((item) => item.role === 'assistant') + 1)
      const ref = active.groups.relayBrief
      assert.ok(ref.parts >= 3)
      const fresh = developer(current).filter((part) => part.startsWith('<relayBrief'))
      assert.ok(fresh.every((part) => part.startsWith('<' + ref.id + 'p')))
      assert.ok(!fresh.length || fresh.length === ref.parts)
      return { ref, fresh: fresh.length, input, active }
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
    assert.equal(!!repeat.active.groups.relayAssignment, solo)
    assert.deepEqual(repeat.ref, edited.ref)
    assert.equal(repeat.fresh, 0)

    await act('note', { id: decision, expectedRevision: 1, text: 'Samples per order: 7' })
    const latest = await assign(reader, 6, 3, 2)
    assert.notEqual(latest.ref.id, edited.ref.id)
    assert.equal(latest.fresh, latest.ref.parts)
    // The stale marker is still in history when the revised decision wins.
    assert.ok(
      developer(latest.input).includes('<relayActive>' + JSON.stringify(repeat.active) + '</relayActive>'),
    )

    const threadId = project().workers.find((w) => w.id === reader).codex
    let compacted = false
    c.on('event', ({ method, params }) => {
      if (method === 'turn/completed' && params.threadId === threadId && params.turn.status === 'completed')
        compacted = true
    })
    await c.rpc('thread/compact/start', { threadId })
    await until(() => compacted, 'native compaction')
    const refreshed = await assign(reader, 7, 3, 2)
    assert.equal(refreshed.ref.id, latest.ref.id + 'v1')
    assert.equal(refreshed.fresh, latest.ref.parts)

    const offline = once(c, 'offline')
    c.close()
    await offline
    for (const event of ['ready', 'offline', 'event', 'request']) c.removeAllListeners(event)
    db.close()
    db = new Store(file)
    await c.connect()
    relay = new Coordinator(db, c)
    const resumed = await assign(reader, 11, 3, 2)
    assert.equal(resumed.active.groups.relayAssignment, undefined)
    assert.equal(packets('thread/resume').at(-1).threadId, threadId)
    assert.deepEqual(resumed.ref, latest.ref)
    peer ??= await addPeer()
    assert.ok(!project().workers.find((w) => w.id === peer).codex)
    const fresh = await assign(peer, 13, 3, 2)
    assert.deepEqual(fresh.ref, latest.ref)
    assert.equal(fresh.fresh, latest.ref.parts)
    assert.ok(!fresh.input.some((item) => item.role === 'assistant'))
    assert.doesNotMatch(
      JSON.stringify(requests.at(-1)),
      /PRIVATE_|Reserve per carton: 9|Samples per order: 3|orders\//,
    )
    const starts = packets('turn/start')
    assert.equal(starts.length, 7)
    assert.equal(new Set(starts.map((row) => row.clientUserMessageId)).size, 7)
    assert.ok(starts.slice(0, -1).every((row) => row.threadId === threadId))
    assert.notEqual(starts.at(-1).threadId, threadId)
    assert.equal(packets('turn/steer').length, 0)
    assert.equal(requests.length, 8)
    assert.equal(project().issues.length + project().messages.length, 0)
  })
}
