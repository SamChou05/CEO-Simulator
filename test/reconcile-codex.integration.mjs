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

test(
  'the first Send back can return to review after losing only its completion event',
  { timeout: 20_000 },
  async (t) => {
    const original = 'The list endpoint returns an array.'
    const feedback = 'Check empty lists too.\nInclude the exact response.'
    const revised = 'Checked empty lists ✓\n\n200 OK · []'
    const { c, root, threadId, requests } = await isolated(t, ({ input }, n) => {
      if (n === 1) return original
      assert.equal(n, 2)
      const text = input.findLast((row) => row.role === 'user').content.at(-1).text
      assert.ok(text.endsWith(feedback))
      return revised
    })
    const db = new Store(':memory:')
    t.after(() => db.close())
    const seed = makeProject('Revision', root, 'main')
    const worker = 'June'
    seed.workers.push({ id: worker, name: worker, role: 'Reviewer', codex: threadId, chat: [] })
    db.save(seed)
    const settings = { observeCheckout: () => ({ branch: 'main', revision: 'a'.repeat(40), dirty: false }) }
    // Keep the same synthetic checkout as the first test. Forward the original
    // turn and the revision's final item, withholding only its completion.
    const starts = []
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      rpc(method, params) {
        if (method === 'turn/start') starts.push(params.clientUserMessageId)
        return c.rpc(method, params)
      },
    })
    let dropped
    const forward = (packet) => {
      if (packet.method === 'turn/completed' && starts.length === 2) dropped = packet.params.turn
      else client.emit('event', packet)
    }
    c.on('event', forward)
    const first = new Coordinator(db, client, undefined, settings)
    first.loaded.add(threadId)
    const project = seed.id
    const task = await first.action({
      type: 'task',
      project,
      key: id(),
      worker,
      title: 'Review the list endpoint.',
      review: true,
    })
    const [p] = first.projects
    const review = () => p.issues.find((i) => i.kind === 'review' && i.task === task)
    await until(() => review() && !p.workers[0].run, 'initial review')
    assert.equal(review().result, original)
    await first.action({
      type: 'resolve',
      project,
      key: id(),
      id: review().id,
      revise: true,
      answer: feedback,
    })
    await until(() => dropped && p.workers[0].run?.turn === dropped.id, 'lost revision completion')
    assert.equal(dropped.status, 'completed')
    const [saved] = db.load()
    const prior = saved.issues.find((i) => i.id === review().id)
    assert.equal(prior.closed, 'Changes requested · ' + feedback)
    const replies = (state) => state.workers[0].chat.filter((m) => m.text === revised).map((m) => m.id)
    const received = replies(saved)
    assert.equal(received.length, 1)

    c.off('event', forward)
    const exit = once(c.proc, 'exit')
    c.close()
    await exit
    await c.connect()
    const rpc = t.mock.method(c, 'rpc')
    const relay = new Coordinator(db, c, undefined, settings)
    const [assignment] = relay.snapshot().projects[0].tasks
    assert.equal(assignment.status, 'interrupted')
    assert.deepEqual(
      assignment.attempts.map((a) => a.id),
      starts,
    )
    const revision = assignment.attempts[1]
    const target = {
      project,
      task,
      worker,
      attempt: revision.id,
      turn: dropped.id,
      expectedAssignmentVersion: assignment.assignmentVersion,
    }
    const preview = await relay.action({ ...target, type: 'reviewRecovery', key: id() })
    assert.ok(preview.eligible, preview.reason)
    assert.equal(preview.reply, revised)
    assert.ok(preview.revisionProof)
    assert.equal(preview.revisionProof, revision.recovery.revision)
    assert.equal(db.load()[0].tasks[0].status, 'interrupted')
    const recover = { ...target, type: 'recoverResult', key: id(), review: preview.review }
    const issue = await relay.action(recover)
    assert.equal(await relay.action(recover), issue)
    const [after] = db.load()
    assert.deepEqual(
      after.issues.find((i) => i.id === prior.id),
      prior,
    )
    assert.deepEqual(
      after.issues.filter((i) => !i.closed).map((i) => [i.id, i.kind, i.result]),
      [[issue, 'review', revised]],
    )
    assert.equal(after.tasks[0].status, 'blocked')
    assert.equal(after.tasks[0].result, revised)
    assert.deepEqual(replies(after), received)
    assert.equal(after.tasks[0].attempts[1].recoveredItem, received[0])
    const reads = ['thread/read', 'thread/turns/list', 'thread/items/list']
    assert.ok(rpc.mock.calls.every((call) => reads.includes(call.arguments[0])))
    assert.equal(after.usage.roots['task:' + task].total, 2)
    assert.equal(starts.length, 2)
    assert.equal(requests.length, 2)
  },
)
