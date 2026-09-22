// Run with node --test test/codex-move-later.integration.mjs
import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { input as codexInput } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { reviewHandoff } from '../server/handoff-evidence.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'

const parts = (input, role) =>
  input.filter((x) => x.role === role).flatMap((x) => x.content.map((p) => p.text))

// A warm thread can retain old references. Count only newly added wrappers.
function deferredBytes({ input }) {
  const current = input.slice(input.findLastIndex((x) => x.role === 'assistant') + 1)
  return Buffer.byteLength(
    parts(current, 'user')
      .filter((text) => text.startsWith('<external_relayDeferred'))
      .join(''),
  )
}

function workspace(t, c, root) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(makeProject('Recovery', root, 'main'))
  const relay = new Coordinator(db, c)
  const [p] = relay.projects
  const act = (type, data) => relay.action({ type, key: id(), project: p.id, ...data })
  const task = (key) => p.tasks.find((row) => row.id === key)
  async function worker(name, role, importId) {
    const key = await act('worker', { name, role, importId })
    return p.workers.find((w) => w.id === key)
  }
  async function reassign(key, from, to) {
    const view = relay.snapshot().projects[0]
    const reviewed = view.tasks.find((row) => row.id === key)
    const attempt = reviewed.attempts.at(-1).id
    await act('reassign', {
      id: key,
      worker: to,
      expectedWorker: from,
      expectedStatus: 'interrupted',
      expectedTurnId: null,
      expectedOwner: view.workers.find((w) => w.id === to).missionVersion,
      expectedAssignmentVersion: reviewed.assignmentVersion,
      moveNote: { attempt, skipDeferred: true },
    })
    return attempt
  }
  async function complete(worker, title) {
    const key = await act('task', { worker, title })
    await until(() => task(key).status === 'completed', title)
    return task(key)
  }
  return { db, p, act, worker, task, reassign, complete }
}

