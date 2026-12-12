import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function fixture(t, { archived = false, remote = true, replacement = false } = {}) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const seed = makeProject('Archive', '/fixture', 'main')
  seed.workers = [
    {
      id: 'A',
      name: 'Ada',
      role: 'Review',
      lead: true,
      archived,
      chat: [],
      ...(remote && { codex: 'thread-A' }),
    },
    { id: 'B', name: 'Ben', role: 'Build', lead: replacement, codex: 'thread-B', imported: true, chat: [] },
  ]
  store.save(seed)
  const calls = [],
    starts = []
  let c, p, client
  function restart() {
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, args) => {
      if (method === 'turn/start') {
        starts.push(p.workers.find((w) => w.codex === args.threadId).run.task)
        return { turn: { id: id() } }
      }
      calls.push([method, args.threadId])
      if (method === 'thread/archive' || method === 'thread/unarchive') return client.gate?.promise ?? {}
      return {}
    }
    c = new Coordinator(store, client, undefined, {
      observeCheckout: () => ({ dirty: false, branch: 'main' }),
    })
    c.bind = async () => {}
    p = c.projects[0]
    if (remote) c.loaded.add('thread-A')
    client.emit('ready')
  }
  restart()
  const act = (type, args) => c.action({ project: p.id, key: id(), type, ...args })
  return {
    store,
    calls,
    starts,
    act,
    restart,
    get p() {
      return p
    },
    get c() {
      return c
    },
    get client() {
      return client
    },
    hold: () => c.snapshot().projects[0].storageHold,
    saved: () => store.load()[0],
    fail(key) {
      const target = key
        ? `projects WHEN json_type(NEW.data,'$.calls."action:${key}"') IS NOT NULL`
        : 'history'
      store.db.exec(`CREATE TEMP TRIGGER unavailable BEFORE INSERT ON ${target}
        BEGIN SELECT RAISE(ABORT,'failed write'); END`)
    },
    recover: () => store.db.exec('DROP TRIGGER unavailable'),
    async finish() {
      const w = p.workers[1]
      await c.finish(p, w, { id: w.run.turn, status: 'completed' })
      await flush()
    },
  }
}

for (const type of ['archive', 'restore']) {
  const archived = type === 'restore'
  const opposite = archived ? 'archive' : 'restore'
  const rpc = archived ? 'thread/unarchive' : 'thread/archive'

  test('a failed local ' + type + ' leaves the original profile, lead and receipt unchanged', async (t) => {
    const f = fixture(t, { archived, remote: false, replacement: archived })
    const request = { id: 'A', key: id() }
    const before = structuredClone(f.p)
    const [w] = f.p.workers
    for (const fault of [undefined, request.key]) {
      f.fail(fault)
      await assert.rejects(f.act(type, request), /failed write/)
      f.recover()
      assert.deepEqual(f.p, before)
      assert.deepEqual(f.saved(), before)
      assert.deepEqual(f.store.history(f.p), [])
      assert.equal(f.hold(), undefined)
    }
    assert.equal(await f.act(type, request), 'A')
    assert.equal(f.p.workers[0], w)
    assert.equal(w.archived, !archived)
    assert.equal(w.lead, !archived)
    assert.equal(w.profileRevision, archived ? 1 : undefined)
    assert.equal(f.saved().workers[0].lead, w.lead)
    f.restart()
    assert.equal(await f.act(type, request), 'A')
    assert.equal(f.store.history(f.p).length, 1)
    assert.deepEqual(f.calls, [])
  })

  test(
    'acknowledged ' + type + ' survives a failed save without another RPC or early queue release',
    async (t) => {
      const f = fixture(t, { archived })
      const first = await f.act('task', { worker: 'B', title: 'First' })
      const second = await f.act('task', { worker: 'B', title: 'Second' })
      await flush()
      const request = { id: 'A', key: id() }
      f.fail()
      assert.equal(await f.act(type, request), 'A')
      const hold = f.hold()
      assert.ok(hold?.id)
      assert.equal(f.c.loaded.has('thread-A'), false)
      assert.equal(f.p.workers[0].archived, !archived)
      assert.equal(f.saved().workers[0].archived, archived)
      assert.equal(f.p.calls['action:' + request.key].result, 'A')
      assert.equal(await f.act(type, request), 'A')
      await assert.rejects(f.act(opposite, { id: 'A' }), /Retry saving/)
      await f.finish()
      f.client.emit('ready')
      await flush()
      assert.equal(f.hold().id, hold.id)
      assert.deepEqual(f.starts, [first])
      assert.equal(f.p.usage.roots['task:' + second], undefined)
      f.recover()
      await f.act('retryStorage', { id: hold.id })
      await flush()
      assert.equal(f.hold(), undefined)
      assert.deepEqual(f.starts, [first, second])
      assert.equal(f.saved().workers[0].archived, !archived)
      await f.finish()
      f.restart()
      assert.equal(await f.act(type, request), 'A')
      assert.deepEqual(f.calls, [[rpc, 'thread-A']])
      assert.equal(f.store.history(f.p).filter((e) => e.worker === 'A' && e.kind === 'worker').length, 1)
    },
  )

  test(type + ' excludes opposite actions and different same-key requests through restart', async (t) => {
    const f = fixture(t, { archived })
    const request = { id: 'A', key: id() }
    const gate = (f.client.gate = Promise.withResolvers())
    const results = Promise.allSettled([
      f.act(type, request),
      f.act(type, request),
      f.act(opposite, { id: 'A', key: 'opposite' }),
      f.act(opposite, request),
      f.act(type, { ...request, id: 'B' }),
    ])
    gate.resolve({})
    const [first, retry, other, collision, wrong] = await results
    assert.deepEqual(first, { status: 'fulfilled', value: 'A' })
    assert.deepEqual(retry, first)
    assert.equal(other.status, 'rejected')
    assert.match(other.reason.message, /already being updated/)
    assert.equal(collision.status, 'rejected')
    assert.equal(wrong.status, 'rejected')
    assert.equal(f.saved().calls['action:opposite'], undefined)
    f.restart()
    await assert.rejects(f.act(opposite, request), /different action/)
    await assert.rejects(f.act(type, { ...request, id: 'B' }), /different action/)
    assert.deepEqual(f.calls, [[rpc, 'thread-A']])
  })
}

