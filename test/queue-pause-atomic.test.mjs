import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { pauseQueue } from '../server/queue-pause.mjs'
import { recipientResumeVersion } from '../server/recipient-resume.mjs'
import { Store, makeProject, id } from '../server/store.mjs'

function fixture(t, type) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Pause recovery', '/fixture', 'main')
  p.workers = [{ id: 'api', name: 'Ada', role: 'Engineer', codex: 'api', chat: [] }]
  db.save(p)
  const starts = [],
    notices = []
  let c, client
  const restart = async () => {
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true, async refreshAccount() {} })
    client.rpc = async (method, { threadId }) => {
      assert.equal(method, 'turn/start')
      starts.push(threadId)
      return { turn: { id: id() } }
    }
    c = new Coordinator(db, client, () => notices.push(db.load()[0]), {
      observeCheckout: () => ({ dirty: false }),
    })
    c.bind = async () => client.bind?.promise
    client.emit('ready')
    await flush()
  }
  const request = (paused, expectedRevision) => ({
    type,
    paused,
    expectedRevision,
    key: id(),
    ...(type === 'pauseWorker' && { worker: 'api' }),
  })
  const act = async (data) => {
    const result = await c.action({ key: id(), project: p.id, ...data })
    await flush()
    return result
  }
  const state = (project = c.projects[0]) =>
    type === 'pauseWorker'
      ? [!!project.workers[0].queuePaused, project.workers[0].queueRevision ?? 0]
      : [!!project.paused, project.queueRevision ?? 0]
  const assign = () => act({ type: 'task', worker: 'api', title: 'Review release' })
  return {
    db,
    notices,
    starts,
    restart,
    request,
    act,
    state,
    assign,
    get c() {
      return c
    },
    get client() {
      return client
    },
  }
}

for (const type of ['pauseWorker', 'pause']) {
  test(type + ' keeps a rejected resume paused through reconnect and restart', async (t) => {
    const f = fixture(t, type)
    await f.restart()
    await f.act(f.request(true, 0))
    await f.assign()
    const resume = f.request(false, 1)
    const before = f.db.load()
    const visible = structuredClone(f.c.snapshot().projects[0].events)
    const history = f.db.history(before[0])
    const publishes = f.notices.length
    const pump = t.mock.method(f.c, 'pump')
    // The projects row has already been inserted when history aborts.
    f.db.db.exec(`CREATE TEMP TRIGGER fail_settings BEFORE INSERT ON history
      WHEN json_extract(NEW.event,'$.kind')='settings'
      BEGIN SELECT RAISE(ABORT,'settings unavailable'); END;`)
    await assert.rejects(f.act(resume), /settings unavailable/)
    f.db.db.exec('DROP TRIGGER fail_settings')
    assert.equal(f.notices.length, publishes)
    assert.equal(pump.mock.callCount(), 0)
    assert.deepEqual(f.db.load(), before)
    assert.deepEqual(f.db.history(before[0]), history)
    await f.act({ type: 'reconnect' })
    assert.deepEqual(f.starts, [])
    assert.deepEqual(f.state(), [true, 1])
    assert.deepEqual(f.c.snapshot().projects[0].events, visible)
    await f.restart()
    assert.deepEqual(f.state(), [true, 1])
    assert.deepEqual(f.starts, [])
    await f.act(resume)
    assert.deepEqual(f.starts, ['api'])
    assert.deepEqual(f.state(), [false, 2])
  })

  test(type + ' cannot commit a pause without its request receipt', async (t) => {
    const f = fixture(t, type)
    await f.restart()
    const pause = f.request(true, 0)
    const before = f.db.load()
    const notices = f.notices.length
    // Reject only the receipt write. Saving the event in a separate
    // transaction first would publish a pause that the requester never got.
    f.db.db.exec(`CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON projects
      WHEN instr(NEW.data,'"action:${pause.key}"') > 0
      BEGIN SELECT RAISE(ABORT,'receipt unavailable'); END;`)
    await assert.rejects(f.act(pause), /receipt unavailable/)
    f.db.db.exec('DROP TRIGGER fail_receipt')
    assert.deepEqual(f.db.load(), before)
    assert.deepEqual(f.db.history(before[0]), [])
    assert.equal(f.notices.length, notices)
    assert.deepEqual(f.state(), [false, 0])
    await f.act(pause)
    assert.deepEqual(f.state(), [true, 1])
  })

  test(
    type + ' saves its event and response before publishing without replacing the live worker',
    async (t) => {
      const f = fixture(t, type)
      await f.restart()
      const pending = (f.client.bind = Promise.withResolvers())
      await f.assign()
      const [worker] = f.c.projects[0].workers
      const run = worker.run
      const pause = f.request(true, 0)
      const op = 'action:' + pause.key
      const notices = f.notices.length
      const saves = t.mock.method(f.db, 'save')
      const results = await Promise.all([f.act(pause), f.act(pause)])
      assert.deepEqual(results, type === 'pauseWorker' ? ['api', 'api'] : [undefined, undefined])
      assert.equal(saves.mock.callCount(), 1)
      assert.equal(f.notices.length, notices + 1)
      const durable = f.notices.at(-1)
      assert.ok(durable.calls[op])
      assert.deepEqual(f.state(durable), [true, 1])
      assert.equal(durable.events[0].kind, 'settings')
      assert.deepEqual(f.db.history(durable)[0], durable.events[0])
      assert.equal(f.c.projects[0].workers[0], worker)
      assert.equal(worker.run, run)
      pending.resolve()
      await flush()
      assert.equal(worker.run, null)
      assert.deepEqual(f.starts, [])
      await f.act(f.request(false, 1))
      assert.deepEqual(f.starts, ['api'])
    },
  )

  test(type + ' rejects delayed resumes after another tab resumed and paused the queue', async (t) => {
    const f = fixture(t, type)
    await f.restart()
    await f.act(f.request(true, 0))
    const delayed = f.request(false, 1)
    const accepted = f.request(false, 1)
    await f.act(accepted)
    const noop = f.request(false, 2)
    await f.act(noop)
    await f.act(f.request(true, 2))
    await f.assign()
    await f.restart()
    const before = f.db.load()
    await f.act(accepted)
    await f.act(noop)
    await assert.rejects(f.act(delayed), /queue changed/i)
    await assert.rejects(f.act({ ...accepted, paused: true }))
    await assert.rejects(f.act({ key: accepted.key, type: 'task', worker: 'api', title: 'Different action' }))
    assert.deepEqual(f.db.load(), before)
    assert.deepEqual(f.state(), [true, 3])
    assert.deepEqual(f.starts, [])
    assert.equal(f.db.history(before[0]).filter((e) => e.kind === 'settings').length, 3)
  })
}

