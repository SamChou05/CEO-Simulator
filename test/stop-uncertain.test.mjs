import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

// Use the production JSON-RPC timer without a subprocess or a real provider.
async function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Stops', '/fixture', 'main')
  seed.workers = ['Lead', 'Peer', 'Builder'].map((name) => ({
    id: name,
    codex: name,
    name,
    lead: name === 'Lead',
    chat: [],
  }))
  db.save(seed)
  const starts = [],
    packets = [],
    reads = []
  const client = Object.assign(new Codex(), { online: true, signedIn: true })
  client.send = (packet) => packets.push(packet)
  client.rpc = async (method, params) => {
    if (method === 'turn/start') {
      starts.push(params.threadId)
      return { turn: { id: id() } }
    }
    if (method === 'turn/interrupt') {
      if (client.interrupt) return client.interrupt(params)
      return Codex.prototype.rpc.call(client, method, params)
    }
    if (method === 'thread/name/set') return {}
    reads.push({ method, params })
    return client.read?.(method, params)
  }
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async () => {}
  const act = async (type, args) => {
    const result = await c.action({ project: seed.id, type, key: id(), ...args })
    await flush()
    return result
  }
  const limit = (concurrent) =>
    act('usageLimits', {
      concurrent,
      turns: 0,
      peer: 0,
      expectedRevision: c.snapshot().projects[0].usage.limitRevision,
    })
  await limit(1)
  const task = await act('task', { title: 'Coordinate', worker: 'Lead' })
  const view = () => c.snapshot().projects[0]
  const turn = view().workers[0].run.turn
  const stop = (type = 'cancel') =>
    act(type, { id: task, worker: type === 'reassign' ? 'Builder' : 'Lead', expectedTurnId: turn })
  const expire = async (type) => {
    const stopping = assert.rejects(stop(type), /confirm|timed out/i)
    await flush()
    t.mock.timers.tick(45000)
    await stopping
    await flush()
  }
  const tool = async (tool, args) => {
    const request = id()
    client.emit('request', {
      method: 'item/tool/call',
      id: request,
      params: { threadId: 'Lead', turnId: turn, tool, arguments: args, callId: id() },
    })
    await flush()
    return packets.find((p) => p.id === request)
  }
  const ask = () => tool('relay_send', { kind: 'question', to: 'Peer', text: 'Which format?' })
  const delegate = () =>
    tool('relay_delegate', { to: 'Builder', goal: 'Test', expected: 'Report', context: 'Review API' })
  const finish = async (status) => {
    client.emit('event', {
      method: 'turn/completed',
      params: { threadId: 'Lead', turn: { id: turn, status } },
    })
    await flush()
  }
  const issue = () => view().issues.find((i) => !i.closed && i.kind === 'stop')
  const resolve = (answer, expectedTurnId = turn) =>
    act('resolve', {
      id: issue()?.id,
      expectedTurnId,
      expectedStopRevision: issue()?.stopRevision ?? 0,
      answer,
    })
  return {
    act,
    db,
    starts,
    packets,
    reads,
    client,
    limit,
    task,
    view,
    turn,
    stop,
    expire,
    ask,
    delegate,
    finish,
    issue,
    resolve,
  }
}

test('real RPC timeout cannot restore delegation authority or dispatch a queued question', async (t) => {
  const f = await fixture(t)
  await f.ask()
  await f.expire()
  const late = await f.delegate()
  await f.limit(3)
  assert.deepEqual(f.starts, ['Lead'])
  assert.match(late.error.message, /stopping/)
  assert.equal(f.view().tasks.length, 1)
  assert.equal(f.view().workers[0].run.stop, 'cancel')
  assert.equal(f.issue().turn, f.turn)
  assert.equal(f.view().usage.roots[0].total, 1)
  await f.finish('interrupted')
  assert.equal(f.view().tasks[0].status, 'cancelled')
  assert.equal(f.view().messages[0].dismissed, true)
  assert.equal(f.issue(), undefined)
  assert.deepEqual(f.starts, ['Lead'])
})

const retry = 'Retry interrupt'
const detach = 'Detach for review'
function history(f, status, prior = f.turn) {
  f.client.read = (method) =>
    method === 'thread/read'
      ? {
          thread: {
            id: 'Lead',
            cwd: '/fixture',
            status: { type: status === 'inProgress' ? 'active' : 'idle' },
          },
        }
      : { data: [{ id: prior, status }] }
}

