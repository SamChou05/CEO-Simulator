import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

const title = 'Which API version?'
const answer = 'Use v2'
const permissions = { network: { enabled: true } }

async function fixture(t, concurrent = 1) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-live-answer-'))
  const file = join(dir, 'workspace.sqlite')
  let store = new Store(file)
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const seed = makeProject('Decisions', dir, 'main')
  seed.workers = ['A', 'B', 'C'].map((id) => ({ id, codex: id, name: id, chat: [] }))
  store.save(seed)
  const starts = []
  const answers = []
  const saved = () => store.load()[0]
  function boot() {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.answer = (request, result) => answers.push({ request, result })
    client.rpc = async (method, params) => {
      if (method !== 'turn/start') return {}
      // Inspect the committed snapshot at submission, before later writes could repair it.
      starts.push({
        worker: params.threadId,
        key: params.clientUserMessageId,
        project: saved(),
        decisions: decisions(),
      })
      return { turn: { id: id() } }
    }
    const c = new Coordinator(store, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async () => {}
    const [p] = c.projects
    const act = async (type, fields) => {
      const result = await c.action({ type, key: id(), project: p.id, ...fields })
      await flush()
      return result
    }
    const worker = (name) => p.workers.find((w) => w.id === name)
    const request = (threadId, id, method, fields) => {
      const turnId = worker(threadId).run.turn
      assert.ok(turnId)
      client.emit('request', { id, method, params: { threadId, turnId, ...fields } })
      return p.issues.find((i) => !i.closed && i.request === id)
    }
    const question = (name, key) =>
      request(name, key, 'item/tool/call', {
        tool: 'relay_decide',
        callId: 'version',
        arguments: { question: title, reason: 'Compatibility' },
      })
    const permission = (name, key) => request(name, key, 'item/permissions/requestApproval', { permissions })
    const abort = (table = 'history', when = "json_extract(NEW.event,'$.kind')='decision'") =>
      store.db.exec(`CREATE TEMP TRIGGER fault BEFORE INSERT ON ${table} WHEN ${when}
        BEGIN SELECT RAISE(ABORT, 'storage unavailable'); END`)
    const restore = () => store.db.exec('DROP TRIGGER fault')
    const hold = () => c.snapshot().projects[0].storageHold
    const decisions = () =>
      store
        .history(p)
        .filter((e) => e.kind === 'decision')
        .reverse()
        .map((e) => e.ref)
    const finish = async (name) => {
      const w = worker(name)
      w.run.output = 'Verified.'
      await c.finish(p, w, { id: w.run.turn, status: 'completed' })
      await flush()
    }
    const restart = async () => {
      store.close()
      store = new Store(file)
      const next = boot()
      next.client.emit('ready')
      await flush()
      return next
    }
    return {
      c,
      p,
      act,
      starts,
      answers,
      client,
      saved,
      hold,
      worker,
      question,
      permission,
      request,
      decisions,
      assign: (worker) => act('task', { worker, title: 'Review ' + worker }),
      finish,
      abort,
      restore,
      restart,
    }
  }
  const f = boot()
  await f.act('usageLimits', { concurrent, turns: 1, peer: 1 })
  await f.assign('A')
  return f
}

function checkStarts(f, names) {
  assert.deepEqual(
    f.starts.map((s) => s.worker),
    names,
  )
  for (const { worker, key, project } of f.starts) {
    const charge = project.usage.workers['worker:' + worker]
    assert.equal(charge.key, key)
    assert.equal(charge.turns, 1)
    assert.equal(f.p.usage.workers['worker:' + worker].turns, 1)
    const task = project.tasks.find((t) => t.worker === worker)
    assert.equal(project.usage.roots['task:' + task.id].total, 1)
    assert.equal(task.attempts.length, 1)
  }
}

test('an accepted permission holds an in-flight bind until its receipt and event commit together', async (t) => {
  const f = await fixture(t, 2)
  const permission = f.permission('A', 0)
  const reply = { id: permission.id, key: id(), answer: 'Allow once' }
  const op = 'action:' + reply.key
  const gate = Promise.withResolvers()
  f.c.bind = () => gate.promise
  await f.assign('B')
  assert.ok(f.worker('B').run)
  f.abort()
  await f.act('resolve', reply)
  const hold = f.hold()
  assert.ok(hold?.id)
  gate.resolve()
  await flush()
  assert.equal(f.worker('B').run, null)
  assert.equal(f.p.usage.workers['worker:B'], undefined)
  await f.act('resolve', reply)
  await f.finish('A')
  await assert.rejects(f.act('retryStorage', { id: hold.id }), /could not save/i)
  assert.equal(f.hold().id, hold.id)
  assert.ok(f.p.calls[op])
  assert.equal(f.saved().calls[op], undefined)
  assert.deepEqual(f.decisions(), [])
  checkStarts(f, ['A'])

  f.restore()
  await assert.rejects(f.act('retryStorage', { id: id() }), /warning changed/i)
  checkStarts(f, ['A'])
  await f.act('retryStorage', { id: hold.id })
  await f.act('retryStorage', { id: hold.id })
  assert.ok(!f.hold())
  checkStarts(f, ['A', 'B'])
  assert.ok(f.starts[1].project.calls[op])
  assert.deepEqual(f.starts[1].decisions, [permission.id])
  assert.deepEqual(f.decisions(), [permission.id])
  const other = f.permission('B', 0)
  await f.act('resolve', reply)
  assert.ok(!other.closed)
  assert.deepEqual(f.answers, [{ request: 0, result: { permissions, scope: 'turn' } }])
})

