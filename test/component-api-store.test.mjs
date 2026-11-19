// Real local SQLite. No provider, browser, or execution of generated code.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Store, makeProject } from '../server/store.mjs'
import { readApiStore, lookupApiCall, commitApiStore } from '../server/component-api-store.mjs'

function setup(t, path = ':memory:') {
  const store = new Store(path)
  t.after(() => store.close())
  const p = makeProject('One', '/one', 'main')
  store.save(p)
  return { store, p, scope: [p.id, 'notes', 'add-note'] }
}

const empty = { store: {}, revision: 0 }
const call = (revision, extra = {}) => ({
  key: 'op-' + revision,
  digest: createHash('sha256')
    .update('request-' + revision)
    .digest('hex'),
  revision,
  store: { items: ['local-only-' + revision] },
  result: { receipt: 'accepted-' + revision },
  ...extra,
})

test('project saves and process restart preserve private API data and receipts without publishing them', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-component-store-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'db.sqlite')
  const p = makeProject('One', '/one', 'main')
  const scope = [p.id, 'counter', 'increment']
  const first = new Store(file)
  try {
    first.save(p)
    assert.deepEqual(readApiStore(first, ...scope), empty)
    assert.equal(lookupApiCall(first, ...scope, call(0)), undefined)
    assert.deepEqual(commitApiStore(first, ...scope, call(0)), call(0).result)
    p.name = 'Edited'
    first.save(p)
    assert.deepEqual(first.load(), [p])
    assert.deepEqual(first.history(p), [])
  } finally {
    first.close()
  }
  const store = new Store(file)
  t.after(() => store.close())
  assert.deepEqual(readApiStore(store, ...scope), { revision: 1, store: call(0).store })
  assert.deepEqual(lookupApiCall(store, ...scope, call(0)), call(0).result)
  assert.deepEqual(commitApiStore(store, ...scope, call(1)), call(1).result)
  assert.deepEqual(commitApiStore(store, ...scope, call(0, { result: { different: 1 } })), call(0).result)
  assert.deepEqual(readApiStore(store, ...scope), { revision: 2, store: call(1).store })
  assert.deepEqual(store.load(), [p])
})

test('project, component, API and request identities cannot be substituted', (t) => {
  const { store, p, scope } = setup(t)
  const other = makeProject('Two', '/two', 'main')
  store.save(other)
  commitApiStore(store, ...scope, call(0))
  assert.deepEqual(readApiStore(store, other.id, 'notes', 'add-note'), empty)
  assert.equal(lookupApiCall(store, other.id, 'notes', 'add-note', call(0)), undefined)
  commitApiStore(store, other.id, 'notes', 'add-note', call(0, { store: { two: 2 } }))
  for (const swapped of [
    [p.id, 'notes', 'other'],
    [p.id, 'other', 'add-note'],
  ]) {
    assert.deepEqual(readApiStore(store, ...swapped), empty)
    assert.throws(() => commitApiStore(store, ...swapped, call(0)), /different API call/)
  }
  const another = call(1, { key: call(0).key })
  assert.throws(() => lookupApiCall(store, ...scope, another), /different API call/)
  assert.throws(() => commitApiStore(store, ...scope, another), /different API call/)
  assert.throws(() => commitApiStore(store, ...scope, call(0, { key: 'stale' })), /changed/)
  assert.throws(() => commitApiStore(store, ...scope, call(2)), /changed/)
  assert.deepEqual(readApiStore(store, ...scope), { revision: 1, store: call(0).store })
})

test('a failed receipt rolls back both the initial store and subsequent mutations', (t) => {
  const { store, scope } = setup(t)
  for (const revision of [0, 1]) {
    const before = readApiStore(store, ...scope)
    store.db.exec('CREATE TRIGGER fail BEFORE INSERT ON component_api_calls BEGIN SELECT RAISE(IGNORE); END')
    assert.throws(() => commitApiStore(store, ...scope, call(revision)), /save/)
    assert.deepEqual(readApiStore(store, ...scope), before)
    assert.equal(lookupApiCall(store, ...scope, call(revision)), undefined)
    store.db.exec('DROP TRIGGER fail')
    commitApiStore(store, ...scope, call(revision))
  }
})

test('reset and deletion cascade through stored state and receipts', (t) => {
  const { store, p, scope } = setup(t)
  commitApiStore(store, ...scope, call(0))
  store.save(p, [], true)
  assert.deepEqual(readApiStore(store, ...scope), empty)
  assert.equal(lookupApiCall(store, ...scope, call(0)), undefined)
  commitApiStore(store, ...scope, call(0))
  store.db.prepare('DELETE FROM projects WHERE id=?').run(p.id)
  assert.throws(() => readApiStore(store, ...scope), /unavailable/)
  assert.throws(() => commitApiStore(store, ...scope, call(1)), /unavailable/)
  store.save(p)
  assert.deepEqual(readApiStore(store, ...scope), empty)
  assert.equal(lookupApiCall(store, ...scope, call(0)), undefined)
})

test('rejects invalid identities, non-JSON data, credentials, and oversized UTF-8 values', (t) => {
  const { store, p, scope } = setup(t)
  for (const k of ['', {}, 'a\0b', 'a'.repeat(129)]) {
    assert.throws(() => readApiStore(store, p.id, k, 'one'))
    assert.throws(() => readApiStore(store, p.id, 'one', k))
    assert.throws(() => commitApiStore(store, ...scope, call(0, { key: k })))
    assert.throws(() => commitApiStore(store, ...scope, call(0, { digest: k })))
  }
  for (const revision of [-1, 1.5, Number.MAX_SAFE_INTEGER, NaN, '0']) {
    assert.throws(() => commitApiStore(store, ...scope, call(0, { revision })))
  }
  for (const key of ['store', 'result']) {
    for (const v of [
      null,
      [],
      { bad: NaN },
      { bad: undefined },
      { password: 'not-for-persistence' },
      { text: '🧪'.repeat(key === 'store' ? 8192 : 2048) },
    ]) {
      assert.throws(() => commitApiStore(store, ...scope, call(0, { [key]: v })))
    }
  }
  assert.deepEqual(readApiStore(store, ...scope), empty)
})

test('caps storage per project and retains old request keys after expiring response bodies', (t) => {
  const { store, p, scope } = setup(t)
  for (let i = 0; i < 65; i++) commitApiStore(store, ...scope, call(i))
  assert.throws(() => lookupApiCall(store, ...scope, call(0)), /expired/)
  assert.throws(() => commitApiStore(store, ...scope, call(0, { revision: 65 })), /expired/)
  assert.deepEqual(lookupApiCall(store, ...scope, call(1)), call(1).result)
  assert.deepEqual(readApiStore(store, ...scope), { store: call(64).store, revision: 65 })
  for (let i = 1; i < 64; i++) commitApiStore(store, p.id, 'notes', 'api-' + i, call(0, { key: 'add-' + i }))
  assert.throws(
    () => commitApiStore(store, p.id, 'notes', 'too-many', call(0, { key: 'full' })),
    /storage limit/,
  )
  assert.deepEqual(commitApiStore(store, ...scope, call(65)), call(65).result)
})
