import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { commitApiStore, deskRecovery, lookupApiCall, readApiStore } from '../server/component-api-store.mjs'
import { createSpace } from '../server/desk-spaces.mjs'
import { makeProject, Store } from '../server/store.mjs'

const space = 'today'
const component = 'notes'
const api = 'save'
const scope = [{ space }, component, api]
const list = (db, workspace = space) => deskRecovery(db, { space: workspace, action: 'list' })
const recovery = (db, action, target, extra) =>
  deskRecovery(db, { space, component, api, action, target, ...extra })

function call(revision, store = { value: revision }, key = `request-${revision}`) {
  return { revision, store, key, digest: createHash('sha256').update(key).digest('hex'), result: { key } }
}

function setup(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  return store
}

test('lists current stores and captures only replaced values, without capturing replays or unchanged data', (t) => {
  const store = setup(t)
  const { db } = store
  assert.deepEqual(list(db), [])
  const original = { title: 'First draft', details: { author: 'Editor', tags: ['local', 'draft'] } }
  const initial = call(0, original)
  commitApiStore(store, ...scope, initial)
  assert.deepEqual(list(db), [{ component, api, revision: 1, backups: [] }])

  commitApiStore(store, ...scope, call(1, original))
  commitApiStore(store, ...scope, call(2, { details: original.details, title: original.title }))
  assert.deepEqual(list(db), [{ component, api, revision: 3, backups: [] }])

  const updated = { title: 'Replacement' }
  const before = Date.now()
  commitApiStore(store, ...scope, call(3, updated))
  const rows = list(db)
  const savedAt = rows[0].backups[0].savedAt
  assert.ok(Number.isSafeInteger(savedAt) && savedAt >= before && savedAt <= Date.now())
  assert.deepEqual(rows, [{ component, api, revision: 4, backups: [{ revision: 3, savedAt }] }])
  assert.deepEqual(recovery(db, 'inspect', 3), { revision: 4, current: updated, previous: original })

  assert.deepEqual(commitApiStore(store, ...scope, initial), initial.result)
  assert.throws(() => commitApiStore(store, ...scope, call(3, { lost: true }, 'stale-write')), /changed/)
  assert.deepEqual(list(db), rows)
})

test('keeps ten before-images per store and restores stale-safely with an undo version', (t) => {
  const store = setup(t)
  const { db } = store
  const otherSpace = 'custom-11111111-1111-4111-8111-111111111111'
  createSpace(db, { id: otherSpace, name: 'Personal workspace' })
  const project = makeProject('Coding workspace', '/one', 'main')
  project.id = space
  store.save(project)
  const neighbors = [
    [[{ space: otherSpace }, component, api], 'custom'],
    [[{ space }, 'calendar', api], 'different-component'],
    [[{ space }, component, 'remove'], 'different-api'],
    [[project.id, component, api], 'project'],
  ]
  for (const [neighbor, key] of neighbors) {
    commitApiStore(store, ...neighbor, call(0, { value: 'first' }, `${key}-first`))
    commitApiStore(store, ...neighbor, call(1, { value: 'second' }, `${key}-second`))
  }
  for (let revision = 0; revision < 13; revision++) commitApiStore(store, ...scope, call(revision))

  const revisions = () =>
    list(db)
      .find((row) => row.component === component && row.api === api)
      .backups.map((row) => row.revision)
  assert.deepEqual(revisions(), [12, 11, 10, 9, 8, 7, 6, 5, 4, 3])
  assert.equal(list(db, otherSpace)[0].backups[0].revision, 1)
  assert.equal(list(db).length, 3)
  assert.equal(list(db).filter((row) => row.revision === 2 && row.backups[0]?.revision === 1).length, 2)
  assert.throws(() => recovery(db, 'inspect', 1), { status: 409 })
  assert.throws(() => recovery(db, 'restore', 2, { revision: 13 }), { status: 409 })
  assert.throws(() => recovery(db, 'restore', 3, { revision: 12 }), { status: 409 })
  assert.deepEqual(readApiStore(store, ...scope), { revision: 13, store: { value: 12 } })

  assert.deepEqual(recovery(db, 'restore', 3, { revision: 13 }), { revision: 14 })
  assert.deepEqual(revisions(), [13, 12, 11, 10, 9, 8, 7, 6, 5, 4])
  assert.deepEqual(recovery(db, 'inspect', 13), {
    revision: 14,
    current: { value: 2 },
    previous: { value: 12 },
  })
  assert.throws(() => commitApiStore(store, ...scope, call(13)), /changed/)
  assert.deepEqual(recovery(db, 'restore', 13, { revision: 14 }), { revision: 15 })
  assert.deepEqual(readApiStore(store, ...scope), { revision: 15, store: { value: 12 } })
  assert.deepEqual(readApiStore(store, project.id, component, api), {
    revision: 2,
    store: { value: 'second' },
  })
})