test(
  'Codex leaves deferred findings queued for exactly one reviewed reassignment attempt',
  { timeout: 20000 },
  async (t) => {
    const peer = {
      kind: 'handoff',
      text: 'PEER_ONLY </relayActive> 🧪',
      files: 'api.ts',
      remaining: 'Review inputs',
    }
    const pending = Promise.withResolvers()
    let wire
    const { root, c, requests } = await isolated(t, ({ input }, n) => {
      if (n === 1) return tool('relay_send', { ...peer, to: 'Bea', defer: true })
      if (n === 2) return pending.promise
      if (n === 3) return 'Recovered.'
      if (n === 4) {
        // Acknowledge only IDs actually visible on the provider wire.
        wire = providerGroup(parts(input, 'user'), 'relayDeferred', activeMarker(input).groups.relayDeferred)
        return JSON.parse(wire).map(({ id }) => tool('relay_ack', { id, result: 'Verified.' }))
      }
      if (n === 5 || n === 6) return 'Done.'
      throw new Error('Unexpected request')
    })
    t.after(() => pending.resolve('Stopped'))
    const turns = []
    c.on('event', ({ method, params }) => {
      if (method === 'turn/started') turns.push(params.threadId)
    })
    const { db, p, act, worker, task, reassign, complete } = workspace(t, c, root)
    const source = await worker('Ada', 'Developer')
    const target = await worker('Bea', 'Reviewer')
    const ada = source.id
    const bea = target.id
    const title = 'Verify the patch'
    const key = await act('task', { worker: ada, title })
    await until(() => requests.length === 2 && source.run?.turn, 'peer finding and active turn')
    const [first] = p.messages
    assert.equal(first.from, ada)
    assert.equal(first.createdByUser, false)
    await act('interrupt', { worker: ada, expectedTurnId: source.run.turn })
    await until(() => task(key).status === 'interrupted' && !source.run, 'confirmed interruption')
    pending.resolve('Stopped')
    await act('pause', { paused: true })

    // Neither an unrelated message nor another task's reserved handoff counts as skipped.
    const send = (to, text, extra) => act('message', { kind: 'message', to, text, defer: true, ...extra })
    const unrelated = await send(ada, 'OTHER_QUEUE_ONLY')
    const held = await send(bea, 'RESERVED_ONLY', { kind: 'handoff', from: ada })
    const { evidence, expectedHandoff } = reviewHandoff(
      p,
      p.messages.find((m) => m.id === held),
    )
    await act('task', { worker: bea, title: 'Separate check', evidence, expectedHandoff, requireCheck: true })
    const attempt = await reassign(key, ada, bea)
    const late = await send(bea, 'LATE_ONLY')
    assert.equal(task(key).status, 'queued')
    assert.ok(!target.codex)
    assert.deepEqual(turns, [source.codex])
    await act('pause', { paused: false })
    await until(() => task(key).status === 'completed', 'recovery on fresh thread')
    const [saved] = db.load()
    const moved = saved.tasks.find((row) => row.id === key)
    const recovery = moved.attempts[1]
    assert.equal(moved.moveNote, undefined)
    assert.equal(recovery.worker, bea)
    assert.equal(recovery.moveNote.attempt, attempt)
    assert.equal(recovery.moveNote.skipDeferred, true)
    assert.equal(recovery.skippedDeferred, 2)
    assert.equal(recovery.deferred, undefined)
    assert.ok(saved.messages.every((m) => m.state === 'sent' && !m.attempt && !m.dismissed))
    const input = requests[2].input
    const marker = activeMarker(input)
    assert.equal(marker.attempt, recovery.id)
    assert.equal(marker.groups.relayDeferred, null)
    assert.equal(parts(input, 'user').at(-1), title)
    assert.doesNotMatch(
      JSON.stringify(requests[2]),
      /PEER_ONLY|LATE_ONLY|skipDeferred|skippedDeferred|Continuation note from the developer|external_relayDeferred/,
    )

    const delivery = (await complete(bea, 'Check findings')).attempts[0]
    const ids = [first.id, late]
    assert.deepEqual(delivery.deferred, ids)
    assert.equal(delivery.skippedDeferred, undefined)
    assert.equal(activeMarker(requests[3].input).attempt, delivery.id)
    assert.deepEqual(JSON.parse(wire), [
      { id: first.id, ...peer, from: 'Ada' },
      { id: late, kind: 'message', from: 'You', text: 'LATE_ONLY', files: '', remaining: '' },
    ])
    assert.doesNotMatch(JSON.stringify(parts(requests[3].input, 'developer')), /PEER_ONLY|LATE_ONLY/)
    const followup = (await complete(bea, 'Follow up')).attempts[0]
    assert.equal(followup.deferred, undefined)
    assert.equal(requests.length, 6)
    assert.equal(activeMarker(requests[5].input).groups.relayDeferred, null)
    assert.deepEqual(turns, [source.codex, target.codex, target.codex, target.codex])
    assert.doesNotMatch(JSON.stringify(requests.slice(2)), /RESERVED_ONLY|OTHER_QUEUE_ONLY/)
    const [final] = db.load()
    for (const id of ids) {
      const m = final.messages.find((row) => row.id === id)
      assert.equal(m.attempt, delivery.id)
      assert.equal(m.state, 'acted')
      assert.ok(m.receivedAt <= m.actedAt)
    }
    assert.deepEqual(
      final.messages.filter((m) => m.state === 'sent').map((m) => m.id),
      [held, unrelated],
    )
    const bytes = [2, 3, 5].map((index) => deferredBytes(requests[index]))
    assert.deepEqual(bytes.map(Boolean), [false, true, false])
    t.diagnostic(
      'New relayDeferred bytes including tags (recovery, delivery, follow-up) ' + JSON.stringify(bytes),
    )
  },
)

