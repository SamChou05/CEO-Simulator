// SQLite, the actual coordinator and local worker identities. No provider calls.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { completionEndpoints } from '../server/completion-address.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

function fixture(t, count = 3) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Team', '/fixture', 'main')
  project.paused = true
  project.workers = Array.from({ length: count }, (_, i) => ({
    id: 'w' + i,
    name: 'A' + i,
    role: 'Dev',
    chat: [],
  }))
  db.save(project)
  function boot() {
    const client = new EventEmitter()
    const c = new Coordinator(db, client)
    const [p] = c.projects
    function rule(a, b, changes) {
      const from = p.workers[a]
      const to = p.workers[b]
      return {
        from: from.id,
        to: to.id,
        endpoints: completionEndpoints(from, to),
        expectedRule: null,
        note: '',
        includeResult: false,
        defer: true,
        ...changes,
      }
    }
    const act = (type, data) => c.action({ type, project: p.id, key: id(), ...data })
    const create = (rules, key = id()) => act('createCompletionRules', { rules, key })
    return { db, client, c, p, rule, act, create, boot }
  }
  return boot()
}

test('accepting a result during archive logs the skipped recipient and queues the other route once', async (t) => {
  const { db, client, c, p, rule, act, create, boot } = fixture(t)
  const [sender, leaving, other] = p.workers
  leaving.codex = 'thread'
  const pending = Promise.withResolvers()
  Object.assign(client, {
    online: true,
    signedIn: true,
    rpc(method) {
      assert.equal(method, 'thread/archive')
      return pending.promise
    },
  })
  await create([rule(0, 1, { includeResult: true }), rule(0, 2)])
  const key = await act('task', { worker: sender.id, title: 'Build', review: true })
  const task = p.tasks.find((row) => row.id === key)
  task.status = 'working'
  c.complete(p, sender, task, 'Private report')
  const archive = assert.rejects(act('archive', { id: leaving.id }), /Archive failed/)
  await new Promise((resolve) => setImmediate(resolve))
  assert.ok(c.archiving.has(leaving))
  const accept = { key: id(), id: p.issues[0].id, answer: 'Accept result' }
  await act('resolve', accept)
  pending.reject(Error('Archive failed'))
  await archive
  const next = boot()
  await next.act('resolve', accept)
  const [saved] = db.load()
  assert.equal(saved.completionRules.length, 2)
  assert.deepEqual(
    saved.messages.map((m) => m.to),
    [other.id],
  )
  assert.doesNotMatch(saved.messages[0].text, /Private report/)
  const skipped = db.history(saved).filter((e) => e.ref === key && e.text.startsWith('Skipped'))
  assert.equal(skipped.length, 1)
  assert.equal(skipped[0].worker, sender.id)
  assert.equal(skipped[0].text, 'Skipped automatic update to ' + leaving.name)
  assert.match(skipped[0].detail, /being archived/)
  assert.deepEqual(skipped[0].completionSkip, {
    rule: saved.completionRules[0].id,
    origin: saved.completionRules[0].id,
    to: leaving.id,
    fromAccount: 'default',
    toAccount: 'default',
    reason: 'archive',
  })
})