test('a retry supersedes another tab’s detach consent even if it missed every update', async (t) => {
  const f = await fixture(t)
  await f.ask()
  await f.expire()
  const stale = { id: f.issue().id, expectedTurnId: f.turn, expectedStopRevision: 0, answer: detach }
  history(f, 'inProgress')
  f.client.interrupt = () => ({})
  await f.resolve(retry)
  f.client.read = () => {
    throw new Error('History unavailable')
  }
  const reads = f.reads.length
  await assert.rejects(f.act('resolve', stale), /stop review changed/)
  assert.equal(f.reads.length, reads)
  assert.equal(f.issue().id, stale.id)
  assert.equal(f.view().workers[0].run.turn, f.turn)
  await f.resolve(detach)
  assert.deepEqual(f.view().issues[0].stop.questions, [f.view().messages[0].id])
  assert.deepEqual(f.starts, ['Lead'])
})

test('a late interruption after a move never launches the destination, including after retry', async (t) => {
  const f = await fixture(t)
  await f.expire('reassign')
  const calls = []
  f.client.interrupt = (params) => calls.push(params)
  history(f, 'inProgress')
  await assert.rejects(f.resolve(retry, 'other'), /current/)
  await assert.rejects(f.resolve(detach), /active thread/)
  await assert.rejects(f.resolve('Resume'), /unconfirmed stop/)
  assert.equal(calls.length, 0)
  await f.resolve(retry)
  assert.deepEqual(calls, [{ threadId: 'Lead', turnId: f.turn }])
  assert.equal(f.issue().turn, f.turn)
  await f.finish('interrupted')
  assert.deepEqual(f.starts, ['Lead'])
  assert.equal(f.view().tasks[0].worker, 'Lead')
  assert.equal(f.view().tasks[0].status, 'interrupted')
  assert.equal(f.issue(), undefined)
  assert.match(f.view().issues.find((i) => !i.closed).reason, /reassignment.*confirmed/)
})

test('a late completion holding a peer question cannot start another charged turn', async (t) => {
  const f = await fixture(t)
  await f.ask()
  await f.expire()
  await f.finish('completed')
  assert.deepEqual(f.starts, ['Lead'])
  const [i] = f.view().issues
  assert.equal(i.kind, 'interrupted')
  assert.equal(i.stop.questions[0], f.view().messages[0].id)
  assert.match(i.reason, /Codex finished/)
})

test('a definite rejection releases the original turn, even with the same text as a timeout', async (t) => {
  const f = await fixture(t)
  await f.ask()
  f.client.interrupt = () => {
    throw new Error('Codex did not confirm turn/interrupt. Check the conversation before retrying.')
  }
  await assert.rejects(f.stop(), /confirm/)
  await f.limit(2)
  assert.deepEqual(f.starts, ['Lead', 'Peer'])
  assert.equal(f.issue(), undefined)
  assert.equal(f.view().workers[0].run.stop, undefined)
})

test('committed independent children still run but a new delegation is refused while stopping', async (t) => {
  const f = await fixture(t)
  assert.equal((await f.delegate()).result.success, true)
  const stopped = assert.rejects(f.stop(), /confirm/)
  await flush()
  assert.match((await f.delegate()).error.message, /stopping/)
  await f.limit(2)
  assert.deepEqual(f.starts, ['Lead', 'Builder'])
  t.mock.timers.tick(45000)
  await stopped
  await f.finish('interrupted')
  assert.equal(f.view().tasks[0].status, 'cancelled')
  assert.equal(f.view().tasks[1].status, 'working')
})

test('unresponsive remote still allows explicit review, holding the original thread until a separate decision', async (t) => {
  const f = await fixture(t)
  const next = await f.act('chat', { worker: 'Peer', text: 'Separate work' })
  await f.act('task', { worker: 'Lead', title: 'Next assignment' })
  await f.expire()
  f.client.read = () => new Promise(() => {})
  const detached = f.resolve(detach)
  await flush()
  t.mock.timers.tick(3000)
  await detached
  await f.limit(3)
  assert.equal(f.issue(), undefined)
  assert.deepEqual(f.starts, ['Lead', 'Peer'])
  assert.equal(f.view().workers[1].run.task, next)
  const [review] = f.view().issues
  assert.match(review.reason, /may still be active/)
  assert.equal(review.kind, 'interrupted')
  await f.finish('completed')
  assert.deepEqual(f.starts, ['Lead', 'Peer'])
  const dismiss = f.act('resolve', { id: review.id, answer: 'Dismiss' })
  await flush()
  assert.deepEqual(f.starts, ['Lead', 'Peer'])
  t.mock.timers.tick(3000)
  await dismiss
  assert.deepEqual(f.starts, ['Lead', 'Peer', 'Lead'])
})

