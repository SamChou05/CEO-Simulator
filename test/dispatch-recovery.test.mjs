import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

// Reopen the actual SQLite file. Only checkout observations and the
// provider are synthetic. Capture all starts across connections.
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-dispatch-'))
  const path = join(dir, 'workspace.sqlite')
  const seed = makeProject('Dispatch', '/fixture', 'main')
  seed.workers = ['A', 'B'].map((name) => ({ id: name, name, codex: name, chat: [] }))
  const starts = []
  const steers = []
  let store
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  function boot() {
    const first = !store
    store?.close()
    store = new Store(path)
    if (first) store.save(seed)
    const client = Object.assign(new EventEmitter(), { online: false, signedIn: false })
    client.rpc = async (method, params) => {
      if (method === 'turn/steer') steers.push(params.threadId)
      if (method !== 'turn/start') return {}
      starts.push(params.threadId)
      return client.start ? client.start(params) : { turn: { id: id() } }
    }
    const c = new Coordinator(store, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async () => {}
    const p = c.projects[0]
    const act = (type, data) => c.action({ type, key: id(), project: p.id, ...data })
    const saved = () => store.load()[0]
    const history = () => store.history(p)
    const hold = () => c.snapshot().projects[0].storageHold
    const heldId = () => {
      const pending = hold()
      assert.equal(typeof pending?.id, 'string')
      assert.ok(pending.id && Number.isFinite(pending.since))
      return pending.id
    }
    async function retry() {
      await act('retryStorage', { id: heldId() })
      await flush()
      assert.ok(!hold())
      assert.deepEqual(history(), saved().events)
      assert.equal(new Set(history().map((e) => e.id)).size, history().length)
    }
    const reject = (condition = '1', table = 'projects') =>
      store.db.exec(
        'CREATE TEMP TRIGGER fault BEFORE INSERT ON ' +
          table +
          ' WHEN ' +
          condition +
          " BEGIN SELECT RAISE(ABORT,'write unavailable'); END",
      )
    const restore = () => store.db.exec('DROP TRIGGER fault')
    const ready = async () => {
      client.online = client.signedIn = true
      client.emit('ready')
      await flush()
    }
    const offline = () => {
      client.online = client.signedIn = false
      client.emit('offline', 'Connection lost')
    }
    const tokens = (turnId, total, last) =>
      client.emit('event', {
        method: 'thread/tokenUsage/updated',
        params: {
          threadId: 'A',
          turnId,
          tokenUsage: { total: { totalTokens: total }, last: { totalTokens: last } },
        },
      })
    return {
      c,
      p,
      client,
      act,
      starts,
      steers,
      saved,
      history,
      heldId,
      retry,
      reject,
      restore,
      ready,
      offline,
      tokens,
      boot,
    }
  }
  return boot()
}

const limits = { concurrent: 1, turns: 2, peer: 1 }
const note = { kind: 'message', to: 'A', text: 'Review this finding', defer: true }

for (const stage of ['reservation', 'charge']) {
  test('a rejected ' + stage + ' preserves the prior attempt and its late token watermark', async (t) => {
    const f = fixture(t)
    await f.act('usageLimits', limits)
    const task = await f.act('task', { worker: 'A', title: 'Review' })
    await f.ready()
    const a = f.p.workers[0]
    const original = a.run.turn
    f.tokens(original, 17, 7)
    await f.c.finish(f.p, a, { id: original, status: 'interrupted' })
    f.offline()
    await f.act('resume', { id: task })
    const deferred = await f.act('message', note)
    const prior = structuredClone(f.p.usage)
    const gate = Promise.withResolvers()
    f.c.bind = () => gate.promise
    f.reject(
      stage === 'reservation'
        ? "json_extract(NEW.data,'$.workers[0].run.key') IS NOT NULL"
        : 'json_extract(NEW.data,\'$.usage.workers."worker:A".turns\') = 2',
    )
    await f.ready()
    // The previous turn can still report usage while the next one connects.
    if (stage === 'charge') {
      f.tokens(original, 23, 6)
      prior.workers['worker:A'].meter = structuredClone(f.p.usage.workers['worker:A'].meter)
    }
    gate.resolve()
    await flush()
    assert.deepEqual(f.p.usage, prior)
    assert.deepEqual(f.saved().usage, prior)
    assert.deepEqual(f.starts, ['A'])
    assert.equal(f.saved().messages[0].attempt, undefined)
    f.restore()
    f.tokens(original, 29, 6)
    f.tokens(original, 29, 6)
    const cold = f.boot()
    await cold.ready()
    assert.deepEqual(cold.starts, ['A'])
    const issue = cold.p.issues.find((i) => !i.closed && i.task === task)
    await cold.act('resolve', { id: issue.id, answer: 'Resume' })
    await flush()
    cold.tokens(original, 999, 999)
    const saved = cold.saved()
    assert.equal(saved.usage.workers['worker:A'].meter.tokens, 19)
    assert.equal(saved.usage.roots['task:' + task].total, 2)
    assert.equal(saved.messages[0].state, 'received')
    assert.equal(saved.workers[0].chat.filter((m) => m.id === deferred).length, 1)
    assert.deepEqual(cold.starts, ['A', 'A'])
  })
}

