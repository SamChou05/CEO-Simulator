import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

async function fixture(t, restored) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Steering', '/fixture', 'main')
  seed.workers = ['A', 'B'].map((name) => ({ name, id: name, codex: name, chat: [] }))
  db.save(restored ?? seed)
  const client = Object.assign(new Codex(), { online: true, signedIn: true })
  const starts = [],
    steers = []
  client.rpc = async (method, data) => {
    if (method === 'turn/start') {
      starts.push(data)
      return { turn: { id: id() } }
    }
    if (method === 'turn/steer') {
      steers.push(data)
      if (client.reply) return client.reply(data)
      return { turnId: data.expectedTurnId }
    }
    return {}
  }
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async () => {}
  const [p] = c.projects
  const [w] = p.workers
  const act = (type, fields) => c.action({ type, project: p.id, key: id(), ...fields })
  const start = async () => {
    const task = await act('task', { worker: 'A', title: 'Check the release' })
    await flush()
    return task
  }
  if (!restored) await start()
  const send = (fields) => act('chat', fields)
  const draft = () => ({ key: id(), worker: 'A', expectedTurnId: w.run.turn, text: 'Check the schema' })
  const saved = () => db.load()[0]
  const finish = () => c.finish(p, w, { id: w.run.turn, status: 'completed' })
  const receipt = (a, project = saved()) => project.calls['action:' + a.key]?.steer
  const hold = () => c.snapshot().projects[0].storageHold
  return { c, p, w, db, client, starts, steers, act, start, send, draft, saved, finish, receipt, hold }
}

test('same-key requests share one durable reservation and reject changed text, worker or turn', async (t) => {
  const f = await fixture(t)
  const draft = f.draft()
  const gate = Promise.withResolvers()
  f.client.reply = () => gate.promise
  const first = f.send(draft)
  const pending = f.receipt(draft)
  assert.equal(pending.state, 'pending')
  assert.equal(pending.attempt, f.w.run.key)
  assert.equal(pending.turn, draft.expectedTurnId)
  assert.equal(pending.message, f.steers[0].clientUserMessageId)
  assert.ok(!JSON.stringify(pending).includes(draft.text))
  const second = f.send(draft)
  const conflicts = async () => {
    for (const fields of [
      { text: 'Other change' },
      { worker: 'B' },
      { expectedTurnId: id() },
      { type: 'task', title: 'Other task' },
    ])
      await assert.rejects(f.send({ ...draft, ...fields }), /different steering message/)
  }
  await conflicts()
  gate.resolve({ turnId: draft.expectedTurnId })
  assert.deepEqual(await Promise.all([first, second]), [undefined, undefined])
  await conflicts()
  assert.equal(f.steers.length, 1)
  assert.equal(f.receipt(draft).state, 'accepted')
  assert.equal(f.w.chat.filter((x) => x.id === pending.message).length, 1)
  assert.equal(f.c.snapshot().projects[0].calls, undefined)
  await f.finish()
  const next = await f.start()
  await f.send(draft)
  assert.equal(f.w.run.task, next)
  assert.equal(f.steers.length, 1)
  const restarted = await fixture(t, f.saved())
  await restarted.send(draft)
  assert.equal(restarted.steers.length, 0)
  assert.equal(restarted.starts.length, 0)
})

test('a failed reservation does not send, wedge the steering lock or consume the request', async (t) => {
  const f = await fixture(t)
  const draft = f.draft()
  f.db.db.exec(
    `CREATE TEMP TRIGGER fail BEFORE INSERT ON projects BEGIN SELECT RAISE(ABORT, 'Write failed'); END`,
  )
  await assert.rejects(f.send(draft), /Write failed/)
  assert.equal(f.steers.length, 0)
  assert.equal(f.receipt(draft, f.p), undefined)
  assert.ok(!f.w.run.steering)
  f.db.db.exec('DROP TRIGGER fail')
  await f.send(draft)
  assert.equal(f.steers.length, 1)
})

test('an acknowledged steer survives a failed activity write without allowing another delivery under the hold', async (t) => {
  const f = await fixture(t)
  const draft = f.draft()
  f.db.db
    .exec(`CREATE TEMP TRIGGER fail BEFORE INSERT ON history WHEN json_extract(NEW.event,'$.kind')='steer'
    BEGIN SELECT RAISE(ABORT,'Activity failed'); END`)
  await f.send(draft)
  const hold = f.hold()
  assert.ok(hold)
  assert.equal(f.receipt(draft).state, 'pending')
  assert.equal(f.receipt(draft, f.p).state, 'accepted')
  assert.equal(f.w.chat.filter((x) => x.text === draft.text).length, 1)
  await f.send(draft)
  assert.equal(f.steers.length, 1)
  const other = f.draft()
  f.db.db.exec('DROP TRIGGER fail')
  await assert.rejects(f.send(other), /storage warning/)
  assert.deepEqual(f.hold(), hold)
  assert.equal(f.steers.length, 1)
  const crash = await fixture(t, f.saved())
  await assert.rejects(crash.send(draft), /uncertain/)
  assert.equal(crash.steers.length, 0)
  assert.ok(crash.p.events.some((e) => e.kind === 'warning' && /uncertain/.test(e.text)))
  await f.act('retryStorage', { id: hold.id })
  assert.equal(f.receipt(draft).state, 'accepted')
  assert.equal(f.db.history(f.p).filter((e) => e.kind === 'steer').length, 1)
  await f.send(draft)
  assert.equal(f.steers.length, 1)
  await f.send(other)
  assert.equal(f.steers.length, 2)
})

