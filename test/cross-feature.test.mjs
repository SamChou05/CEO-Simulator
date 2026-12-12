import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

// Drive actual coordinator actions and inbound Codex packets. Only the transport
// and the immutable, unchanged checkout observations are synthetic.
async function workspace(t, limits = {}) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const calls = []
  let coordinator, client, project
  const restart = () => {
    client = new EventEmitter()
    client.online = client.signedIn = true
    client.rpc = async (method, params) => {
      calls.push({ method, params })
      if (method === 'thread/start' || method === 'thread/resume')
        return { thread: { id: params.threadId || id() } }
      if (method === 'turn/start') return { turn: { id: id() } }
      return {}
    }
    coordinator = new Coordinator(store, client, undefined, {
      observeCheckout: () => ({ branch: 'fixture', revision: 'a'.repeat(40), dirty: false }),
    })
    client.emit('ready')
  }
  restart()
  project = await coordinator.action({ type: 'open', key: id(), cwd: temporaryRepository(t) })
  const act = (type, args = {}) => coordinator.action({ type, project, key: id(), ...args })
  const snapshot = () => coordinator.snapshot().projects.find((p) => p.id === project)
  const step = (key) => snapshot().tasks.find((x) => x.step === key)
  const worker = (key) => snapshot().workers.find((w) => w.id === key)
  const starts = () => calls.filter((c) => c.method === 'turn/start').map((c) => c.params)
  const add = (name, lead = false) => act('worker', { name, role: name, lead })
  const launch = (steps, missionId = 'session') =>
    act('launchMission', { missionId, goal: 'Secure sessions', steps })
  const send = (key, method, params) => {
    const w = worker(key)
    assert.ok(w?.run?.turn, 'No running turn for ' + w?.name)
    const packet = { method, params: { threadId: w.codex, turnId: w.run.turn, ...params } }
    client.emit('event', packet)
    return packet
  }
  const finish = async (key) => {
    const packet = send(key, 'turn/completed', { turn: { id: worker(key).run.turn, status: 'completed' } })
    client.emit('event', packet)
    await flush()
  }
  const tool = (key, name, args, callId = id()) => {
    const w = worker(key)
    let reply
    client.answer = (_, result) => {
      reply = result
    }
    client.emit('request', {
      id: id(),
      method: 'item/tool/call',
      params: { threadId: w.codex, turnId: w.run.turn, tool: name, arguments: args, callId },
    })
    assert.equal(reply?.success, true, JSON.stringify(reply))
    return JSON.parse(reply.contentItems[0].text)
  }
  await act('usageLimits', { concurrent: 1, turns: 1, peer: 0, ...limits })
  return {
    act,
    snapshot,
    worker,
    step,
    starts,
    add,
    launch,
    send,
    finish,
    tool,
    restart,
    get client() {
      return client
    },
  }
}
const step = (id, worker, deps = [], codeDeps = []) => ({
  id,
  worker,
  title: 'Work on ' + id,
  deps,
  codeDeps,
})

test('one mission slot survives retries and code rechecks without charging blocked work', async (t) => {
  const f = await workspace(t)
  const api = await f.add('API'),
    qa = await f.add('QA'),
    docs = await f.add('Docs')
  const steps = [step('api', api), step('qa', qa, ['api'], ['api']), step('docs', docs)]
  await Promise.all([f.launch(steps), f.launch(steps)])
  await flush()
  assert.equal(f.snapshot().missions.length, 1)
  assert.equal(f.snapshot().tasks.length, 3)
  assert.equal(f.starts().length, 1)
  assert.match(JSON.stringify(f.starts()[0].additionalContext), /Secure sessions/)
  assert.equal(f.step('qa').status, 'waiting')
  assert.equal(f.snapshot().usage.waits[0].worker, docs)
  assert.equal(f.snapshot().usage.waits[0].kind, 'capacity')
  assert.equal(f.snapshot().issues.length, 0)
  await f.finish(api)
  assert.match(f.step('qa').waitReason, /new commit/)
  assert.equal(f.worker(docs).run.task, f.step('docs').id)
  const recheck = { task: f.step('qa').id, key: id() }
  await Promise.all([f.act('recheck', recheck), f.act('recheck', recheck)])
  assert.equal(f.snapshot().usage.waits[0].worker, qa)
  assert.equal(f.snapshot().usage.waits[0].kind, 'capacity')
  await f.finish(docs)
  await f.act('recheck', { task: f.step('qa').id })
  await flush()
  assert.match(f.step('qa').waitReason, /new commit/)
  assert.equal(f.step('qa').attempts, undefined)
  assert.equal(f.snapshot().usage.workers.find((x) => x.worker === qa).turns, 0)
  assert.equal(f.snapshot().usage.roots.length, 2)
  assert.equal(f.starts().length, 2)
  f.restart()
  await f.launch(steps)
  await flush()
  assert.equal(f.snapshot().tasks.length, 3)
  assert.equal(f.starts().length, 2)
  const task = f.step('qa')
  // The developer explicitly changes this prerequisite to report-only.
  await f.act('editTask', { id: task.id, worker: qa, title: task.title, deps: task.deps, codeDeps: [] })
  await flush()
  await f.act('recheck', recheck)
  await f.finish(qa)
  assert.equal(f.starts().length, 3)
  assert.equal(f.step('qa').attempts.length, 1)
  assert.ok(f.snapshot().tasks.every((x) => x.status === 'completed'))
  assert.deepEqual(f.snapshot().usage.waits, [])
  assert.equal(f.snapshot().usage.roots.length, 3)
})

