// Run with node --test test/codex-move-later.integration.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { reviewHandoff } from '../server/handoff-evidence.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'

const parts = (input, role) =>
  input.filter((x) => x.role === role).flatMap((x) => x.content.map((p) => p.text))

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
    const db = new Store(':memory:')
    t.after(() => db.close())
    db.save(makeProject('Recovery', root, 'main'))
    const relay = new Coordinator(db, c)
    const [p] = relay.projects
    const act = (type, data) => relay.action({ type, key: id(), project: p.id, ...data })
    const ada = await act('worker', { name: 'Ada', role: 'Developer' })
    const bea = await act('worker', { name: 'Bea', role: 'Reviewer' })
    const source = p.workers.find((w) => w.id === ada)
    const target = p.workers.find((w) => w.id === bea)
    const title = 'Verify the patch'
    const key = await act('task', { worker: ada, title })
    const task = (key) => p.tasks.find((row) => row.id === key)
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
    const view = relay.snapshot().projects[0]
    const reviewed = view.tasks.find((row) => row.id === key)
    const attempt = reviewed.attempts[0].id
    await act('reassign', {
      id: key,
      worker: bea,
      expectedWorker: ada,
      expectedStatus: 'interrupted',
      expectedTurnId: null,
      expectedOwner: view.workers.find((w) => w.id === bea).missionVersion,
      expectedAssignmentVersion: reviewed.assignmentVersion,
      moveNote: { attempt, skipDeferred: true },
    })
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

    const assign = async (title) => {
      const next = await act('task', { worker: bea, title })
      await until(() => task(next).status === 'completed', title)
      return task(next).attempts[0]
    }
    const delivery = await assign('Check findings')
    const ids = [first.id, late]
    assert.deepEqual(delivery.deferred, ids)
    assert.equal(delivery.skippedDeferred, undefined)
    assert.equal(activeMarker(requests[3].input).attempt, delivery.id)
    assert.deepEqual(JSON.parse(wire), [
      { id: first.id, ...peer, from: 'Ada' },
      { id: late, kind: 'message', from: 'You', text: 'LATE_ONLY', files: '', remaining: '' },
    ])
    assert.doesNotMatch(JSON.stringify(parts(requests[3].input, 'developer')), /PEER_ONLY|LATE_ONLY/)
    const followup = await assign('Follow up')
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
    // A warm thread may retain old references in history. Measure newly added wrappers only.
    const bytes = [2, 3, 5].map((index) => {
      const { input } = requests[index]
      const current = input.slice(input.findLastIndex((x) => x.role === 'assistant') + 1)
      return Buffer.byteLength(
        parts(current, 'user')
          .filter((text) => text.startsWith('<external_relayDeferred'))
          .join(''),
      )
    })
    assert.deepEqual(bytes.map(Boolean), [false, true, false])
    t.diagnostic(
      'New relayDeferred bytes including tags (recovery, delivery, follow-up) ' + JSON.stringify(bytes),
    )
  },
)