test('lost acknowledgement plus a failed recovery write cannot strand a deferred delivery', async (t) => {
  const f = fixture(t)
  await f.act('usageLimits', limits)
  const task = await f.act('task', { worker: 'A', title: 'Review' })
  const message = await f.act('message', note)
  f.client.start = () => {
    f.reject()
    throw new Error('Lost acknowledgement')
  }
  f.client.online = f.client.signedIn = true
  // Await the same promise the scheduler normally launches in the background.
  await assert.doesNotReject(f.c.start(f.p, f.p.workers[0], f.p.tasks[0]))
  assert.equal(f.p.workers[0].run, null)
  const held = (p) => {
    assert.ok(p.issues.some((i) => !i.closed && i.task === task))
    assert.ok(p.issues.some((i) => !i.closed && i.message === message))
    assert.equal(p.usage.roots['task:' + task].total, 1)
    assert.equal(p.messages[0].state, 'sent')
  }
  held(f.p)
  assert.equal(f.saved().workers[0].run.key, f.saved().messages[0].attempt)
  f.restore()
  await f.retry()
  const repaired = f.saved()
  held(repaired)
  assert.equal(repaired.workers[0].run, null)
  for (const issue of repaired.issues.filter((i) => !i.closed))
    assert.equal(f.history().filter((e) => e.ref === issue.id).length, 1)
  const cold = f.boot()
  await cold.ready()
  held(cold.saved())
  assert.deepEqual(cold.starts, ['A'])
})

for (const kind of ['task', 'question']) {
  test('a rejected ' + kind + ' receipt cannot release an acknowledged turn slot', async (t) => {
    const f = fixture(t)
    await f.act('usageLimits', limits)
    if (kind === 'task') await f.act('task', { worker: 'A', title: 'First' })
    else await f.act('message', { to: 'A', kind, text: 'Which version?' })
    await f.act('task', { worker: 'B', title: 'Second' })
    // Assignment and charge are durable. Reject only the history insert
    // for A's acknowledgement, after the project row has been written.
    const prior = f.history().map((e) => e.id)
    const receipt = kind === 'task' ? 'task' : 'message'
    f.reject(
      "json_extract(NEW.event,'$.worker')='A' AND json_extract(NEW.event,'$.kind')='" + receipt + "'",
      'history',
    )
    f.client.start = ({ threadId }) => {
      const turn = { id: id() }
      if (threadId === 'A') f.tokens(turn.id, 11, 11)
      return { turn }
    }
    await f.ready()
    assert.deepEqual(f.starts, ['A'])
    const a = f.p.workers[0]
    assert.ok(a.run?.turn)
    assert.equal(f.p.usage.workers['worker:A'].meter.tokens, 11)
    assert.ok(!f.saved().workers[0].run.turn)
    assert.deepEqual(
      f.history().map((e) => e.id),
      prior,
    )
    f.restore()
    await f.retry()
    const saved = f.saved()
    assert.equal(saved.workers[0].run.turn, a.run.turn)
    assert.equal(saved.usage.workers['worker:A'].meter.tokens, 11)
    assert.equal(
      f.history().filter((e) => e.worker === 'A' && e.kind === receipt && !prior.includes(e.id)).length,
      1,
    )
    if (kind === 'question') assert.equal(saved.messages[0].state, 'received')
    assert.deepEqual(f.starts, ['A'])
    await f.c.finish(f.p, a, { id: a.run.turn, status: 'completed' })
    await flush()
    assert.deepEqual(f.starts, ['A', 'B'])
    assert.equal(f.saved().usage.workers['worker:A'].turns, 1)
  })
}

test('one failed disconnect write cannot leave another worker steerable on reconnect', async (t) => {
  const f = fixture(t)
  for (const worker of ['A', 'B']) await f.act('task', { worker, title: worker })
  await f.ready()
  assert.ok(f.p.workers.every((w) => w.run?.turn))
  f.reject()
  assert.doesNotThrow(f.offline)
  f.heldId()
  assert.ok(f.saved().workers.every((w) => w.run?.turn))
  f.restore()
  await f.ready()
  assert.ok(!f.c.snapshot().projects[0].storageHold)
  assert.deepEqual(f.history(), f.saved().events)
  await f.act('message', { to: 'B', kind: 'message', text: 'Follow up' })
  await flush()
  assert.deepEqual(f.steers, [])
  for (const w of f.p.workers) {
    assert.equal(w.run, null)
    assert.ok(f.p.issues.some((i) => !i.closed && i.worker === w.id))
  }
  const cold = f.boot()
  await cold.ready()
  assert.deepEqual(cold.starts, ['A', 'B'])
  assert.equal(cold.saved().messages[0].state, 'sent')
})