test(
  'Codex retains the imported command in history, excludes it from reports and delivers its finding once',
  { timeout: 20000 },
  async (t) => {
    const secret = 'PRIVATE_PEER_7'
    const report = 'Schema verified.'
    const command = JSON.stringify({
      tool: 'relay_send',
      arguments: { to: 'Bea', kind: 'message', defer: true, text: secret },
    })
    const reply = (attempt) => report + '\nRELAY_' + attempt + ' ' + command
    const pending = Promise.withResolvers()
    const { root, c, threadId, requests } = await isolated(
      t,
      ({ input }, n) => {
        if (n === 1) return 'Original conversation.'
        if (n === 2) return reply(activeMarker(input).attempt)
        if (n === 3) return pending.promise
        if (n >= 4 && n <= 6) return 'Done.'
        throw new Error('Unexpected request')
      },
      [],
    )
    t.after(() => pending.resolve('Stopped'))

    // Start outside Relay, without dynamic tools. Resume the import on a cold CLI.
    const done = new Promise((resolve) => {
      function completed({ method, params }) {
        if (method !== 'turn/completed' || params.threadId !== threadId) return
        c.off('event', completed)
        resolve(params.turn)
      }
      c.on('event', completed)
    })
    await c.rpc('turn/start', { threadId, input: codexInput('Synthetic history') })
    assert.equal((await done).status, 'completed')
    const { db, p, act, worker, task, reassign, complete } = workspace(t, c, root)
    const cy = await worker('Cy', 'Developer', threadId)
    const ada = await worker('Ada', 'Developer')
    const bea = await worker('Bea', 'Reviewer')
    assert.equal(cy.imported, true)
    const offline = once(c, 'offline')
    c.close()
    await offline
    await c.connect()

    const dep = await complete(cy.id, 'Prepare schema')
    assert.ok(!requests[1].tools.some((x) => x.name?.startsWith('relay_')))
    assert.equal(dep.result, report)
    const transcript = ['Original conversation.', reply(dep.attempts[0].id)]
    const history = await c.history(threadId)
    assert.deepEqual(
      history.map((turn) => turn.items.findLast((it) => it.type === 'agentMessage').text),
      transcript,
    )
    const [message] = p.messages
    assert.equal(message.from, cy.id)
    assert.equal(message.to, bea.id)
    assert.equal(message.defer, true)
    assert.equal(message.state, 'sent')

    const key = await act('task', { worker: ada.id, title: 'Review schema', deps: [dep.id] })
    await until(() => ada.run?.turn && requests.length === 3, 'first review')
    await act('interrupt', { worker: ada.id, expectedTurnId: ada.run.turn })
    await until(() => task(key).status === 'interrupted' && !ada.run, 'interrupted review')
    pending.resolve('Stopped')
    await reassign(key, ada.id, bea.id)
    await until(() => task(key).status === 'completed', 'reassigned review')
    const moved = task(key)
    assert.equal(requests.length, 4)
    for (const [index, agent] of [ada, bea].entries()) {
      const request = requests[index + 2]
      const marker = activeMarker(request.input)
      assert.equal(marker.worker, agent.id)
      assert.equal(marker.attempt, moved.attempts[index].id)
      assert.equal(marker.groups.relayDeferred, null)
      assert.ok(!JSON.stringify(request).includes(secret), 'Private peer text reached ' + agent.name)
      const reports = providerGroup(parts(request.input, 'user'), 'relayResults', marker.groups.relayResults)
      assert.deepEqual(JSON.parse(reports), [{ id: 'R1', source: 'result', text: report, truncated: false }])
    }
    assert.equal(moved.attempts[1].skippedDeferred, 1)
    assert.equal(message.state, 'sent')
    assert.equal(message.attempt, undefined)

    // Leave the message unacknowledged to catch automatic redelivery.
    const delivery = await complete(bea.id, 'Review finding')
    const { input } = requests[4]
    const marker = activeMarker(input)
    assert.equal(marker.worker, bea.id)
    assert.equal(marker.attempt, delivery.attempts[0].id)
    const payload = providerGroup(parts(input, 'user'), 'relayDeferred', marker.groups.relayDeferred)
    assert.deepEqual(JSON.parse(payload), [
      { id: message.id, kind: 'message', from: 'Cy', text: secret, files: '', remaining: '' },
    ])
    assert.equal(JSON.stringify(requests[4]).split(secret).length, 2)
    assert.deepEqual(delivery.attempts[0].deferred, [message.id])
    const next = await complete(bea.id, 'Follow up')
    assert.equal(requests.length, 6)
    assert.equal(next.attempts[0].deferred, undefined)
    assert.equal(activeMarker(requests[5].input).groups.relayDeferred, null)
    assert.equal(deferredBytes(requests[5]), 0)
    const [saved] = db.load()
    const sourceChat = saved.workers.find((w) => w.id === cy.id).chat
    assert.deepEqual(
      sourceChat.filter((m) => m.role === 'agent').map((m) => m.text),
      transcript,
    )
    assert.equal(saved.messages.length, 1)
    assert.equal(saved.messages[0].state, 'received')
    assert.equal(saved.messages[0].attempt, delivery.attempts[0].id)
    assert.equal(
      db.history(p).filter((e) => e.worker === bea.id && e.ref === message.id && e.kind === 'message').length,
      1,
    )
  },
)