test('an unarchive reserves its name and uses the latest lead after another worker is promoted', async (t) => {
  const f = fixture(t, { archived: true })
  const [w] = f.p.workers
  const gate = (f.client.gate = Promise.withResolvers())
  const restore = f.act('restore', { id: 'A' })
  const requests = Promise.allSettled([
    f.act('worker', { name: 'ADA', role: 'Other' }),
    f.act('editWorker', { id: 'B', name: 'Ada', role: 'Other' }),
    f.act('editWorker', { id: 'A', name: 'Ada', role: 'Changed' }),
  ])
  await f.act('editWorker', { id: 'B', name: 'Ben', role: 'Lead', lead: true, expectedLeadId: null })
  gate.resolve({})
  const results = await requests
  await restore
  assert.ok(results.every((r) => r.status === 'rejected'))
  assert.equal(f.p.workers[0], w)
  assert.equal(w.role, 'Review')
  assert.equal(w.archived, false)
  assert.equal(w.lead, false)
  assert.equal(w.profileRevision, 1)
  assert.equal(f.saved().workers[1].lead, true)
  assert.deepEqual(f.calls, [['thread/unarchive', 'thread-A']])
})

test('a rejected unarchive leaves no receipt or name reservation, and conflicts fail before RPC', async (t) => {
  const f = fixture(t, { archived: true })
  const request = { id: 'A', key: id() }
  const gate = (f.client.gate = Promise.withResolvers())
  const restore = f.act('restore', request)
  gate.reject(new Error('Not available'))
  await assert.rejects(restore, /Not available/)
  assert.equal(f.c.archiving.has(f.p.workers[0]), false)
  assert.equal(f.p.workers[0].archived, true)
  assert.deepEqual(f.p.calls, {})
  assert.equal(f.hold(), undefined)
  await f.act('worker', { name: 'Ada', role: 'Other' })
  await assert.rejects(f.act('restore', request), /already exists/)
  assert.deepEqual(f.calls, [['thread/unarchive', 'thread-A']])
})

test('rejected no-op receipt retries strictly and a saved no-op never reverses a later restore', async (t) => {
  const f = fixture(t, { archived: true })
  const request = { id: 'A', key: id() }
  f.fail(request.key)
  await assert.rejects(f.act('archive', request), /failed write/)
  f.recover()
  assert.equal(f.p.calls['action:' + request.key], undefined)
  assert.equal(await f.act('archive', request), undefined)
  await f.act('restore', { id: 'A' })
  f.restart()
  await f.act('archive', request)
  assert.equal(f.p.workers[0].archived, false)
  assert.equal(f.store.history(f.p).length, 1)
  assert.deepEqual(f.calls, [['thread/unarchive', 'thread-A']])
})

test('the remote state, event and receipt survive a fault specific to the receipt write', async (t) => {
  const f = fixture(t)
  const key = id()
  f.fail(key)
  assert.equal(await f.act('archive', { id: 'A', key }), 'A')
  assert.equal(f.p.workers[0].archived, true)
  assert.equal(f.saved().workers[0].archived, false)
  assert.deepEqual(f.store.history(f.p), [])
  f.recover()
  await f.act('retryStorage', { id: f.hold().id })
  assert.equal(f.saved().workers[0].archived, true)
  assert.equal(f.saved().calls['action:' + key].result, 'A')
  assert.deepEqual(f.store.history(f.p), f.saved().events)
  assert.equal(f.saved().events.length, 1)
  assert.deepEqual(f.calls, [['thread/archive', 'thread-A']])
})

test('unarchive joins an existing observation backlog without replacing its hold or losing either event', async (t) => {
  const f = fixture(t, { archived: true })
  const gate = (f.client.gate = Promise.withResolvers())
  const request = { id: 'A', key: id() }
  const pending = f.act('restore', request)
  f.fail()
  f.c.activity(f.p, 'B', 'reply', 'Finished elsewhere')
  const hold = f.hold()
  assert.ok(hold)
  gate.resolve({})
  assert.equal(await pending, 'A')
  assert.equal(f.hold().id, hold.id)
  assert.equal(await f.act('restore', request), 'A')
  assert.equal(f.saved().workers[0].archived, true)
  f.recover()
  await f.act('retryStorage', { id: hold.id })
  assert.equal(f.saved().workers[0].archived, false)
  assert.deepEqual(
    f.store.history(f.p).map((e) => e.text),
    ['Restored thread', 'Finished elsewhere'],
  )
  assert.deepEqual(f.calls, [['thread/unarchive', 'thread-A']])
})

test('a previous workspace receipt cannot confirm an archive or restore', async (t) => {
  const f = fixture(t)
  const request = { id: 'A', key: id() }
  await f.act('move', { ...request, x: 25, y: 35 })
  await assert.rejects(f.act('archive', request), /different action/)
  await assert.rejects(f.act('restore', request), /different action/)
  assert.equal(f.p.workers[0].archived, false)
  assert.deepEqual(f.calls, [])
})