test('exact terminal evidence sends no additional RPC or automatic retry', async (t) => {
  const f = await fixture(t)
  await f.expire('reassign')
  history(f, 'completed')
  await f.resolve(retry)
  assert.deepEqual(
    f.reads.map((r) => r.method),
    ['thread/read', 'thread/turns/list'],
  )
  assert.equal(f.reads[1].params.itemsView, 'notLoaded')
  assert.equal(f.packets.length, 1)
  assert.match(f.view().issues[0].reason, /Codex recorded this turn as completed/)
  assert.equal(f.view().issues[0].title, 'Review the previous turn')
  assert.deepEqual(f.starts, ['Lead'])
})

test('a rejected retry and unrelated history cannot release an uncertain stop', async (t) => {
  const f = await fixture(t)
  await f.expire()
  history(f, 'completed', 'different')
  await assert.rejects(f.resolve(retry), /verify/)
  assert.match(f.issue().reason, /verify/)
  assert.equal(f.packets.length, 1)
  history(f, 'inProgress')
  f.client.interrupt = () => {
    throw new Error('Rejected')
  }
  await assert.rejects(f.resolve(retry), /rejected/i)
  assert.match(f.issue().reason, /rejected/i)
  assert.equal(f.issue().turn, f.turn)
  assert.equal(f.view().workers[0].run.stop, 'cancel')
  assert.deepEqual(f.starts, ['Lead'])
})

test('a terminal event racing the status query cannot detach or interrupt a new turn', async (t) => {
  const f = await fixture(t)
  await f.act('task', { worker: 'Lead', title: 'Next assignment' })
  await f.expire()
  const result = Promise.withResolvers()
  f.client.read = () => result.promise
  const resolve = assert.rejects(f.resolve(retry), /turn changed/)
  await flush()
  await assert.rejects(f.resolve(detach), /already in progress/)
  await f.finish('interrupted')
  assert.deepEqual(f.starts, ['Lead', 'Lead'])
  result.resolve({})
  await resolve
  assert.equal(f.packets.length, 1)
  assert.equal(f.view().workers[0].run.stop, undefined)
})

test('active thread evidence survives a hung history query, then restart uses normal interrupted review', async (t) => {
  const f = await fixture(t)
  await f.ask()
  await f.expire()
  f.client.read = (method) =>
    method === 'thread/read'
      ? { thread: { id: 'Lead', cwd: '/fixture', status: { type: 'active' } } }
      : new Promise(() => {})
  const refused = assert.rejects(f.resolve(detach), /active thread/)
  await flush()
  t.mock.timers.tick(3000)
  await refused
  const c = new Coordinator(f.db, new Codex())
  const p = c.snapshot().projects[0]
  const open = p.issues.filter((i) => !i.closed)
  assert.equal(open.length, 1)
  assert.equal(open[0].kind, 'interrupted')
  assert.equal(open[0].stop.questions[0], p.messages[0].id)
  await assert.rejects(
    c.action({ project: p.id, type: 'resolve', key: id(), id: open[0].id, answer: 'Dismiss' }),
    /active thread/,
  )
  assert.deepEqual(f.starts, ['Lead'])
})

test('a late lead completion cannot auto-start a charged child review', async (t) => {
  const f = await fixture(t)
  await f.delegate()
  await f.expire()
  await f.finish('completed')
  assert.deepEqual(f.starts, ['Lead', 'Builder'])
  const turn = f.view().workers[2].run.turn
  f.client.emit('event', {
    method: 'turn/completed',
    params: { threadId: 'Builder', turn: { id: turn, status: 'completed' } },
  })
  await flush()
  assert.equal(f.view().tasks[0].status, 'interrupted')
  assert.deepEqual(f.view().tasks[0].deps, [f.view().tasks[1].id])
  assert.deepEqual(f.starts, ['Lead', 'Builder'])
  await f.act('resume', { id: f.task })
  assert.deepEqual(f.starts, ['Lead', 'Builder', 'Lead'])
  const call = id()
  f.client.emit('request', {
    method: 'item/tool/call',
    id: call,
    params: {
      threadId: 'Lead',
      turnId: f.view().workers[0].run.turn,
      tool: 'relay_delegate',
      arguments: { to: 'Peer', goal: 'Duplicate', expected: 'Result', context: 'More' },
      callId: id(),
    },
  })
  await flush()
  assert.equal(f.packets.find((p) => p.id === call).result.success, false)
  assert.equal(f.view().tasks.length, 2)
})

