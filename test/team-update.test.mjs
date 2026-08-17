import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const recipient = (n) => ({ id: 'w' + n, name: 'Agent ' + n, role: 'Role ' + n })

function fixture(t, size = 3) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-team-update-'))
  const path = join(dir, 'workspace.sqlite')
  let db = new Store(path)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const project = makeProject('Team', '/fixture', 'main')
  const recipients = Array.from({ length: size }, (_, i) => recipient(i))
  project.workers = recipients.map((row) => ({ ...row, chat: [] }))
  db.save(project)
  const published = []
  const connect = () => new Coordinator(db, new EventEmitter(), () => published.push(db.load()[0]))
  let c = connect()
  const request = { type: 'sendUpdate', project: project.id, key: id(), recipients, text: 'Private update Ω' }
  return {
    request,
    published,
    send: (data = {}) => c.action({ ...request, ...data }),
    act: (type, data) => c.action({ type, project: project.id, key: id(), ...data }),
    get db() {
      return db
    },
    get c() {
      return c
    },
    get p() {
      return c.projects[0]
    },
    reopen() {
      db.close()
      db = new Store(path)
      c = connect()
    },
  }
}

test('only exact current teammates and an explicit user update can be queued', async (t) => {
  const f = fixture(t)
  const [a, b] = f.request.recipients
  const before = f.db.load()
  for (const invalid of [
    { recipients: [] },
    { recipients: [a] },
    { recipients: 'all' },
    { text: ' \n ' },
    { text: 5 },
    { text: null },
    { from: a.id },
    { files: 'a.ts' },
    { defer: true },
    { kind: 'question' },
    { recipients: [a, null] },
  ]) {
    await assert.rejects(f.send(invalid))
  }
  await assert.rejects(f.send({ recipients: [a, b, b] }), /Agent 1/)
  for (const row of [
    { ...b, id: b.name },
    { ...b, id: 'missing' },
    { ...b, name: b.name.toLowerCase() },
    { ...b, role: b.role + ' ' },
    { ...b, lead: true },
    { id: b.id, name: b.name },
  ]) {
    await assert.rejects(f.send({ recipients: [a, row] }), /Agent 1/i)
  }
  const worker = f.p.workers[1]
  f.p.workers.push({ ...worker })
  await assert.rejects(f.send(), /Agent 1/)
  f.p.workers.pop()
  f.p.demo = true
  await assert.rejects(f.send(), /real project/)
  delete f.p.demo
  assert.deepEqual(f.db.load(), before)
  assert.deepEqual(f.p, before[0])
  assert.deepEqual(f.published, [])
})

test('one save gives up to 50 recipients separate linked receipts and a single retriable result', async (t) => {
  const f = fixture(t, 51)
  await assert.rejects(f.send(), /50/)
  f.p.events = Array.from({ length: 180 }, (_, i) => ({ id: id(), at: 180 - i, kind: 'note', text: 'Prior' }))
  f.db.save(f.p, [...f.p.events].reverse())
  const recipients = f.request.recipients.slice(1).reverse()
  const save = t.mock.method(f.db, 'save')
  const [first, retry] = await Promise.all([f.send({ recipients }), f.send({ recipients })])
  assert.equal(first, retry)
  assert.equal(save.mock.callCount(), 1)
  assert.equal(f.published.length, 1)
  const [saved] = f.published
  assert.deepEqual(f.p, saved)
  assert.equal(saved.messages.length, 50)
  const update = saved.messages[0].updateId
  assert.ok(update)
  assert.equal(first, saved.messages[0].id)
  assert.equal(saved.events.length, 200)
  assert.equal(f.db.history(f.p).length, 230)
  assert.deepEqual(f.db.history(f.p).slice(0, 200), saved.events)
  const ids = [f.request.key, update]
  for (const [i, m] of saved.messages.entries()) {
    const e = saved.events[i]
    ids.push(m.id, e.id)
    assert.equal(m.updateId, update)
    assert.equal(m.to, recipients[i].id)
    assert.deepEqual([m.kind, m.state, m.createdByUser, m.defer], ['message', 'sent', true, true])
    assert.deepEqual([m.from, m.files, m.task, m.replyTo], [undefined, undefined, undefined, undefined])
    assert.deepEqual([e.kind, e.worker, e.ref], ['message', m.to, m.id])
  }
  assert.equal(new Set(ids).size, ids.length)
  assert.equal(JSON.stringify([saved.calls, saved.events]).includes(f.request.text), false)
  const receipt = saved.calls['action:' + f.request.key]
  assert.equal(receipt.result, first)
  assert.match(receipt.updateRequest, /^[0-9a-f]{64}$/)
  assert.equal(f.c.snapshot().projects[0].calls, undefined)
})