test('a real transport timeout never retries automatically or by replaying the same draft', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = await fixture(t)
  const draft = f.draft()
  const packets = []
  f.client.send = (packet) => packets.push(packet)
  f.client.reply = (params) => Codex.prototype.rpc.call(f.client, 'turn/steer', params)
  const first = assert.rejects(f.send(draft), /uncertain/)
  t.mock.timers.tick(45000)
  await first
  assert.equal(f.receipt(draft).state, 'uncertain')
  assert.ok(!f.w.run.steering)
  assert.ok(!f.w.chat.some((c) => c.text === draft.text))
  assert.ok(!JSON.stringify(f.db.history(f.p)).includes(draft.text))
  await assert.rejects(f.send(draft), /uncertain/)
  assert.equal(packets.length, 1)
  delete f.client.reply
  await f.send({ ...f.draft(), text: 'Inspect current changes only' })
  assert.equal(f.steers.length, 2)
  await assert.rejects(f.send(draft), /uncertain/)
  await f.finish()
  const recovered = await fixture(t, f.saved())
  await assert.rejects(recovered.send(draft), /uncertain/)
  assert.equal(recovered.p.events.filter((e) => /uncertain/.test(e.text)).length, 1)
  assert.deepEqual(recovered.steers, [])
})

test('explicit Codex rejection permits retry on the exact same turn only', async (t) => {
  const f = await fixture(t)
  const reject = () => {
    throw Object.assign(new Error('Provider-only detail'), { code: 'CODEX_RPC_REJECTED' })
  }
  f.client.reply = reject
  const draft = f.draft()
  await assert.rejects(f.send(draft), /Codex rejected/)
  assert.equal(f.receipt(draft).state, 'rejected')
  assert.ok(!JSON.stringify(f.p).includes('Provider-only detail'))
  await assert.rejects(f.send({ ...draft, text: 'Other work' }), /different steering message/)
  delete f.client.reply
  await f.send(draft)
  await f.send(draft)
  assert.equal(f.steers.length, 2)
  assert.equal(f.receipt(draft).state, 'accepted')
  const legacy = { ...f.draft(), expectedTurnId: undefined }
  f.client.reply = reject
  await assert.rejects(f.send(legacy), /Codex rejected/)
  await f.finish()
  await assert.rejects(f.send(legacy), /original turn ended/)
  assert.equal(f.p.tasks.length, 1)
  await f.start()
  await assert.rejects(f.send(legacy), /original turn ended/)
  assert.equal(f.steers.length, 3)
})

test('wrong-turn acknowledgement and transport ambiguity never create false accepted chat lines', async (t) => {
  const f = await fixture(t)
  for (const reply of [
    () => ({ turnId: id() }),
    () => {
      throw new Error('Connection reset')
    },
  ]) {
    const draft = f.draft()
    f.client.reply = reply
    await assert.rejects(f.send(draft), /uncertain/)
    await assert.rejects(f.send(draft), /uncertain/)
    assert.equal(f.receipt(draft).state, 'uncertain')
    assert.equal(
      f.w.chat.some((c) => c.text === draft.text),
      false,
    )
  }
  assert.equal(f.steers.length, 2)
})

test('disconnect retires a pending steer once and a late reply cannot mutate the resumed attempt', async (t) => {
  const f = await fixture(t)
  const draft = f.draft()
  const gate = Promise.withResolvers()
  f.client.reply = () => gate.promise
  const result = assert.rejects(f.send(draft), /uncertain/)
  const task = f.w.run.task
  f.client.online = false
  f.client.emit('offline', 'Disconnected')
  assert.equal(f.receipt(draft).state, 'uncertain')
  await assert.rejects(f.send(draft), /uncertain/)
  f.client.online = true
  await f.act('resume', { id: task })
  await flush()
  assert.notEqual(f.w.run.turn, draft.expectedTurnId)
  const next = Promise.withResolvers()
  f.client.reply = () => next.promise
  const newDraft = { ...f.draft(), text: 'A separate instruction' }
  const newer = f.send(newDraft)
  gate.resolve({ turnId: draft.expectedTurnId })
  await result
  assert.equal(f.w.run.steering, true)
  assert.ok(!f.w.chat.some((c) => c.text === draft.text))
  assert.equal(f.db.history(f.p).filter((e) => /uncertain/.test(e.text)).length, 1)
  next.resolve({ turnId: newDraft.expectedTurnId })
  await newer
  assert.equal(f.receipt(newDraft).state, 'accepted')
  assert.equal(f.receipt(draft).state, 'uncertain')
  assert.equal(f.steers.length, 2)
})

test('a late accepted steer never clears another active turn’s delivery lock', async (t) => {
  const f = await fixture(t)
  const draft = f.draft()
  const gate = Promise.withResolvers()
  f.client.reply = () => gate.promise
  const older = f.send(draft)
  await f.finish()
  await f.start()
  const second = Promise.withResolvers()
  f.client.reply = () => second.promise
  const newer = { ...f.draft(), text: 'Review only' }
  const active = f.send(newer)
  gate.resolve({ turnId: draft.expectedTurnId })
  await older
  assert.equal(f.w.run.steering, true)
  assert.equal(f.receipt(draft).state, 'accepted')
  assert.equal(f.receipt(newer).state, 'pending')
  await assert.rejects(f.send(f.draft()), /finish connecting/)
  second.resolve({ turnId: newer.expectedTurnId })
  await active
  assert.equal(f.steers.length, 2)
  assert.equal(f.receipt(newer).state, 'accepted')
})