test('a second timeout updates the live issue while late successful work remains a result', async (t) => {
  const f = await fixture(t)
  await f.expire()
  history(f, 'inProgress')
  const attempt = assert.rejects(f.resolve(retry), /confirm the retry/)
  await flush()
  t.mock.timers.tick(45000)
  await attempt
  assert.match(f.issue().reason, /confirm the retry/)
  assert.equal(f.view().workers[0].run.checkingStop, undefined)
  await f.finish('completed')
  assert.equal(f.view().tasks[0].status, 'completed')
  assert.equal(f.issue(), undefined)
  assert.deepEqual(f.starts, ['Lead'])
})

test('active history must match the newest turn and original checkout before retry', async (t) => {
  const f = await fixture(t)
  await f.expire()
  f.client.read = (method) =>
    method === 'thread/read'
      ? { thread: { id: 'Lead', cwd: '/fixture', status: { type: 'active' } } }
      : {
          data: [
            { id: 'newer', status: 'inProgress' },
            { id: f.turn, status: 'inProgress' },
          ],
        }
  await assert.rejects(f.resolve(retry), /verify/)
  await assert.rejects(f.resolve(detach), /active thread/)
  f.client.read = () => ({ thread: { id: 'Lead', cwd: '/other', status: { type: 'idle' } } })
  await assert.rejects(f.resolve(retry), /changed/)
  assert.match(f.issue().reason, /changed/)
  assert.equal(f.packets.length, 1)
})

test('timeout review never answers permissions or makes them executable again', async (t) => {
  const f = await fixture(t)
  const request = id()
  f.client.emit('request', {
    method: 'item/commandExecution/requestApproval',
    id: request,
    params: { threadId: 'Lead', turnId: f.turn, command: 'Example' },
  })
  await flush()
  const permission = f.view().issues[0]
  await f.expire()
  const approve = () => f.act('resolve', { id: permission.id, answer: 'Allow once' })
  await assert.rejects(approve(), /no longer active/)
  await assert.rejects(f.resolve('Allow once'), /unconfirmed stop/)
  history(f, 'interrupted')
  await f.resolve(detach)
  await assert.rejects(approve(), /already resolved/)
  assert.ok(!f.packets.some((p) => p.id === request))
  assert.deepEqual(f.starts, ['Lead'])
})

test('a previously shared handoff stays independent of the sending turn', async (t) => {
  const f = await fixture(t)
  await f.act('message', { from: 'Lead', to: 'Peer', kind: 'handoff', text: 'Review the contract' })
  await f.expire()
  await f.limit(2)
  assert.equal(f.view().messages[0].state, 'received')
  await f.finish('interrupted')
  assert.deepEqual(f.starts, ['Lead', 'Peer'])
  assert.equal(f.view().workers[1].run.delivery, f.view().messages[0].id)
})

test('a message-only stop requires the recipient turn to stop before either inbox action', async (t) => {
  const f = await fixture(t)
  await f.limit(2)
  const message = await f.act('message', { to: 'Peer', kind: 'message', text: 'Review the contract' })
  const turn = f.view().workers[1].run.turn
  f.client.interrupt = () => {
    throw Object.assign(new Error('Timeout'), { code: 'CODEX_RPC_TIMEOUT' })
  }
  await assert.rejects(f.act('interrupt', { worker: 'Peer', expectedTurnId: turn }), /confirm the stop/)
  const stop = f.issue()
  assert.equal(stop.message, message)
  await f.resolve(detach, turn)
  const review = f.view().issues.find((i) => i.stop && i.message === message)
  assert.ok(review)
  let active = true
  f.client.read = (method, params) => {
    assert.equal(params.threadId, 'Peer')
    return method === 'thread/read'
      ? { thread: { id: 'Peer', cwd: '/fixture', status: { type: active ? 'active' : 'idle' } } }
      : { data: [{ id: turn, status: active ? 'inProgress' : 'interrupted' }] }
  }
  const resolve = (answer) => f.act('resolve', { id: review.id, answer })
  for (const answer of ['Dismiss', 'Resume']) await assert.rejects(resolve(answer), /active thread/)
  assert.deepEqual(f.starts, ['Lead', 'Peer'])
  active = false
  await resolve('Resume')
  assert.deepEqual(f.starts, ['Lead', 'Peer', 'Peer'])
})