for (const limit of ['count', 'bytes'])
  test('the last recipient’s ' + limit + ' limit rejects the entire update', async (t) => {
    const f = fixture(t)
    const to = 'w2'
    const message = { kind: 'message', to, defer: true, text: 'Already queued' }
    const ids = []
    if (limit === 'count') {
      for (let n = 0; n < 8; n++) ids.push(await f.act('message', message))
    } else await f.act('message', { ...message, text: 'é', files: 'x', remaining: 'y' })
    const before = structuredClone(f.p)
    const text = limit === 'count' ? 'Next' : '🧭'.repeat(4095)
    const tooMuch = limit === 'count' ? text : text + 'x'
    await assert.rejects(f.send({ text: tooMuch }), /Agent 2.*16 KiB/)
    assert.deepEqual(f.p, before)
    assert.equal(f.db.load()[0].messages.length, before.messages.length)
    if (ids.length) await f.act('dismissDeferred', { id: ids[0] })
    const first = await f.send({ text })
    f.reopen()
    assert.equal(await f.send({ text }), first)
    await assert.rejects(f.send({ text: 'x', key: id() }), /Agent 2/)
    assert.equal(f.p.messages.length, before.messages.length + 3)
  })

test('failed writes leave all recipients and the request key unchanged across restart', async (t) => {
  const f = fixture(t)
  const before = f.db.load()
  f.db.db.exec(`CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON projects
   WHEN instr(NEW.data, '"action:${f.request.key}"') > 0
   BEGIN SELECT RAISE(ABORT,'receipt unavailable'); END`)
  await assert.rejects(f.send(), /receipt unavailable/)
  f.db.db.exec('DROP TRIGGER fail_receipt')
  assert.deepEqual(f.p, before[0])
  f.db.db.exec(`CREATE TEMP TRIGGER abort_second AFTER INSERT ON history
   WHEN (SELECT count(*) FROM history)=2
   BEGIN SELECT RAISE(ABORT,'second event rejected'); END`)
  await assert.rejects(f.send(), /second event rejected/)
  assert.deepEqual(f.db.load(), before)
  assert.deepEqual(f.p, before[0])
  assert.deepEqual(f.db.history(f.p), [])
  assert.deepEqual(f.published, [])
  f.reopen()
  const first = await f.send()
  assert.equal(f.p.messages.length, 3)
  assert.equal(f.db.history(f.p).length, 3)
  await f.act('dismissDeferred', { id: first })
  await f.act('editWorker', { ...recipient(1), role: 'Changed' })
  f.reopen()
  const stored = f.db.load()
  const recipients = f.request.recipients.map(({ id, name, role }) => ({ role, name, id }))
  assert.equal(await f.send({ recipients }), first)
  for (const data of [
    { text: 'Different' },
    { recipients: [...recipients].reverse() },
    { recipients: recipients.slice(1) },
    { recipients: [recipient(0), { ...recipient(1), role: 'Changed' }, recipient(2)] },
    { task: 'extra' },
  ]) {
    await assert.rejects(f.send(data))
  }
  await assert.rejects(
    f.act('message', { key: f.request.key, to: 'w1', kind: 'message', text: 'Other' }),
    /request key/,
  )
  await assert.rejects(f.send({ key: id() }), /Agent 1/)
  assert.deepEqual(f.db.load(), stored)
  assert.equal(f.p.messages.find((m) => m.id === first).dismissed, true)
})