test('peer cap holds the reply to a mission step until one durable renewal', async (t) => {
  const f = await workspace(t, { turns: 0, peer: 1 })
  const author = await f.add('Frontend'),
    peer = await f.add('API')
  const plan = [step('sign-in', author)]
  await f.launch(plan)
  await flush()
  const assignment = f.step('sign-in').id
  const args = { kind: 'question', to: 'API', text: 'Which endpoint?' }
  const call = id()
  const { message } = f.tool(author, 'relay_send', args, call)
  assert.equal(f.tool(author, 'relay_send', args, call).message, message)
  assert.equal(f.snapshot().messages.length, 1)
  assert.equal(f.snapshot().messages[0].state, 'sent')
  assert.equal(f.snapshot().usage.waits[0].kind, 'capacity')
  await f.finish(author)
  assert.equal(f.snapshot().messages[0].state, 'received')
  assert.equal(f.worker(peer).run.delivery, message)
  const answer = f.tool(peer, 'relay_send', {
    kind: 'message',
    to: 'Frontend',
    replyTo: message,
    text: '/session',
  })
  await f.finish(peer)
  assert.equal(f.starts().length, 2)
  assert.equal(f.snapshot().messages[0].state, 'sent')
  assert.equal(f.snapshot().messages[1].state, 'acted')
  const hold = f.snapshot().usage.waits[0]
  assert.equal(hold.kind, 'peer')
  assert.equal(hold.task, assignment)
  assert.equal(hold.message, answer.message)
  assert.equal(hold.root, 'task:' + assignment)
  assert.equal(f.snapshot().issues.filter((x) => x.kind === 'budget').length, 1)
  f.restart()
  await f.launch(plan)
  assert.equal(f.snapshot().usage.roots.length, 1)
  assert.equal(f.snapshot().usage.roots[0].total, 2)
  assert.equal(f.snapshot().issues.filter((x) => x.kind === 'budget').length, 1)
  const renewal = { root: hold.root, total: 2, key: id() }
  await assert.rejects(f.act('usageRenew', { root: hold.root, total: 1 }), /budget has changed/)
  await Promise.all([f.act('usageRenew', renewal), f.act('usageRenew', renewal)])
  await flush()
  assert.equal(f.worker(author).run.task, assignment)
  assert.equal(f.worker(author).run.delivery, answer.message)
  assert.equal(f.starts().length, 3)
  assert.match(JSON.stringify(f.starts()[2].input), /\/session/)
  assert.equal(f.snapshot().messages[0].state, 'received')
  await f.finish(author)
  await f.act('usageRenew', renewal)
  assert.equal(f.step('sign-in').status, 'completed')
  assert.equal(f.snapshot().usage.roots[0].total, 3)
  assert.equal(f.snapshot().usage.roots[0].peer, 1)
  assert.deepEqual(f.snapshot().usage.waits, [])
  assert.equal(f.snapshot().issues.length, 0)
  assert.equal(f.starts().length, 3)
})

