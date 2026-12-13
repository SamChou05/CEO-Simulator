// Optional local CLI protocol test. Run with node --test test/reconcile-codex.integration.mjs.
// Codex uses a temporary home and loopback-only synthetic responses.
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'

test(
  'recover the exact final answer from an unloaded Codex thread after restart',
  { timeout: 20_000 },
  async (t) => {
    const reply = 'Original final answer 🧭\n\n' + '界'.repeat(2600)
    const { c, root, threadId, requests } = await isolated(t, () => reply)
    const db = new Store(':memory:')
    t.after(() => db.close())
    const seed = makeProject('Fixture', root, 'main')
    seed.workers.push({ id: 'June', name: 'June', role: 'Reviewer', skin: 0, codex: threadId, chat: [] })
    db.save(seed)
    // The synthetic CLI home is also its Git root. Isolate checkout evidence
    // from the CLI's own temporary files. All protocol calls go to the real CLI.
    const settings = { observeCheckout: () => ({ branch: 'main', revision: 'a'.repeat(40), dirty: false }) }
    const client = new EventEmitter()
    client.online = client.signedIn = true
    client.rpc = c.rpc.bind(c)
    // Lose provider notifications after turn/start. Relay durably records the
    // original attempt and turn but never receives the terminal notification.
    const first = new Coordinator(db, client, undefined, settings)
    first.loaded.add(threadId)
    const end = new Promise((resolve) =>
      c.on('event', ({ method, params }) => {
        if (method === 'turn/completed') resolve(params.turn)
      }),
    )
    const task = await first.action({
      project: seed.id,
      key: id(),
      type: 'task',
      worker: 'June',
      title: 'Read the catalog',
    })
    const turn = await end
    assert.equal(turn.status, 'completed')
    await until(() => first.projects[0].workers[0].run?.turn === turn.id, 'the original dispatch receipt')
    const exit = once(c.proc, 'exit')
    c.close()
    await exit
    await c.connect()
    // On reconnect thread/read may return notLoaded. Recovery must not resume it.
    const calls = []
    client.rpc = (method, params) => {
      calls.push(method)
      assert.ok(['thread/read', 'thread/turns/list', 'thread/items/list'].includes(method))
      return c.rpc(method, params)
    }
    const relay = new Coordinator(db, client, undefined, settings)
    const [assignment] = relay.snapshot().projects[0].tasks
    const attempt = assignment.attempts[0].id
    const target = {
      project: seed.id,
      worker: 'June',
      task,
      attempt,
      turn: turn.id,
      expectedAssignmentVersion: assignment.assignmentVersion,
    }
    const inspect = () => relay.action({ ...target, type: 'reviewRecovery', key: id() })
    const send = (review) => relay.action({ ...target, type: 'recoverResult', review, key: id() })
    const firstReview = await inspect()
    assert.ok(firstReview.eligible, firstReview.reason)
    // A new pending message blocks the next inspection locally, even though
    // the original answer is still available on the unloaded thread.
    const reads = calls.length
    const message = await relay.action({
      type: 'message',
      project: seed.id,
      key: id(),
      to: target.worker,
      kind: 'message',
      defer: true,
      text: 'PENDING_ONLY',
    })
    const held = await inspect()
    assert.equal(held.eligible, false)
    assert.equal(held.peerHold.total, 1)
    assert.equal(held.peerHold.messages[0].id, message)
    assert.equal(held.peerHold.messages[0].linked, false)
    assert.doesNotMatch(JSON.stringify(held), /PENDING_ONLY/)
    assert.equal(calls.length, reads)
    await relay.action({ project: seed.id, key: id(), type: 'dismissDeferred', id: message })
    await assert.rejects(send(firstReview.review), /changed or expired/)
    assert.equal(db.load()[0].tasks[0].status, 'interrupted')
    const report = await inspect()
    assert.equal(report.eligible, true, report.reason)
    assert.equal(report.thread, threadId)
    assert.equal(report.reply, reply)
    const issue = await send(report.review)
    const [project] = db.load()
    assert.equal(project.issues[0].id, issue)
    assert.equal(project.issues[0].result, reply)
    assert.equal(project.tasks[0].status, 'blocked')
    assert.equal(project.usage.roots['task:' + task].total, 1)
    assert.equal(calls.filter((m) => m === 'thread/items/list').length, 4)
    assert.equal(requests.length, 1)
  },
)