test('restored rule IDs and lineages must be unique even across different routes', async (t) => {
  const { db, rule, act, create, boot } = fixture(t, 4)
  const ids = await create([rule(0, 1), rule(0, 2), rule(0, 3)])
  for (const to of [1, 2])
    await act('completionRule', rule(0, to, { expectedRule: ids[to - 1], includeResult: true }))
  await act('task', { worker: 'w0', title: 'Build' })
  const [saved] = db.load()
  function finish(project) {
    db.save(project)
    const { c, p } = boot()
    p.tasks[0].status = 'working'
    c.complete(p, p.workers[0], p.tasks[0], 'Private report')
    return db.load()[0].messages
  }
  const valid = finish(saved)
  assert.equal(valid.length, 3)
  for (const [i, origin] of ids.entries()) {
    const m = valid.find((row) => row.completionRule === origin)
    assert.equal(m.to, 'w' + (i + 1))
    assert.equal(m.text.includes('Private report'), i < 2)
  }
  const first = saved.completionRules.find((r) => r.to === 'w1')
  for (const conflict of [
    { id: first.id },
    { origin: first.origin },
    { id: first.origin },
    { origin: first.id, from: 'w3', paused: true },
  ]) {
    const copy = structuredClone(saved)
    Object.assign(
      copy.completionRules.find((r) => r.to === 'w2'),
      conflict,
    )
    const rows = finish(copy)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].to, 'w3')
    assert.doesNotMatch(rows[0].text, /Private report/)
  }
})

test('one reviewed batch commits in order once, never editing existing routes or starting work', async (t) => {
  const { db, c, p, rule, act, create, boot } = fixture(t)
  const existing = await act('completionRule', rule(2, 0, { paused: true }))
  const prior = p.completionRules[0]
  const rules = [
    rule(0, 1, { titleContains: '  bug ', note: '  Review carefully. ', includeResult: true }),
    rule(1, 0, { defer: false, titleContains: null }),
    rule(0, 2),
  ]
  const key = id()
  const pump = t.mock.method(c, 'pump')
  const save = t.mock.method(db, 'save')
  const publish = t.mock.method(c, 'changed')
  const [ids, replay] = await Promise.all([create(rules, key), create(structuredClone(rules), key)])
  assert.equal(new Set([...ids, existing]).size, 4)
  assert.deepEqual(replay, ids)
  assert.equal(save.mock.callCount(), 1)
  assert.equal(publish.mock.callCount(), 1)
  assert.equal(pump.mock.callCount(), 0)
  assert.equal(p.completionRules[0], prior)
  assert.deepEqual(
    p.completionRules.map((r) => r.id),
    [existing, ...ids],
  )
  assert.deepEqual(
    p.completionRules.slice(1),
    rules.map(({ from, to, defer, includeResult, note, titleContains }, i) => ({
      id: ids[i],
      from,
      to,
      fromAccount: 'default',
      toAccount: 'default',
      defer,
      includeResult,
      note: note.trim(),
      ...(titleContains && { titleContains: titleContains.trim() }),
    })),
  )
  assert.ok(!p.tasks.length && !p.messages.length)
  assert.equal(db.history(p).filter((e) => e.text === 'Added 3 completion rules').length, 1)
  const next = boot()
  await next.act('completionRule', { ...rules[0], expectedRule: ids[0], remove: true })
  assert.deepEqual(await next.create(rules, key), ids)
  assert.deepEqual(
    next.p.completionRules.map((r) => r.id),
    [existing, ...ids.slice(1)],
  )
  await assert.rejects(next.create([...rules].reverse(), key), /different action/)
  await assert.rejects(
    next.create([rules[0], { ...rules[1], defer: true }, rules[2]], key),
    /different action/,
  )
  await assert.rejects(next.create(rules), /already exists/)
  assert.equal(next.p.completionRules.length, 3)
})