test('a lost turn/start response spends its allowance and the next mission step gets the freed slot', async (t) => {
  const f = await workspace(t)
  const a = await f.add('API'),
    b = await f.add('Docs')
  const rpc = f.client.rpc
  let drop = true
  f.client.rpc = async (method, params) => {
    const result = await rpc(method, params)
    if (method === 'turn/start' && drop) {
      drop = false
      throw new Error('Lost turn confirmation')
    }
    return result
  }
  await f.launch([step('api', a), step('docs', b)])
  await flush()
  const lost = f.step('api')
  assert.equal(lost.status, 'failed')
  assert.equal(lost.attempts[0].turn, undefined)
  assert.equal(lost.attempts[0].id, f.starts()[0].clientUserMessageId)
  assert.equal(f.worker(b).run.task, f.step('docs').id)
  await f.finish(b)
  const retry = { id: f.snapshot().issues[0].id, answer: 'Resume', key: id() }
  await f.act('resolve', retry)
  await f.act('resolve', retry)
  await flush()
  assert.equal(f.starts().length, 2)
  assert.equal(f.snapshot().usage.waits[0].kind, 'turns')
  f.restart()
  await f.act('resolve', retry)
  await f.act('usageRenew', { root: 'task:' + lost.id, total: 1 })
  await flush()
  assert.equal(f.starts().length, 3)
  const token = f.send(a, 'thread/tokenUsage/updated', {
    tokenUsage: { total: { totalTokens: 15 }, last: { totalTokens: 15 } },
  })
  f.client.emit('event', token)
  await f.finish(a)
  f.client.emit('event', token)
  const meter = f.snapshot().usage.workers.find((x) => x.worker === a)
  assert.equal(meter.turns, 2)
  assert.equal(meter.tokens, 15)
  assert.equal(meter.partial, true)
  assert.deepEqual(
    f.step('api').attempts.map((x) => x.status),
    ['failed', 'completed'],
  )
  assert.equal(new Set(f.starts().map((x) => x.clientUserMessageId)).size, 3)
  assert.equal(f.starts().length, 3)
})

test('two delegated children share the mission step allowance through parallel binding and lead review', async (t) => {
  const f = await workspace(t, { concurrent: 3, turns: 2 })
  const lead = await f.add('Lead', true)
  const api = await f.add('API')
  const qa = await f.add('QA')
  await f.launch([step('plan', lead)])
  await flush()
  const parent = f.step('plan').id
  const delegate = (to) =>
    f.tool(lead, 'relay_delegate', {
      to,
      goal: 'Inspect ' + to,
      context: 'Existing interface',
      expected: 'Findings',
    }).task
  const first = delegate('API')
  const second = delegate('QA')
  // API has reserved the last allowed turn but has not completed its binding.
  assert.equal(f.snapshot().usage.waits[0].kind, 'capacity')
  assert.equal(f.snapshot().usage.waits[0].task, second)
  await flush()
  assert.equal(f.worker(api).run.task, first)
  assert.equal(f.starts().length, 2)
  assert.equal(f.snapshot().usage.waits[0].kind, 'turns')
  await f.finish(lead)
  await f.finish(api)
  assert.equal(f.step('plan').status, 'waiting')
  assert.equal(f.snapshot().usage.roots.length, 1)
  const { root, total } = f.snapshot().usage.roots[0]
  assert.equal(root, 'task:' + parent)
  assert.equal(total, 2)
  assert.equal(f.snapshot().issues.filter((i) => i.kind === 'budget').length, 1)
  await f.act('usageRenew', { root, total })
  await flush()
  assert.equal(f.worker(qa).run.task, second)
  await f.finish(qa)
  assert.equal(f.worker(lead).run.task, parent)
  await f.finish(lead)
  assert.equal(f.snapshot().usage.roots[0].total, 4)
  assert.equal(f.snapshot().usage.roots[0].turns, 2)
  assert.equal(f.snapshot().usage.roots.length, 1)
  assert.equal(f.starts().length, 4)
  assert.equal(f.step('plan').attempts.length, 2)
  assert.ok(f.snapshot().tasks.every((t) => t.status === 'completed'))
})

function holdNewBindings(f) {
  const rpc = f.client.rpc
  const gate = Promise.withResolvers()
  f.client.rpc = async (method, params) => {
    const result = await rpc(method, params)
    if (method === 'thread/start') await gate.promise
    return result
  }
  return gate.resolve
}

