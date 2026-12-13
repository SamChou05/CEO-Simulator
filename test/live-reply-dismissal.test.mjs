import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

async function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Release', '/fixture', 'main')
  seed.workers = ['A', 'B', 'C', 'D'].map((name) => ({ id: name, name, codex: name, chat: [] }))
  db.save(seed)
  const starts = []
  const interrupts = []
  const checkout = { branch: 'main', dirty: false }
  let c, gate
  function restart() {
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method, params) {
        if (method === 'thread/name/set') return {}
        if (method === 'turn/interrupt') {
          interrupts.push(params)
          return {}
        }
        assert.equal(method, 'turn/start')
        starts.push(params)
        return { turn: { id: id() } }
      },
    })
    c = new Coordinator(db, client, undefined, {
      observeCheckout() {
        const pending = gate
        gate = undefined
        return pending?.promise ?? checkout
      },
    })
    c.bind = async () => {}
    client.emit('ready')
  }
  restart()
  const act = async (type, fields) => {
    const result = await c.action({ type, key: id(), project: seed.id, ...fields })
    await flush()
    return result
  }
  const task = await act('task', { worker: 'A', title: 'Publish guide' })
  const [p] = c.projects
  const [a] = p.workers
  const turn = a.run.turn
  const view = () => c.snapshot().projects[0]
  const saved = () => db.load()[0]
  const move = () => {
    const {
      workers,
      tasks: [row],
    } = view()
    return {
      key: id(),
      id: task,
      worker: 'C',
      expectedAssignmentVersion: row.assignmentVersion,
      expectedOwner: workers.find((w) => w.id === 'C').missionVersion,
      expectedWorker: 'A',
      expectedStatus: row.status,
      expectedTurnId: workers[0].run?.turn ?? null,
      ...(row.pendingReplyVersion && { expectedReplyDismissal: row.pendingReplyVersion }),
    }
  }
  const ask = async (to) => {
    const peer = p.workers.find((w) => w.id === to)
    const { message: replyTo } = c.agent(p, a, 'relay_send', {
      kind: 'question',
      to,
      text: 'PRIVATE_QUESTION_' + to,
    })
    await flush()
    assert.equal(p.messages.find((m) => m.id === replyTo).state, 'received')
    return async () => {
      const { message } = c.agent(p, peer, 'relay_send', {
        kind: 'message',
        to: 'A',
        replyTo,
        text: 'PRIVATE_ANSWER_' + to,
      })
      await c.finish(p, peer, { id: peer.run.turn, status: 'completed' })
      await flush()
      const reply = saved().messages.find((m) => m.id === message)
      assert.deepEqual([reply.resume, reply.state, reply.dismissed], [task, 'sent', undefined])
    }
  }
  const interrupt = async (duringCheckout) => {
    const hold = duringCheckout && (gate = Promise.withResolvers())
    const done = c.finish(p, a, { id: turn, status: 'interrupted' })
    if (hold) {
      assert.equal(gate, undefined)
      await duringCheckout()
      hold.resolve(checkout)
    }
    await done
    await flush()
  }
  const moved = (count) => {
    const {
      tasks: [row],
      messages,
    } = saved()
    assert.equal(row.worker, 'C')
    assert.deepEqual(
      row.attempts.map((x) => x.worker),
      ['A', 'C'],
    )
    assert.deepEqual(
      messages.filter((m) => m.resume === task).map((m) => m.dismissed),
      Array(count).fill(true),
    )
    assert.deepEqual(interrupts, [{ threadId: 'A', turnId: turn }])
    const received = starts.filter((s) => s.threadId === 'C')
    assert.equal(received.length, 1)
    assert.doesNotMatch(JSON.stringify(received), /PRIVATE_/)
  }
  return {
    act,
    async finishReply(reply) {
      const [project] = c.projects
      const [worker] = project.workers
      assert.equal(worker.run.task, task)
      assert.equal(worker.run.delivery, reply)
      c.agent(project, worker, 'relay_ack', { id: reply, result: 'Integrated' })
      await c.finish(project, worker, { id: worker.run.turn, status: 'completed' })
      await flush()
    },
    ask,
    interrupt,
    move,
    moved,
    view,
    restart,
    saved,
    interrupts,
    starts,
    reassign: (request) => act('reassign', request),
  }
}