async function pendingCompletion(t) {
  const f = fixture(t)
  await f.act('usageLimits', { turns: 0, concurrent: 1, peer: 0 })
  const first = await f.act('task', { worker: 'A', title: 'First' })
  await f.act('task', { worker: 'B', title: 'Next' })
  await f.ready()
  const w = f.p.workers[0]
  f.reject('1', 'history')
  await f.c.finish(f.p, w, { id: w.run.turn, status: 'completed' })
  await flush()
  const held = f.heldId()
  assert.equal(f.p.tasks.find((x) => x.id === first).status, 'completed')
  assert.deepEqual(f.starts, ['A'])
  const completion = f.p.events[0]
  assert.equal(completion.ref, first)
  assert.ok(!f.history().some((event) => event.id === completion.id))
  return { f, first, held, completion }
}

test('a terminal notification under a history write fault persists exactly once before the next launch', async (t) => {
  const { f, first, held } = await pendingCompletion(t)
  await assert.rejects(f.act('retryStorage', { id: held }), /could not save/i)
  assert.equal(f.heldId(), held)
  assert.equal(f.saved().storageHold, undefined)
  await assert.rejects(f.act('retryStorage', { id: 'stale' }), /changed/)
  assert.deepEqual(f.starts, ['A'])
  f.restore()
  await f.retry()
  await f.act('retryStorage', { id: held })
  await flush()
  assert.deepEqual(f.starts, ['A', 'B'])
  assert.equal(f.history().filter((e) => e.ref === first && e.text.startsWith('Completed')).length, 1)
  assert.equal(f.saved().storageHold, undefined)
})

test('a strict move wakes the queue only after saving the previous completion', async (t) => {
  const { f, completion } = await pendingCompletion(t)
  let historyAtStart
  f.client.start = () => {
    historyAtStart = f.history()
    return { turn: { id: id() } }
  }
  f.restore()
  await f.act('move', { id: 'A', x: 10, y: 20 })
  await flush()
  assert.deepEqual(f.starts, ['A', 'B'])
  assert.equal(historyAtStart.filter((event) => event.id === completion.id).length, 1)
  assert.equal(f.c.snapshot().projects[0].storageHold, undefined)
  assert.deepEqual(f.saved().workers[0].pos, { x: 10, y: 20 })
  assert.deepEqual(f.history(), f.saved().events)
})

for (const [type, data] of [
  ['task', { worker: 'B', title: 'Later' }],
  ['pause', { paused: true }],
  ['usageLimits', { ...limits, expectedRevision: 1 }],
]) {
  test(type + ' commits a held completion before its own event across restart', async (t) => {
    const { f, held, completion } = await pendingCompletion(t)
    // Keep B eligible during Pause to catch even a premature thread bind.
    // Other drafts stay offline so no launch can mask a missing write.
    if (type !== 'pause') f.offline()
    const binds = []
    f.c.bind = async (_, w) => {
      binds.push(w.id)
    }
    // Fail the draft's own insert after SQLite has accepted the pending
    // completion. Both writes must roll back, leaving the same key usable.
    const prior = f.history()
    const savedBefore = f.saved()
    const request = { ...data, key: id() }
    f.restore()
    f.reject("json_extract(NEW.event, '$.id') <> '" + completion.id + "'", 'history')
    await assert.rejects(f.act(type, request), /write unavailable/)
    assert.equal(f.heldId(), held)
    assert.deepEqual(f.history(), prior)
    assert.deepEqual(f.saved(), savedBefore)

    f.restore()
    const result = await f.act(type, request)
    await flush()
    assert.deepEqual(binds, [])
    assert.deepEqual(f.starts, ['A'])
    const warm = f.history()
    const hold = f.c.snapshot().projects[0].storageHold

    const cold = f.boot()
    const saved = cold.saved()
    const history = cold.history()
    assert.deepEqual(history, warm)
    assert.deepEqual(history, saved.events)
    assert.equal(history[1].id, completion.id)
    assert.deepEqual(history.slice(2), prior)
    assert.equal(hold, undefined)
    assert.equal(saved.tasks.find((task) => task.id === completion.ref).status, 'completed')
    if (type === 'task') assert.equal(history[0].ref, result)
    if (type === 'pause') assert.equal(saved.paused, true)
    if (type === 'usageLimits') assert.deepEqual(saved.usage.limits, limits)
    await cold.ready()
    assert.deepEqual(cold.starts, type === 'pause' ? ['A'] : ['A', 'B'])
  })
}
