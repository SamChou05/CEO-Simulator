import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { questionSource } from '../server/message-source.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

// Use the actual provider event routes and reopen SQLite on restart. Only the
// checkout observations and transport are synthetic.
async function fixture(t, { imported = false, stopTimeout = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-dismiss-'))
  const path = join(dir, 'workspace.sqlite')
  const seed = makeProject('Questions', '/fixture', 'main')
  seed.workerLimit = 5
  seed.workers = ['A', 'B', 'C', 'D'].map((name) => ({
    id: name,
    name,
    codex: name,
    lead: name === 'A',
    chat: [],
  }))
  if (imported) seed.workers[0].imported = true
  const starts = []
  let db, c, client
  t.after(() => {
    db?.close()
    rmSync(dir, { recursive: true, force: true })
  })
  async function restart() {
    db?.close()
    db = new Store(path)
    if (!c) db.save(seed)
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      if (method === 'turn/interrupt' && stopTimeout)
        throw Object.assign(new Error('Timed out'), { code: 'CODEX_RPC_TIMEOUT' })
      if (method !== 'turn/start') return {}
      starts.push(params.threadId)
      return { turn: { id: id() } }
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {}
    client.emit('ready')
    await flush()
  }
  await restart()
  const view = () => c.snapshot().projects[0]
  const worker = (key) => view().workers.find((w) => w.id === key)
  const task = (key) => view().tasks.find((t) => t.id === key)
  const message = (key) => view().messages.find((m) => m.id === key)
  async function act(type, data) {
    const result = await c.action({ type, project: seed.id, key: id(), ...data })
    await flush()
    return result
  }
  async function tool(threadId, tool, args) {
    let result
    client.answer = (_, reply) => (result = reply)
    client.emit('request', {
      id: id(),
      method: 'item/tool/call',
      params: { threadId, turnId: worker(threadId).run.turn, tool, arguments: args, callId: id() },
    })
    await flush()
    assert.equal(result?.success, true, JSON.stringify(result))
    return JSON.parse(result.contentItems[0].text)
  }
  async function finish(threadId, status = 'completed', text = '') {
    const turnId = worker(threadId).run.turn
    if (text)
      client.emit('event', {
        method: 'item/completed',
        params: { threadId, turnId, item: { type: 'agentMessage', id: id(), phase: 'final_answer', text } },
      })
    client.emit('event', { method: 'turn/completed', params: { threadId, turn: { id: turnId, status } } })
    await flush()
  }
  const assign = (worker, data = {}) => act('task', { worker, title: 'Build ' + worker, ...data })
  async function ask(source = imported ? 'manual' : 'tool', to = 'B') {
    const data = { kind: 'question', to, text: 'Which ID?' }
    if (source === 'tool') return (await tool('A', 'relay_send', data)).message
    return act('message', { ...data, from: 'A', expectedSource: questionSource(view(), 'A') })
  }
  const pending = () => view().issues.filter((i) => !i.closed)
  function dismiss(key) {
    const issue = pending().find((i) => i.kind === 'failed' && i.message === key)
    assert.ok(issue)
    return act('resolve', { id: issue.id, answer: 'Dismiss' })
  }
  function resume(id) {
    const { assignmentVersion, attempts } = task(id)
    return act('resume', {
      id,
      expectedAssignmentVersion: assignmentVersion,
      expectedAttemptId: attempts.at(-1).id,
    })
  }
  function delayCheckout() {
    const { promise, resolve } = Promise.withResolvers()
    const observe = c.observeCheckout
    c.observeCheckout = () => {
      c.observeCheckout = observe
      return promise
    }
    return () => resolve(observe())
  }
  return {
    act,
    assign,
    ask,
    delayCheckout,
    dismiss,
    finish,
    message,
    pending,
    restart,
    resume,
    starts,
    task,
    tool,
    view,
    worker,
  }
}

for (const source of ['tool', 'manual']) {
  for (const order of ['before', 'after']) {
    test(
      source + ' question dismissed ' + order + ' the sender finishes requires explicit resume',
      async (t) => {
        const f = await fixture(t)
        await f.act('pauseWorker', { worker: 'B', paused: true, expectedRevision: 0 })
        const sender = await f.assign('A')
        const dependent = await f.assign('C', { deps: [sender] })
        const q = await f.ask(source)
        assert.equal(f.message(q).task, sender)
        const first = f.worker('A').run
        await f.act('pauseWorker', { worker: 'B', paused: false, expectedRevision: 1 })
        await f.finish('B', 'failed')
        const finishSender = () => f.finish('A', 'completed', 'Waiting for B to confirm ID')
        if (order === 'after') await finishSender()
        await f.dismiss(q)
        if (order === 'before') await finishSender()
        assert.equal(f.task(sender).status, 'interrupted')
        assert.equal(f.task(dependent).status, 'waiting')
        await f.restart()
        assert.equal(f.task(sender).status, 'interrupted')
        assert.ok(f.message(q).dismissed)
        assert.equal(f.message(q).senderAttempt, first.key)
        const [attempt] = f.task(sender).attempts
        assert.equal(attempt.id, first.key)
        assert.equal(attempt.turn, first.turn)
        assert.equal(attempt.dismissedQuestion, q)
        assert.equal(attempt.status, 'completed')
        assert.equal(attempt.after.branch, 'main')
        assert.ok(!f.task(sender).result)
        assert.deepEqual(f.starts, ['A', 'B'])
        await f.resume(sender)
        assert.equal(f.worker('A').run.task, sender)
        assert.equal(f.task(dependent).status, 'waiting')
        await f.finish('A', 'completed', 'Verified')
        assert.equal(f.task(sender).result, 'Verified')
        assert.equal(f.task(sender).attempts[1].dismissedQuestion, undefined)
        assert.equal(f.worker('C').run.task, dependent)
        assert.deepEqual(f.starts, ['A', 'B', 'A', 'C'])
      },
    )
  }
}

async function dismissedDuringTurn(t, options) {
  const f = await fixture(t, options)
  const sender = await f.assign('A')
  const q = await f.ask()
  await f.finish('B', 'failed')
  await f.dismiss(q)
  assert.equal(f.task(sender).status, 'working')
  assert.equal(f.worker('A').run.task, sender)
  return { f, sender, q }
}

test('restart while the sender is active preserves one recovery decision and allows a retry', async (t) => {
  const { f, sender, q } = await dismissedDuringTurn(t)
  await f.restart()
  assert.equal(f.task(sender).attempts[0].dismissedQuestion, q)
  const pending = f.pending()
  assert.equal(pending.length, 1)
  assert.equal(pending[0].task, sender)
  assert.equal(f.task(sender).status, 'interrupted')
  assert.deepEqual(f.starts, ['A', 'B'])
  await f.resume(sender)
  await f.finish('A')
  assert.equal(f.task(sender).status, 'completed')
  assert.deepEqual(f.starts, ['A', 'B', 'A'])
})

test('a later sender failure keeps its own failure and permits a fresh attempt', async (t) => {
  const { f, sender } = await dismissedDuringTurn(t)
  await f.finish('A', 'failed')
  assert.equal(f.task(sender).status, 'failed')
  assert.deepEqual(
    f.pending().map((i) => i.kind),
    ['failed'],
  )
  await f.resume(sender)
  await f.finish('A')
  assert.equal(f.task(sender).status, 'completed')
})

test('a confirmed cancellation takes precedence over dismissal of a peer question', async (t) => {
  const { f, sender } = await dismissedDuringTurn(t)
  await f.act('cancel', { id: sender, expectedTurnId: f.worker('A').run.turn })
  await f.finish('A', 'interrupted')
  await f.restart()
  assert.equal(f.task(sender).status, 'cancelled')
  assert.equal(f.pending().length, 0)
  assert.deepEqual(f.starts, ['A', 'B'])
})

test('dismissing a recipient failure after its explicit answer preserves the reply', async (t) => {
  const f = await fixture(t)
  const sender = await f.assign('A')
  const q = await f.ask()
  const { message } = await f.tool('B', 'relay_send', {
    kind: 'message',
    to: 'A',
    text: 'Use userId',
    replyTo: q,
  })
  await f.finish('B', 'failed')
  await f.dismiss(q)
  await f.finish('A')
  assert.equal(f.message(q).state, 'acted')
  assert.equal(f.task(sender).attempts[0].dismissedQuestion, undefined)
  assert.equal(f.message(message).state, 'received')
  assert.equal(f.worker('A').run.task, sender)
  assert.equal(f.worker('A').run.delivery, message)
  await f.finish('A')
  assert.equal(f.task(sender).status, 'completed')
  assert.deepEqual(f.starts, ['A', 'B', 'A'])
})

test('a delivery retry keeps the original sender while checkout observation is pending', async (t) => {
  const f = await fixture(t)
  const sender = await f.assign('A')
  const q = await f.ask()
  const first = f.message(q).attempt
  await f.finish('B', 'failed')
  const issue = f.pending().find((i) => i.message === q)
  await f.act('resolve', { id: issue.id, answer: 'Resume' })
  assert.notEqual(f.message(q).attempt, first)
  assert.equal(f.message(q).senderAttempt, f.worker('A').run.key)
  await f.finish('B', 'failed')
  const release = f.delayCheckout()
  await f.finish('A')
  assert.equal(f.task(sender).status, 'working')
  await f.dismiss(q)
  release()
  await flush()
  assert.equal(f.task(sender).status, 'interrupted')
  assert.deepEqual(f.starts, ['A', 'B', 'B'])
})

for (const order of ['before', 'after', 'restart', 'restart before dismissal', 'explicit interrupt']) {
  test('a lead keeps its child report on explicit recovery (' + order + ')', async (t) => {
    const f = await fixture(t)
    const lead = await f.assign('A')
    const { task: child } = await f.tool('A', 'relay_delegate', { to: 'D', goal: 'Inspect API' })
    const q = await f.ask()
    await f.finish('B', 'failed')
    if (order === 'after') await f.finish('A')
    if (order === 'restart before dismissal') await f.restart()
    await f.dismiss(q)
    if (order === 'before') await f.finish('A')
    if (order === 'restart') await f.restart()
    if (order === 'explicit interrupt') {
      await f.act('interrupt', { id: lead, worker: 'A', expectedTurnId: f.worker('A').run.turn })
      await f.finish('A', 'interrupted')
    }
    assert.equal(f.task(lead).status, 'interrupted')
    assert.deepEqual(f.task(lead).deps, [child])
    await f.resume(lead)
    assert.equal(f.task(lead).status, 'waiting')
    if (order.startsWith('restart')) await f.resume(child)
    await f.finish('D')
    assert.equal(f.worker('A').run.task, lead)
    assert.equal((await f.tool('A', 'relay_team', {})).newWorkerSlots, 0)
    await f.finish('A')
    assert.equal(f.task(lead).status, 'completed')
    assert.deepEqual(f.task(lead).deps, [child])
  })
}

test('an unanswered child cannot release automatic lead review', async (t) => {
  const f = await fixture(t)
  const lead = await f.assign('A')
  const { task: child } = await f.tool('A', 'relay_delegate', { to: 'D', goal: 'Inspect API' })
  await f.finish('A')
  const { message: q } = await f.tool('D', 'relay_send', { to: 'B', kind: 'question', text: 'Which ID?' })
  await f.finish('B', 'failed')
  await f.dismiss(q)
  await f.finish('D')
  assert.equal(f.task(child).status, 'interrupted')
  assert.equal(f.task(lead).status, 'waiting')
  assert.deepEqual(f.starts, ['A', 'D', 'B'])
  await f.resume(child)
  await f.finish('D')
  assert.equal(f.worker('A').run.task, lead)
  await f.finish('A')
  assert.equal(f.task(lead).status, 'completed')
})

test('Stop exchange can dismiss a question before the sender finishes', async (t) => {
  const f = await fixture(t)
  const sender = await f.assign('A')
  const recipient = await f.assign('B')
  for (let i = 0; i < 6; i++)
    await f.tool('A', 'relay_send', { to: 'B', kind: 'message', text: 'Update ' + i })
  const q = await f.ask()
  const issue = f.pending().find((i) => i.kind === 'exchange')
  assert.deepEqual(issue.deliveries, [q])
  await f.act('resolve', { id: issue.id, deliveries: issue.deliveries, answer: 'Stop exchange' })
  await f.finish('A')
  await f.finish('B')
  assert.equal(f.task(sender).status, 'interrupted')
  assert.equal(f.task(recipient).status, 'completed')
})

test('another answer waits for recovery, then resumes the right assignment exactly once', async (t) => {
  const f = await fixture(t)
  const sender = await f.assign('A')
  const q = await f.ask()
  const other = await f.ask('tool', 'C')
  await f.finish('C', 'completed', 'Use customer ID')
  await f.finish('B', 'failed')
  await f.dismiss(q)
  await f.finish('A')
  const reply = f.view().messages.find((m) => m.replyTo === other)
  assert.equal(reply.state, 'sent')
  assert.equal(f.task(sender).status, 'interrupted')
  const unrelated = await f.assign('A', { title: 'Write docs' })
  assert.equal(f.worker('A').run.task, unrelated)
  await f.finish('A')
  assert.equal(f.task(unrelated).status, 'completed')
  assert.equal(f.message(reply.id).state, 'sent')
  await f.resume(sender)
  assert.equal(f.worker('A').run.delivery, reply.id)
  await f.finish('A')
  assert.equal(f.task(sender).status, 'completed')
  assert.deepEqual(f.starts, ['A', 'B', 'C', 'A', 'A'])
})

test('a late completion after a timed-out stop still requires recovery', async (t) => {
  const { f, sender } = await dismissedDuringTurn(t, { stopTimeout: true })
  await assert.rejects(
    f.act('cancel', { id: sender, expectedTurnId: f.worker('A').run.turn }),
    /did not confirm/,
  )
  await f.finish('A')
  assert.equal(f.task(sender).status, 'interrupted')
  assert.deepEqual(
    f.pending().map((i) => i.kind),
    ['interrupted'],
  )
  assert.deepEqual(f.starts, ['A', 'B'])
})

test('an imported final line cannot start a new delegation after an unanswered dismissal', async (t) => {
  const { f, sender } = await dismissedDuringTurn(t, { imported: true })
  const action = { tool: 'relay_delegate', arguments: { to: 'D', goal: 'Inspect API' } }
  await f.finish('A', 'completed', 'RELAY_' + f.worker('A').run.key + ' ' + JSON.stringify(action))
  assert.equal(f.task(sender).status, 'interrupted')
  assert.equal(f.view().tasks.length, 1)
  assert.deepEqual(f.starts, ['A', 'B'])
})

test('answering an independent imported decision cannot resolve a dismissed peer question', async (t) => {
  const f = await fixture(t, { imported: true })
  const sender = await f.assign('A')
  const q = await f.ask('manual')
  const action = {
    tool: 'relay_decide',
    arguments: { question: 'Which database?', reason: 'Choose a local file' },
  }
  await f.finish('A', 'completed', 'RELAY_' + f.worker('A').run.key + ' ' + JSON.stringify(action))
  assert.equal(f.task(sender).status, 'blocked')
  await f.finish('B', 'failed')
  await f.dismiss(q)
  const decision = f.pending().find((i) => i.kind === 'question')
  await f.act('resolve', { id: decision.id, answer: 'Use an empty sqlite DB' })
  assert.equal(f.task(sender).status, 'interrupted')
  assert.equal(f.task(sender).decisionRefs.length, 1)
  assert.deepEqual(f.starts, ['A', 'B'])
  await f.resume(sender)
  await f.finish('A')
  assert.equal(f.task(sender).status, 'completed')
})