test('every row must describe a new, distinct direction and use the exact reviewed agents and fields', async (t) => {
  const { db, p, rule, act, create } = fixture(t)
  const first = rule(0, 1)
  const second = rule(1, 2)
  await act('completionRule', rule(2, 0, { paused: true }))
  const write = t.mock.method(db, 'save')
  await assert.rejects(create([]), /two new/)
  await assert.rejects(create([first]), /two new/)
  await assert.rejects(act('createCompletionRules', { rules: [first, second], remove: true }), /two new/)
  for (const bad of [
    null,
    first,
    rule(2, 2),
    rule(2, 0),
    { ...second, to: 'unknown' },
    { ...second, endpoints: first.endpoints },
    { ...second, expectedRule: undefined },
    { ...second, expectedRule: id() },
    { ...second, remove: true },
    { ...second, paused: false },
    { ...second, id: id() },
    { ...second, origin: id() },
    { ...second, fromAccount: 'work' },
    { ...second, titleContains: 'x'.repeat(101) },
    { ...second, titleContains: '\n' },
    { ...second, titleContains: '' },
    { ...second, note: 'x'.repeat(501) },
    { ...second, note: '\ud800' },
    { ...second, includeResult: 'yes' },
    { ...second, defer: 0 },
  ])
    await assert.rejects(create([first, bad]))
  const target = p.workers[2]
  target.name = 'Renamed'
  await assert.rejects(create([first, second]), /agents changed/)
  target.name = 'A2'
  target.accountId = 'another'
  await assert.rejects(create([first, second]), /agents changed/)
  delete target.accountId
  target.codex = 'acct:work:another'
  await assert.rejects(create([first, second]), /accounts/)
  delete target.codex
  target.provider = 'claude'
  await assert.rejects(create([first, second]), /available/)
  delete target.provider
  target.archived = true
  await assert.rejects(create([first, second]), /available/)
  target.archived = false
  p.workers.push({ ...target, archived: true })
  await assert.rejects(create([first, second]), /available/)
  assert.equal(write.mock.callCount(), 0)
  assert.equal(p.completionRules.length, 1)
  assert.equal(db.load()[0].completionRules.length, 1)
})

test('a storage hold or failed batch write cannot publish any rule, history or retry receipt', async (t) => {
  const { db, p, c, rule, act, create } = fixture(t)
  const rules = [rule(0, 1), rule(0, 2)]
  const key = id()
  const publish = t.mock.method(c, 'changed')
  const failure = t.mock.method(db, 'save', () => {
    throw Error('Disk full')
  })
  await assert.rejects(create(rules, key), /Disk full/)
  assert.equal(publish.mock.callCount(), 0)
  assert.equal(p.calls['action:' + key], undefined)
  assert.equal(p.completionRules, undefined)
  assert.deepEqual(db.history(p), [])
  c.observe(p)
  const hold = c.runtimeWrites.hold(p)
  assert.ok(hold)
  failure.mock.restore()
  await assert.rejects(create(rules, key), /Retry saving/)
  await act('retryStorage', { id: hold.id })
  c.archiving.add(p.workers[2])
  await assert.rejects(create(rules, key), /available/)
  c.archiving.delete(p.workers[2])
  p.calls['action:legacy'] = { result: 'unknown' }
  await assert.rejects(create(rules, 'legacy'), /cannot confirm/)
  const [left, right] = await create(rules, key)
  assert.deepEqual(
    db.load()[0].completionRules.map((r) => r.id),
    [left, right],
  )
})

test('a dense portable team validates each worker account once and writes one batch', async (t) => {
  const { db, client, p, rule, create } = fixture(t, 101)
  const tooMany = p.workers.slice(1).map((_, i) => rule(0, i + 1))
  await assert.rejects(create(tooMany), /100 agents/)
  await assert.rejects(create(new Array(9901)), /100 agents/)
  const rules = []
  for (let from = 0; from < 100; from++)
    for (let to = 0; to < 100; to++) if (from !== to) rules.push(rule(from, to))
  assert.ok(
    Buffer.byteLength(JSON.stringify({ type: 'createCompletionRules', project: p.id, key: id(), rules })) <
      2 * 1024 * 1024,
  )
  client.providerOf = t.mock.fn(() => 'codex')
  const write = t.mock.method(db, 'save')
  const ids = await create(rules)
  assert.equal(client.providerOf.mock.callCount(), 100)
  assert.equal(write.mock.callCount(), 1)
  assert.equal(ids.length, 9900)
  assert.equal(new Set(ids).size, 9900)
  assert.deepEqual(
    p.completionRules.map((row) => row.id),
    ids,
  )
})