test('project queue requires a boolean and validates supplied revisions, including after legacy requests', async (t) => {
  const f = fixture(t, 'pause')
  await f.restart()
  await f.act({ type: 'pause', paused: true })
  for (const invalid of [
    { paused: 0 },
    { paused: null },
    { paused: undefined },
    { expectedRevision: null },
    { expectedRevision: '1' },
    { expectedRevision: 0 },
  ])
    await assert.rejects(f.act({ ...f.request(false, 1), ...invalid }))
  assert.deepEqual(f.state(), [true, 1])
  await f.act({ type: 'pause', paused: false })
  assert.deepEqual(f.state(), [false, 2])
})

test('receipt resume commits once and cannot be replayed against another message or a later pause', async (t) => {
  const f = fixture(t, 'pauseWorker')
  await f.restart()
  const pause = f.request(true, 0)
  await f.act(pause)
  const message = await f.act({ type: 'message', to: 'api', kind: 'message', text: 'Check totals' })
  const [p] = f.c.projects
  const request = {
    type: 'resumeRecipient',
    project: p.id,
    worker: 'api',
    id: message,
    key: id(),
    expectedVersion: recipientResumeVersion(f.c, p, 'api', message),
  }
  const resume = (changes = {}) => {
    const a = { ...request, ...changes }
    return pauseQueue(f.c, f.c.projects[0], a, a.key)
  }
  const before = f.db.load()
  for (const invalid of [
    { paused: false },
    { expectedRevision: 1 },
    { expectedVersion: undefined },
    { expectedVersion: '0'.repeat(64) },
    { id: 'missing' },
    { key: pause.key },
  ])
    assert.throws(() => resume(invalid))
  const [recipient] = p.workers
  f.c.archiving.add(recipient)
  assert.throws(() => resume(), /Restore the agent/)
  f.c.archiving.delete(recipient)
  p.workers.push({ ...recipient })
  assert.throws(() => resume(), /one active agent/)
  p.workers.pop()
  f.db.db.exec(`CREATE TEMP TRIGGER reject_resume BEFORE INSERT ON history
    WHEN json_extract(NEW.event,'$.kind')='settings'
    BEGIN SELECT RAISE(ABORT,'settings unavailable'); END;`)
  assert.throws(() => resume(), /settings unavailable/)
  f.db.db.exec('DROP TRIGGER reject_resume')
  assert.deepEqual(f.db.load(), before)
  assert.deepEqual(f.state(), [true, 1])
  assert.deepEqual(f.starts, [])
  assert.equal(resume(), 'api')
  assert.equal(resume(), 'api')
  await flush()
  assert.deepEqual(f.starts, ['api'])
  assert.deepEqual(f.state(), [false, 2])
  assert.equal(p.messages[0].state, 'received')
  await f.act(f.request(true, 2))
  await f.restart()
  const after = f.db.load()
  assert.equal(resume(), 'api')
  assert.throws(() => resume({ key: id() }), /changed/)
  for (const change of [{ id: 'other' }, { worker: 'other' }, { expectedVersion: '0'.repeat(64) }])
    assert.throws(() => resume(change), /different action/)
  await assert.rejects(f.act({ ...f.request(false, 3), key: request.key }), /different action/)
  await assert.rejects(
    f.act({ type: 'task', worker: 'api', title: 'Other', key: request.key }),
    /queue action/,
  )
  assert.deepEqual(f.db.load(), after)
  assert.deepEqual(f.state(), [true, 3])
  assert.deepEqual(f.starts, ['api'])
})