test('a live input reply survives reconnect without repeating the turn or granting a reused request', async (t) => {
  const f = await fixture(t)
  await f.assign('B')
  const input = f.request('A', 42, 'item/tool/requestUserInput', {
    questions: [
      { id: 'version', question: title },
      { id: 'region', question: 'Which region?' },
    ],
  })
  const reply = { id: input.id, answer, answers: { version: 'v2', region: 'West' }, key: id() }
  const op = 'action:' + reply.key
  f.abort('projects', `instr(NEW.data, '"${op}"') > 0`)
  await f.act('resolve', reply)
  const hold = f.hold()
  assert.ok(hold?.id)
  f.client.online = false
  f.client.emit('offline', 'Disconnected')
  f.client.online = true
  f.client.emit('ready')
  await f.act('resolve', reply)
  assert.equal(f.hold().id, hold.id)
  checkStarts(f, ['A'])
  f.restore()
  f.client.emit('ready')
  await flush()
  checkStarts(f, ['A', 'B'])
  const saved = f.starts[1].project
  assert.ok(saved.calls[op])
  assert.deepEqual(f.starts[1].decisions, [input.id])
  assert.equal(saved.issues.find((i) => i.id === input.id).closed, 'v2 · West')
  assert.deepEqual(f.decisions(), [input.id])
  const other = f.permission('B', 42)
  await f.act('resolve', reply)
  assert.ok(!other.closed)
  assert.deepEqual(f.answers, [
    {
      request: 42,
      result: { answers: { version: { answers: ['v2'] }, region: { answers: ['West'] } } },
    },
  ])
})

test('a live question retries a refused handoff but never repeats an accepted reply after a save error', async (t) => {
  const f = await fixture(t)
  const issue = f.question('A', 7)
  const reply = { id: issue.id, key: id(), answer }
  const send = f.client.answer
  f.client.answer = () => {
    throw new Error('Handoff refused')
  }
  await assert.rejects(f.act('resolve', reply), /Handoff refused/)
  assert.ok(!issue.closed && !f.hold())
  assert.equal(f.p.calls['action:' + reply.key], undefined)
  assert.equal(f.p.notes.length, 0)

  f.client.answer = send
  f.abort()
  await Promise.all([f.act('resolve', reply), f.act('resolve', reply)])
  assert.equal(issue.closed, answer)
  assert.equal(f.saved().notes.length, 0)
  f.restore()
  await f.act('retryStorage', { id: f.hold().id })
  await f.finish('A')
  const next = await f.restart()
  await next.act('resolve', reply)
  assert.deepEqual(next.decisions(), [issue.id])
  assert.deepEqual(
    next.p.notes.map((n) => n.issue),
    [issue.id],
  )
  assert.equal(next.answers.length, 1)
  assert.equal(next.answers[0].request, 7)
  assert.deepEqual(next.p.calls[issue.op].response, next.answers[0].result)
  checkStarts(next, ['A'])
})

async function group(t) {
  const f = await fixture(t, 2)
  await f.assign('B')
  await f.assign('C')
  const ids = [f.question('A', 1).id, f.question('B', 2).id]
  return { f, reply: { ids, title, answer, key: id() } }
}