for (const paused of [true, false]) {
  test(
    'lowering concurrency during two mission bindings ' +
      (paused ? 'and pausing preserves both queued steps' : 'starts just one turn'),
    async (t) => {
      const f = await workspace(t, { concurrent: 2 })
      const a = await f.add('API'),
        b = await f.add('Docs')
      const release = holdNewBindings(f)
      await f.launch([step('api', a), step('docs', b)])
      assert.equal(f.snapshot().usage.workers.filter((w) => w.active).length, 2)
      await f.act('usageLimits', {
        expectedRevision: f.snapshot().usage.limitRevision,
        concurrent: 1,
        turns: 1,
        peer: 0,
      })
      if (paused) await f.act('pause', { paused: true })
      release()
      await flush()
      if (paused) {
        assert.equal(f.starts().length, 0)
        assert.equal(f.snapshot().usage.roots.length, 0)
        assert.ok(f.snapshot().tasks.every((t) => t.status === 'queued' && !t.attempts))
        await f.act('pause', { paused: false })
        await flush()
      }
      assert.equal(f.starts().length, 1)
      assert.equal(f.snapshot().usage.waits[0].kind, 'capacity')
      const running = f.snapshot().workers.find((w) => w.run?.turn)
      await f.finish(running.id)
      await f.finish(running.id === a ? b : a)
      assert.equal(f.starts().length, 2)
      assert.equal(f.snapshot().usage.roots.length, 2)
      assert.ok(f.snapshot().tasks.every((t) => t.status === 'completed' && t.attempts.length === 1))
    },
  )
}

test('a lead cannot exceed a reduced turn allowance during delegated binding', async (t) => {
  const f = await workspace(t, { concurrent: 2, turns: 3 })
  const lead = await f.add('Lead', true),
    web = await f.add('Web')
  await f.launch([step('plan', lead)])
  await flush()
  const release = holdNewBindings(f)
  const { task } = f.tool(lead, 'relay_delegate', {
    to: 'Web',
    goal: 'Review UI',
    context: 'Sign-in',
    expected: 'Review',
  })
  await f.act('usageLimits', {
    expectedRevision: f.snapshot().usage.limitRevision,
    concurrent: 2,
    turns: 1,
    peer: 0,
  })
  release()
  await flush()
  await f.finish(lead)
  assert.equal(f.starts().length, 1)
  assert.equal(f.snapshot().usage.waits[0].kind, 'turns')
  assert.equal(f.snapshot().usage.waits[0].task, task)
  assert.equal(f.snapshot().usage.roots[0].total, 1)
  await f.act('usageLimits', {
    expectedRevision: f.snapshot().usage.limitRevision,
    concurrent: 2,
    turns: 3,
    peer: 0,
  })
  await flush()
  await f.finish(web)
  await f.finish(lead)
  assert.equal(f.starts().length, 3)
})

test('cancelling a step retires its budget-held peer reply across restart and allowance changes', async (t) => {
  const f = await workspace(t, { turns: 0, peer: 1 })
  const author = await f.add('Frontend'),
    peer = await f.add('API')
  await f.launch([step('page', author)])
  await flush()
  const { message } = f.tool(author, 'relay_send', { kind: 'question', to: 'API', text: 'Route?' })
  await f.finish(author)
  f.tool(peer, 'relay_send', { kind: 'message', to: 'Frontend', replyTo: message, text: '/login' })
  await f.finish(peer)
  const { root } = f.snapshot().usage.waits[0]
  await f.act('cancel', { id: f.step('page').id, queuedOnly: true, worker: author })
  f.restart()
  assert.equal(f.snapshot().usage.waits.length, 0)
  assert.equal(f.snapshot().issues.length, 0)
  assert.equal(f.snapshot().messages[0].dismissed, true)
  assert.equal(f.snapshot().messages[1].result, '/login')
  await assert.rejects(f.act('usageRenew', { root, total: 2 }), /budget has changed/)
  await f.act('usageLimits', {
    expectedRevision: f.snapshot().usage.limitRevision,
    concurrent: 1,
    turns: 0,
    peer: 0,
  })
  await flush()
  assert.equal(f.starts().length, 2)
  assert.equal(f.step('page').status, 'cancelled')
})

test('a paused or dismissed peer question cannot consume its reserved turn during binding', async (t) => {
  const f = await workspace(t, { turns: 0 })
  const author = await f.add('Frontend')
  await f.add('API')
  await f.launch([step('page', author)])
  await flush()
  const release = holdNewBindings(f)
  f.tool(author, 'relay_send', { kind: 'question', to: 'API', text: 'Route?' })
  await f.finish(author)
  assert.ok(f.snapshot().messages[0].attempt)
  await f.act('pause', { paused: true })
  release()
  await flush()
  assert.equal(f.starts().length, 1)
  assert.equal(f.snapshot().messages[0].attempt, undefined)
  assert.equal(f.snapshot().messages[0].state, 'sent')
  await f.act('cancel', { id: f.step('page').id })
  await f.act('pause', { paused: false })
  await flush()
  assert.equal(f.snapshot().messages[0].dismissed, true)
  assert.equal(f.snapshot().usage.roots[0].total, 1)
  assert.equal(f.starts().length, 1)
})