test('rolls back backup insertion and pruning when saving a call or restore fails', (t) => {
  const store = setup(t)
  const { db } = store
  for (let revision = 0; revision < 11; revision++) commitApiStore(store, ...scope, call(revision))
  const rows = list(db)
  const current = readApiStore(store, ...scope)

  db.exec('CREATE TRIGGER fail_call BEFORE INSERT ON desk_api_calls BEGIN SELECT RAISE(IGNORE); END')
  assert.throws(() => commitApiStore(store, ...scope, call(11)), /save the API response/)
  assert.deepEqual(list(db), rows)
  assert.deepEqual(readApiStore(store, ...scope), current)
  assert.equal(lookupApiCall(store, ...scope, call(11)), undefined)
  db.exec('DROP TRIGGER fail_call')

  db.exec('CREATE TRIGGER fail_restore BEFORE UPDATE ON desk_api_data BEGIN SELECT RAISE(IGNORE); END')
  assert.throws(() => recovery(db, 'restore', 1, { revision: 11 }), { status: 409 })
  assert.deepEqual(list(db), rows)
  assert.deepEqual(readApiStore(store, ...scope), current)
  db.exec('DROP TRIGGER fail_restore')

  db.exec('CREATE TRIGGER fail_backup BEFORE INSERT ON desk_api_backups BEGIN SELECT RAISE(IGNORE); END')
  assert.throws(() => commitApiStore(store, ...scope, call(11)), /save the workspace backup/)
  assert.deepEqual(readApiStore(store, ...scope), current)
  db.exec('DROP TRIGGER fail_backup')
  assert.deepEqual(recovery(db, 'restore', 1, { revision: 11 }), { revision: 12 })
})

test('opens an existing database and keeps backups across a restart', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-desk-recovery-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'db.sqlite')
  const first = new Store(file)
  try {
    first.db.exec(`CREATE TABLE desk_api_data(
      space TEXT NOT NULL, component TEXT NOT NULL, api TEXT NOT NULL,
      revision INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(space,component,api)
    )`)
    first.db
      .prepare('INSERT INTO desk_api_data VALUES(?,?,?,?,?)')
      .run(space, component, api, 9, '{"value":8}')
    assert.deepEqual(list(first.db), [{ component, api, revision: 9, backups: [] }])
    commitApiStore(first, ...scope, call(9))
  } finally {
    first.close()
  }
  const reopened = new Store(file)
  try {
    assert.deepEqual(recovery(reopened.db, 'inspect', 9), {
      revision: 10,
      current: { value: 9 },
      previous: { value: 8 },
    })
    assert.deepEqual(recovery(reopened.db, 'restore', 9, { revision: 10 }), { revision: 11 })
  } finally {
    reopened.close()
  }
})

test('keeps the existing API receipt replay window across a restore', (t) => {
  const store = setup(t)
  const first = call(0)
  const second = call(1)
  commitApiStore(store, ...scope, first)
  commitApiStore(store, ...scope, second)
  recovery(store.db, 'restore', 1, { revision: 2 })
  for (let revision = 3; revision < 65; revision++) commitApiStore(store, ...scope, call(revision))
  assert.deepEqual(commitApiStore(store, ...scope, first), first.result)

  commitApiStore(store, ...scope, call(65))
  assert.throws(() => lookupApiCall(store, ...scope, first), /expired/)
  assert.deepEqual(lookupApiCall(store, ...scope, second), second.result)
})

test('rejects malformed or coding recovery requests with safe statuses', (t) => {
  const { db } = setup(t)
  const inspect = { space, action: 'inspect', component, api, target: 1 }
  for (const body of [
    null,
    { space, action: '__proto__' },
    { space, action: 'list', component },
    { space: 'coding', action: 'list' },
    { space: 'custom-11111111-1111-4111-8111-111111111111', action: 'list' },
    { ...inspect, component: '../notes' },
    { ...inspect, api: null },
    { ...inspect, target: 0 },
    { ...inspect, target: '1' },
    { ...inspect, action: 'restore' },
    { ...inspect, action: 'restore', revision: Number.MAX_SAFE_INTEGER },
  ]) {
    assert.throws(() => deskRecovery(db, body), { status: 400 })
  }
  assert.throws(() => deskRecovery(db, inspect), { status: 409 })
})