for (const mode of ['complete', 'partial']) {
  test(`a ${mode} live group preserves exact progress across storage retry and restart`, async (t) => {
    const partial = mode === 'partial'
    const { f, reply } = await group(t)
    const op = 'action:' + reply.key
    // A repeated tool call has its own RPC ID but shares A's single decision.
    f.question('A', '1')
    const send = f.client.answer
    f.client.answer = (request, result) => {
      if (partial && request === 2) throw new Error('Disconnected before delivery')
      send(request, result)
    }
    f.abort()
    const result = await f.act('resolveGroup', reply)
    const resolved = reply.ids.slice(0, partial ? 1 : 2)
    assert.deepEqual(result.resolved, resolved)
    assert.deepEqual(result.remaining, reply.ids.slice(resolved.length))
    assert.deepEqual(await f.act('resolveGroup', reply), result)
    assert.equal(f.p.issues.find((i) => i.id === reply.ids[1]).closed, partial ? undefined : answer)
    assert.deepEqual(f.decisions(), [])
    assert.equal(f.saved().calls[op], undefined)
    await f.finish('A')
    checkStarts(f, ['A', 'B'])
    const hold = f.hold()
    f.restore()
    await f.act('retryStorage', { id: hold.id })
    checkStarts(f, ['A', 'B', 'C'])
    const saved = f.starts[2].project
    assert.deepEqual(f.starts[2].decisions, resolved)
    assert.deepEqual(saved.calls[op].result, result)
    assert.equal(saved.notes.length, 1)
    assert.deepEqual(
      saved.notes[0].sources.map((source) => source.issue),
      resolved,
    )
    assert.deepEqual(f.decisions(), resolved)
    const next = await f.restart()
    assert.deepEqual(await next.act('resolveGroup', reply), result)
    assert.deepEqual(
      f.answers.map((a) => a.request),
      partial ? [1, '1'] : [1, '1', 2],
    )
    for (const { result } of f.answers) {
      assert.equal(result.success, true)
      assert.equal(JSON.parse(result.contentItems[0].text), answer)
    }
    checkStarts(next, ['A', 'B', 'C'])
  })
}

test('a saved group answer cannot authorize a different request after a failed receipt write and restart', async (t) => {
  const { f, reply } = await group(t)
  // Reject a separate receipt write only after both decision events are already durable.
  f.abort(
    'projects',
    `instr(NEW.data, '"action:${reply.key}"') > 0 AND
    (SELECT count(*) FROM history WHERE json_extract(event,'$.kind')='decision')=2`,
  )
  const result = await f.act('resolveGroup', reply)
  assert.deepEqual(result, { resolved: reply.ids, remaining: [] })
  assert.deepEqual(f.decisions(), reply.ids)
  const next = await f.restart()
  const other = next.permission('C', 3)
  const replay = await next.act('resolveGroup', reply).catch((err) => err.message)
  // A changed request may be rejected or return the original result. It must never grant permission.
  await Promise.allSettled([next.act('resolve', { id: other.id, answer: 'Allow once', key: reply.key })])
  assert.deepEqual(
    { replay, permission: other.closed, extraReplies: next.answers.slice(2) },
    { replay: result, permission: undefined, extraReplies: [] },
  )
})

test('a restart after only the first group reply was saved returns the last durable subset', async (t) => {
  const { f, reply } = await group(t)
  f.abort(
    'history',
    `json_extract(NEW.event,'$.kind')='decision' AND
      (SELECT count(*) FROM history WHERE json_extract(event,'$.kind')='decision')=1`,
  )
  const result = await f.act('resolveGroup', reply)
  assert.deepEqual(result.resolved, reply.ids)
  assert.ok(f.hold())
  assert.deepEqual(f.decisions(), reply.ids.slice(0, 1))
  const sent = f.answers.length
  const next = await f.restart()
  const replay = await next.act('resolveGroup', reply)
  assert.deepEqual(replay.resolved, reply.ids.slice(0, 1))
  assert.deepEqual(replay.remaining, reply.ids.slice(1))
  assert.ok(replay.error)
  assert.equal(next.answers.length, sent)
})

function reviewed(f, reply) {
  const expectedAnswerVersions = f.c
    .snapshot()
    .projects[0].issues.filter((i) => i.title === title)
    .map((i) => i.answerVersion)
    .sort()
  const { key, ...payload } = reply
  return {
    send: { ...reply, expectedAnswerVersions },
    read: { ...payload, expectedAnswerVersions, receiptKey: key },
  }
}