test('a live move requires review before interruption and dismisses the unchanged answer only on confirmation', async (t) => {
  const f = await fixture(t)
  const answer = await f.ask('B')
  await answer()
  const request = f.move()
  assert.match(request.expectedReplyDismissal, /^[0-9a-f]{64}$/)
  for (const field of ['expectedReplyDismissal', 'expectedOwner', 'expectedAssignmentVersion']) {
    const incomplete = { ...request }
    delete incomplete[field]
    await assert.rejects(f.reassign(incomplete))
  }
  await assert.rejects(f.reassign({ ...request, expectedReplyDismissal: '0'.repeat(64) }), /pending replies/)
  assert.equal(f.interrupts.length, 0)
  await f.reassign(request)
  assert.equal(f.saved().messages[0].dismissed, undefined)
  assert.equal(f.saved().tasks[0].worker, 'A')
  await f.interrupt()
  await f.reassign(request)
  f.moved(1)
})

for (const stage of ['stopping', 'final checkout read']) {
  test('a new reply during ' + stage + ' keeps the interrupted task on A until fresh review', async (t) => {
    const f = await fixture(t)
    const late = await f.ask('B')
    const changed = stage === 'final checkout read'
    if (changed) {
      const early = await f.ask('D')
      await early()
    }
    const request = f.move()
    if (changed) assert.match(request.expectedReplyDismissal, /^[0-9a-f]{64}$/)
    else assert.equal(request.expectedReplyDismissal, undefined)
    await f.reassign(request)
    if (changed) await f.interrupt(late)
    else {
      await late()
      await f.interrupt()
    }
    const {
      tasks: [row],
      messages,
      issues,
    } = f.saved()
    assert.deepEqual([row.worker, row.status, row.attempts[0].status], ['A', 'interrupted', 'interrupted'])
    assert.ok(issues.some((i) => !i.closed && i.task === row.id && i.kind === 'interrupted'))
    const replies = messages.filter((m) => m.resume === row.id)
    assert.equal(replies.length, changed ? 2 : 1)
    assert.ok(replies.every((m) => m.state === 'sent' && !m.dismissed && !m.failed))
    f.restart()
    await f.reassign(request)
    assert.ok(!f.starts.some((s) => s.threadId === 'C'))
    const retry = f.move()
    assert.match(retry.expectedReplyDismissal, /^[0-9a-f]{64}$/)
    assert.notEqual(retry.expectedReplyDismissal, request.expectedReplyDismissal)
    const stale = { ...retry }
    if (changed) stale.expectedReplyDismissal = request.expectedReplyDismissal
    else delete stale.expectedReplyDismissal
    await assert.rejects(f.reassign(stale), /pending replies/)
    await f.reassign(retry)
    await f.reassign(retry)
    f.moved(replies.length)
  })
}

async function plainInterrupt(t, duringCheckout) {
  const f = await fixture(t)
  const answer = await f.ask('B')
  if (!duringCheckout) await answer()
  const before = f.move()
  await f.act('interrupt', { worker: 'A', expectedTurnId: before.expectedTurnId })
  await f.interrupt(duringCheckout ? answer : undefined)
  const held = () => {
    const {
      tasks: [task],
      messages,
    } = f.saved()
    assert.deepEqual([task.id, task.worker, task.status], [before.id, 'A', 'interrupted'])
    assert.deepEqual(
      f.starts.map((s) => s.threadId),
      ['A', 'B'],
    )
    const [reply, question] = messages
    assert.equal(messages.length, 2)
    assert.equal(question.state, 'acted')
    assert.deepEqual(
      [reply.resume, reply.replyTo, reply.to, reply.state, reply.text],
      [task.id, question.id, 'A', 'sent', 'PRIVATE_ANSWER_B'],
    )
    assert.ok(!reply.dismissed && !reply.failed && !reply.attempt && !reply.receivedAt)
    assert.equal(reply.dismissReason, undefined)
    return reply.id
  }
  const reply = held()
  f.restart()
  await flush()
  assert.equal(held(), reply)
  return { f, before, reply }
}