test('a storage hold allows replay but keeps newer updates behind pending history', async (t) => {
  const f = fixture(t)
  const first = await f.send()
  f.db.db.exec(`CREATE TEMP TRIGGER fault BEFORE INSERT ON history
   BEGIN SELECT RAISE(ABORT,'activity unavailable'); END`)
  f.c.activity(f.p, 'w0', 'note', 'Observed')
  f.db.db.exec('DROP TRIGGER fault')
  const { storageHold } = f.c.snapshot().projects[0]
  const key = id()
  const before = f.db.load()
  assert.equal(await f.send(), first)
  await assert.rejects(f.send({ key }), /Retry saving/)
  assert.deepEqual(f.db.load(), before)
  assert.equal(f.p.calls['action:' + key], undefined)
  await f.act('retryStorage', { id: storageHold.id })
  await f.send({ key })
  f.reopen()
  assert.equal(f.p.messages.length, 6)
  assert.equal(f.p.events[3].text, 'Observed')
  assert.deepEqual(f.db.history(f.p), f.p.events)
})

test('an in-flight archive excludes that worker and reserves its mutation key', async (t) => {
  const f = fixture(t)
  const gate = Promise.withResolvers()
  f.c.client.rpc = async (method) => {
    assert.equal(method, 'thread/archive')
    return gate.promise
  }
  f.p.workers[2].codex = 'synthetic'
  const archive = f.act('archive', { id: 'w2', key: f.request.key })
  await assert.rejects(f.send({ key: id() }), /Agent 2/)
  const recipients = f.request.recipients.slice(0, 2)
  await assert.rejects(f.send({ recipients }), /request key/)
  gate.resolve({})
  await archive
  await assert.rejects(f.send({ recipients }), /request key/)
  await assert.rejects(f.send({ key: id() }), /Agent 2/)
  assert.deepEqual(f.p.messages, [])
})

test('a returned copy ID cannot masquerade as the receipt for a single send', async (t) => {
  const f = fixture(t)
  const first = await f.send()
  const message = { to: 'w1', kind: 'message', text: 'One teammate only', defer: true }
  await assert.rejects(f.act('message', { ...message, key: first }), /request key/)
  const key = id()
  assert.equal(await f.act('message', { ...message, key }), key)
  assert.equal(await f.act('message', { ...message, key }), key)
  assert.equal(f.p.messages.filter((m) => m.text === message.text).length, 1)
  await assert.rejects(f.send({ key }), /request key/)
})

test('a rejected send leaves no message, while legacy sends without receipts keep their request key across restart', async (t) => {
  const f = fixture(t)
  const { key } = f.request
  const message = { key, to: 'w1', kind: 'message', text: 'One teammate only', defer: true }
  f.db.db.exec(`CREATE TEMP TRIGGER fault BEFORE INSERT ON projects
   WHEN instr(NEW.data, '"action:${key}"') > 0
   BEGIN SELECT RAISE(ABORT,'receipt unavailable'); END`)
  await assert.rejects(f.act('message', message), /receipt unavailable/)
  f.reopen()
  assert.deepEqual(f.p.messages, [])
  assert.equal(f.p.calls['action:' + key], undefined)
  // Older releases could save the message before writing the receipt.
  // Re-create that stored state without relying on a partial commit.
  assert.equal(await f.act('message', message), key)
  delete f.p.calls['action:' + key]
  f.db.save(f.p)
  f.reopen()
  assert.equal(f.p.calls['action:' + key], undefined)
  await assert.rejects(f.send(), /request key/)
  assert.equal(await f.act('message', message), key)
  assert.deepEqual(
    f.p.messages.map((m) => m.text),
    [message.text],
  )
})