test('readGroupAnswer recovers only the exact saved recipients without replaying delivery', async (t) => {
  const f = await fixture(t, 3)
  await f.assign('B')
  await f.assign('C')
  const ids = ['A', 'B', 'C'].map((worker, i) => f.question(worker, i + 1).id)
  // B informed the review but was not selected.
  const { send, read } = reviewed(f, { ids: [ids[2], ids[0]], title, answer, key: id() })
  assert.equal(read.expectedAnswerVersions.length, 3)
  assert.equal(await f.act('readGroupAnswer', read), null)
  const otherKey = id()
  await f.act('note', { key: otherKey, text: 'An unrelated finding' })
  const saved = await f.act('resolveGroup', send)
  assert.deepEqual(saved, { resolved: send.ids, remaining: [] })
  const foreign = makeProject('Other', '/fixture', 'main')
  const op = 'action:' + send.key
  foreign.calls[op] = f.saved().calls[op]
  f.c.store.save(foreign)
  const next = await f.restart()
  const changes = () => next.c.store.db.prepare('SELECT total_changes() AS n').get().n
  const before = changes()
  const state = JSON.stringify(next.c.projects)
  const rpc = t.mock.method(next.client, 'rpc')
  const ack = t.mock.method(next.client, 'answer')
  const ask = (fields) => next.act('readGroupAnswer', { ...read, ...fields })
  const report = await ask()
  assert.deepEqual(report, saved)
  report.resolved.reverse()
  assert.deepEqual(await ask(), saved)
  for (const changed of [
    { project: foreign.id },
    { receiptKey: id() },
    { receiptKey: otherKey },
    { recipient: 'A' },
    { receiptKey: undefined },
    { key: send.key, receiptKey: 'missing' },
    { title: title + '?' },
    { answer: answer + ' ' },
    { ids: send.ids.toReversed() },
    { ids: ids.slice(0, 2) },
    { ids: [ids[0], ids[0]] },
    { expectedAnswerVersions: undefined },
    { expectedAnswerVersions: read.expectedAnswerVersions.slice(1) },
    { expectedAnswerVersions: ['0'.repeat(64), ...read.expectedAnswerVersions.slice(1)] },
    { expectedAnswerVersions: read.expectedAnswerVersions.toReversed() },
  ])
    assert.equal(await ask(changed), null)
  assert.equal(changes(), before)
  assert.equal(JSON.stringify(next.c.projects), state)
  assert.equal(rpc.mock.callCount(), 0)
  assert.equal(ack.mock.callCount(), 0)
  assert.deepEqual(
    f.answers.map((a) => a.request),
    [3, 1],
  )
})

test('readGroupAnswer withholds unsaved progress and recovers the durable prefix after restart', async (t) => {
  const { f, reply } = await group(t)
  const { send, read } = reviewed(f, reply)
  f.abort(
    'history',
    `json_extract(NEW.event,'$.kind')='decision' AND
      (SELECT count(*) FROM history WHERE json_extract(event,'$.kind')='decision')=1`,
  )
  const result = await f.act('resolveGroup', send)
  assert.deepEqual(result.resolved, reply.ids)
  assert.ok(f.hold())
  assert.equal(await f.act('readGroupAnswer', read), null)
  const next = await f.restart()
  const ask = () => next.act('readGroupAnswer', read)
  const report = await ask()
  const [a, b] = reply.ids
  assert.deepEqual(report.resolved, [a])
  assert.deepEqual(report.remaining, [b])
  assert.ok(report.error)
  const receipt = next.p.calls['action:' + reply.key]
  Object.assign(receipt.result, { error: 'secret error', answer })
  assert.deepEqual(await ask(), report)
  for (const malformed of [
    null,
    { resolved: [a] },
    { resolved: [a], remaining: [] },
    { resolved: [b], remaining: [a] },
    { resolved: [a], remaining: [a] },
    { resolved: [a, b], remaining: [b] },
  ]) {
    receipt.result = malformed
    assert.equal(await ask(), null)
  }
  receipt.result = report
  delete receipt.actionRequest
  assert.equal(await ask(), null)
  assert.deepEqual(
    f.answers.map((a) => a.request),
    [1, 2],
  )
})

test('a failed first delivery and failed receipt write cannot establish a saved group', async (t) => {
  const { f, reply } = await group(t)
  const { send, read } = reviewed(f, reply)
  f.client.answer = () => {
    throw new Error('Disconnected before delivery')
  }
  f.abort('projects', '1')
  await assert.rejects(f.act('resolveGroup', send), /storage unavailable/)
  assert.equal(f.saved().calls['action:' + send.key], undefined)
  assert.equal(await f.act('readGroupAnswer', read), null)
  assert.deepEqual(f.answers, [])
})

test('a refused second answer is never retried while reading the saved report', async (t) => {
  const { f, reply } = await group(t)
  const { send, read } = reviewed(f, reply)
  const deliver = f.client.answer
  f.client.answer = (request, result) => {
    if (request === 2) throw new Error('Private transport failure')
    deliver(request, result)
  }
  const saved = await f.act('resolveGroup', send)
  const next = await f.restart()
  assert.deepEqual(saved.resolved, [reply.ids[0]])
  assert.deepEqual(saved.remaining, [reply.ids[1]])
  assert.doesNotMatch(saved.error, /Private transport/)
  assert.deepEqual(await next.act('readGroupAnswer', read), saved)
  assert.deepEqual(
    f.answers.map((row) => row.request),
    [1],
  )
})
