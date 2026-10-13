import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const row = (text, at = 100) => ({ id: id(), kind: 'message', at, text })
const project = (name) => makeProject(name, '/fixture/' + name, 'main')

function reader(db) {
  const offline = Object.assign(new EventEmitter(), { online: false, signedIn: false, rpc: assert.fail })
  const c = new Coordinator(db, offline)
  return (p, fields) => c.action({ type: 'history', key: id(), project: p.id, ...fields })
}

async function full(read, p, events, after) {
  const result = await read(p, { incremental: true, after })
  assert.equal(typeof result.cursor, 'string')
  assert.ok(result.cursor.length > 0 && result.cursor.length <= 256)
  assert.deepEqual(result, { events, cursor: result.cursor })
  return result.cursor
}

test('history keeps exact legacy output and returns only later inserts, including duplicate IDs and backdated events', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = project('A'),
    q = project('B')
  const a = row('first', 700),
    b = { ...row('second', 700), kind: 'lookup', lookup: { project: p.id, entries: [] } }
  db.save(p, [a, b])
  db.save(q)
  const read = reader(db)
  const initial = await full(read, p, [b, a])
  const empty = await full(read, q, [])
  const c = { ...row('third', 1), id: b.id, kind: 'task' },
    d = row('fourth', 2)
  db.save(p, [c])
  db.save(q, [row('other project')])
  db.save(p, [d])
  const all = [d, c, b, a]
  const before = db.load()
  db.db.exec('PRAGMA query_only=ON')
  assert.deepEqual(await read(p), all)
  assert.deepEqual(await read(p, { after: initial }), all)
  assert.deepEqual(await read(p, { incremental: false }), all)
  const delta = await read(p, { incremental: true, after: initial })
  assert.deepEqual(delta, { events: [d, c], base: initial, cursor: await full(read, p, all) })
  assert.deepEqual([...delta.events, b, a], all)
  const next = await read(p, { incremental: true, after: delta.cursor })
  assert.deepEqual(next, { events: [], base: delta.cursor, cursor: delta.cursor })
  assert.deepEqual(await read(p, { incremental: true, after: initial }), delta)
  const other = await read(q, { incremental: true, after: empty })
  assert.equal(other.base, empty)
  assert.deepEqual(other.events, db.history(q))
  assert.deepEqual(db.load(), before)
})

test('foreign, malformed and tampered cursors restart only the selected project', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = project('A'),
    q = project('B')
  db.save(p)
  db.save(q)
  const read = reader(db)
  const first = await full(read, p, [])
  const foreign = await full(read, q, [])
  assert.notEqual(first, foreign)
  const own = row('local')
  db.save(p, [own])
  db.save(q, [row('private')])
  const current = await full(read, p, [own])
  db.save(p)
  assert.equal((await read(p, { incremental: true, after: current })).base, current)
  const changed = current.slice(0, -1) + (current.endsWith('A') ? 'B' : 'A')
  for (const after of [
    foreign,
    await full(read, q, db.history(q)),
    changed,
    current + '!',
    null,
    0,
    {},
    [current],
    '',
    'X'.repeat(257),
  ]) {
    assert.equal(await full(read, p, [own], after), current)
  }
  await assert.rejects(read(project('unknown'), { incremental: true, after: current }), /Project not found/)
})

test('only a committed reset expires the project cursor, even with recycled sequence, ID and payload', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = project('A'),
    q = project('B')
  const older = row('older'),
    last = row('last')
  db.save(q, [row('sibling')])
  db.save(p, [older, last])
  const read = reader(db)
  const after = await full(read, p, [last, older])
  const sibling = await full(read, q, db.history(q))
  const sequence = () =>
    db.db.prepare('SELECT max(sequence) AS seq FROM history WHERE project=?').get(p.id).seq
  const before = sequence()
  db.db.exec(`CREATE TEMP TRIGGER fail BEFORE INSERT ON history
    WHEN json_extract(NEW.event,'$.text')='fail' BEGIN SELECT RAISE(ABORT,'write fault'); END`)
  for (const reset of [false, true]) {
    assert.throws(() => db.save(p, [row('uncommitted'), row('fail')], reset), /write fault/)
    assert.deepEqual(await read(p, { incremental: true, after }), { base: after, events: [], cursor: after })
  }
  db.save(p, [older, last], true)
  assert.equal(sequence(), before)
  const fresh = await full(read, p, [last, older], after)
  assert.notEqual(fresh, after)
  db.save(p, [], true)
  const empty = await full(read, p, [], fresh)
  db.save(p, [], true)
  assert.notEqual(await full(read, p, [], empty), empty)
  assert.deepEqual(await read(q, { incremental: true, after: sibling }), {
    events: [],
    base: sibling,
    cursor: sibling,
  })
})

test('deleting an earlier row invalidates the prefix even when its last row survives and the length recovers', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = project('A')
  const first = row('first'),
    last = row('last')
  db.save(p, [first, last])
  const read = reader(db)
  const after = await full(read, p, [last, first])
  db.db
    .prepare('DELETE FROM history WHERE project=? AND sequence=(SELECT min(sequence) FROM history)')
    .run(p.id)
  const extra = { ...last }
  db.save(p, [extra])
  await full(read, p, [extra, last], after)
})

test('reopening the same SQLite file requires a new baseline', async (t) => {
  const dir = mkdtempSync(fileURLToPath(new URL('../history-inc-', import.meta.url)))
  const path = join(dir, 'relay.sqlite')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const p = project('persisted'),
    event = row('persisted event')
  const db = new Store(path)
  let after
  try {
    db.save(p, [event])
    after = await full(reader(db), p, [event])
  } finally {
    db.close()
  }
  const next = new Store(path)
  try {
    const read = reader(next)
    const current = await full(read, p, [event], after)
    assert.notEqual(current, after)
    const fresh = row('new')
    next.save(p, [fresh])
    assert.deepEqual((await read(p, { incremental: true, after: current })).events, [fresh])
  } finally {
    next.close()
  }
})