test('plain Interrupt holds a reply arriving during checkout until explicit Resume after restart', async (t) => {
  const { f, before, reply } = await plainInterrupt(t, true)
  const retry = { key: id(), id: before.id }
  await f.act('resume', retry)
  await f.act('resume', retry)
  const resumed = f.starts[2]
  assert.equal(resumed.threadId, 'A')
  assert.ok(resumed.input[0].text.includes(reply))
  assert.equal(resumed.input[0].text.split('PRIVATE_ANSWER_B').length - 1, 1)
  assert.equal(f.saved().messages[0].state, 'received')
  await f.finishReply(reply)
  f.restart()
  await flush()
  await f.act('resume', retry)
  assert.deepEqual(
    f.starts.map((s) => s.threadId),
    ['A', 'B', 'A'],
  )
  assert.equal(f.saved().messages[0].state, 'acted')
  assert.equal(f.saved().tasks[0].status, 'completed')
})

test('plain Interrupt cannot bypass fresh dismissal review for a pending reply on Reassign', async (t) => {
  const { f, before } = await plainInterrupt(t, false)
  const request = f.move()
  assert.ok(before.expectedReplyDismissal)
  assert.match(request.expectedReplyDismissal, /^[0-9a-f]{64}$/)
  assert.notEqual(request.expectedReplyDismissal, before.expectedReplyDismissal)
  const missing = { ...request }
  delete missing.expectedReplyDismissal
  await assert.rejects(f.reassign(missing), /pending replies/)
  await assert.rejects(
    f.reassign({ ...request, expectedReplyDismissal: before.expectedReplyDismissal }),
    /pending replies/,
  )
  assert.ok(!f.saved().messages[0].dismissed)
  assert.equal(f.starts.length, 2)
  await f.reassign(request)
  await f.reassign(request)
  f.moved(1)
})

for (const [type, outcome] of [
  ['reassign', 'reassigned'],
  ['cancel', 'cancelled'],
  ['interrupt', 'interrupted'],
]) {
  test(
    'live ' + type + ' records why each peer delivery was retired only after stop confirmation',
    async (t) => {
      const f = await fixture(t)
      const answer = await f.ask('B')
      await f.ask('D')
      await answer()
      const move = f.move()
      const before = f.saved().messages
      const reply = before.find((m) => m.resume === move.id)
      const question = before.find((m) => m.kind === 'question' && m.to === 'D')
      assert.equal(question.state, 'received')
      if (type === 'reassign') await f.reassign(move)
      else await f.act(type, { worker: 'A', id: move.id, expectedTurnId: move.expectedTurnId })
      assert.deepEqual(f.saved().messages, before)
      await f.interrupt()
      const saved = f.saved().messages
      for (const original of [question, reply]) {
        const record = saved.find((m) => m.id === original.id)
        if (type === 'interrupt' && original === reply) {
          assert.deepEqual(record, original)
        } else {
          assert.equal(record.dismissed, true)
          assert.equal(record.dismissReason, 'The original task was ' + outcome + '.')
        }
      }
      f.restart()
      await flush()
      const restored = f.view().messages
      for (const record of saved) {
        const current = restored.find((m) => m.id === record.id)
        assert.equal(current.dismissReason, record.dismissReason)
        assert.equal(current.dismissed, record.dismissed)
      }
    },
  )
}
