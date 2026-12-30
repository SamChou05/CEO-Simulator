import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Store, makeProject } from '../server/store.mjs'
import {
  createDeskRecord,
  deskRevision,
  lookupDeskRecordCreate,
  readDesks,
  writeDesk,
} from '../server/desk-store.mjs'

function database(t, path = ':memory:') {
  const store = new Store(path)
  t.after(() => store.close())
  return store.db
}

function change(space, fields = {}) {
  return {
    space,
    requestId: randomUUID(),
    item: {
      id: randomUUID(),
      revision: 0,
      title: 'Publish release notes',
      body: '',
      label: '',
      date: '',
      stage: space === 'content' ? 'draft' : 'todo',
      archived: false,
      ...fields,
    },
  }
}

function snapshot(db, revision, content = [], operations = []) {
  assert.equal(deskRevision(db), revision)
  assert.deepEqual(readDesks(db), { content, operations, revision })
}

test('opening an existing coding database creates empty desks, independent of project data and resets', (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const { db } = store
  const project = makeProject('First', '/first', 'main')
  store.save(project)
  snapshot(db, 0)
  const article = writeDesk(db, change('content', { body: 'Private draft' }))
  const task = writeDesk(db, change('operations', { id: article.id, label: 'Internal' }))
  snapshot(db, 2, [article], [task])
  assert.deepEqual(store.load(), [project])
  assert.deepEqual(store.history(project), [])
  store.save(project, [], true)
  db.prepare('DELETE FROM projects WHERE id=?').run(project.id)
  snapshot(db, 2, [article], [task])
  const edited = writeDesk(db, change('operations', { id: task.id, revision: 1, stage: 'doing' }))
  snapshot(db, 3, [article], [edited])
})

test('retry after closing and reopening SQLite returns the original response without reverting newer data', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-desk-'))
  const path = join(dir, 'workspace.sqlite')
  const initial = change('content', { body: 'Initial notes\n✨', label: 'Blog', date: '2028-02-29' })
  const first = new Store(path)
  let saved
  try {
    saved = writeDesk(first.db, initial)
    assert.ok(saved.updatedAt > 0)
    assert.deepEqual(saved, { ...initial.item, updatedAt: saved.updatedAt, revision: 1 })
  } finally {
    first.close()
  }
  const reopened = new Store(path)
  try {
    const { db } = reopened
    snapshot(db, 1, [saved])
    const update = change('content', { ...initial.item, revision: 1, body: 'Final notes', stage: 'review' })
    const edited = writeDesk(db, update)
    assert.equal(edited.revision, 2)
    const reversed = Object.fromEntries(Object.entries(initial.item).reverse())
    assert.deepEqual(writeDesk(db, { ...initial, item: reversed }), saved)
    assert.deepEqual(writeDesk(db, update), edited)
    snapshot(db, 2, [edited])
    for (const collision of [
      { ...initial, item: { ...initial.item, body: 'Altered' } },
      { ...initial, item: { ...initial.item, id: randomUUID() } },
      { ...initial, item: { ...initial.item, revision: 2 } },
      { ...change('operations'), requestId: initial.requestId },
    ])
      assert.throws(() => writeDesk(db, collision), { status: 409 })
    snapshot(db, 2, [edited])
  } finally {
    reopened.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stale and missing edits conflict without burning revisions or accepting a duplicate create', (t) => {
  const db = database(t)
  const initial = change('operations')
  const first = writeDesk(db, initial)
  const other = writeDesk(db, change('operations'))
  snapshot(db, 2, [], [other, first])
  const current = writeDesk(db, change('operations', { ...initial.item, revision: 1, stage: 'blocked' }))
  for (const attempt of [
    change('operations', { ...initial.item }),
    change('operations', { ...initial.item, revision: 1, archived: true }),
    change('operations', { ...initial.item, revision: 3, stage: 'done' }),
    change('operations', { revision: 1 }),
    change('content', { id: first.id, revision: 2 }),
  ])
    assert.throws(() => writeDesk(db, attempt), { status: 409 })
  snapshot(db, 3, [], [current, other])
  const archived = writeDesk(db, change('operations', { ...initial.item, revision: 2, archived: true }))
  snapshot(db, 4, [], [archived, other])
  assert.equal(archived.archived, true)
  const restored = writeDesk(db, change('operations', { ...initial.item, revision: 3, stage: 'done' }))
  assert.equal(restored.archived, false)
  assert.equal(restored.revision, 4)
  snapshot(db, 5, [], [restored, other])
})

test('a failed item write rolls back its receipt, so a retry can commit normally', (t) => {
  const db = database(t)
  const action = change('content')
  snapshot(db, 0)
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON desk_items BEGIN SELECT RAISE(ABORT,'disk failure'); END")
  assert.throws(() => writeDesk(db, action), /disk failure/)
  snapshot(db, 0)
  db.exec('DROP TRIGGER fail')
  const updated = writeDesk(db, action)
  snapshot(db, 1, [updated])
})

test('expiring generated record responses preserves the replay block', (t) => {
  const db = database(t)
  const input = { title: 'Release notes', body: '', label: '', date: '', stage: 'draft' }
  const call = () => ({ key: randomUUID(), digest: 'a'.repeat(64) })
  const first = call()
  const last = call()
  createDeskRecord(db, 'content', input, first, { first: true })
  assert.deepEqual(createDeskRecord(db, 'content', input, first, { first: false }), { first: true })
  for (let i = 1; i < 64; i++) createDeskRecord(db, 'content', input, call(), {})
  assert.deepEqual(lookupDeskRecordCreate(db, first), { first: true })
  createDeskRecord(db, 'content', input, last, { last: true })
  assert.deepEqual(lookupDeskRecordCreate(db, last), { last: true })
  assert.throws(() => lookupDeskRecordCreate(db, first), /saved response expired/)
  assert.throws(() => createDeskRecord(db, 'content', input, first, {}), /saved response expired/)
  assert.equal(deskRevision(db), 65)
  assert.equal(readDesks(db).content.length, 65)
})

test('workspace writes reject unknown fields, incompatible stages, invalid dates and malformed values', (t) => {
  const db = database(t)
  const action = change('content')
  const { item } = action
  const rejected = [
    null,
    undefined,
    [],
    'content',
    1,
    { ...action, item: null },
    { ...action, item: [] },
    { ...action, requestId: 'abc' },
    { ...action, requestId: [action.requestId] },
    { ...action, requestId: null },
    { ...action, space: 'coding' },
    { ...action, space: '__proto__' },
    { ...action, space: ['content'] },
    { ...action, space: 'operations' },
    { ...action, project: randomUUID() },
    { ...action, item: { ...item, updatedAt: 10 } },
    { ...action, item: { ...item, ['__proto__']: {} } },
  ]
  for (const key of Object.keys(item)) {
    const incomplete = { ...item }
    delete incomplete[key]
    rejected.push({ ...action, item: incomplete })
  }
  const bad = {
    revision: [null, -1, '0', NaN, Infinity, 1.2, Number.MAX_SAFE_INTEGER],
    id: ['', 0, item.id + ' ', ['abc']],
    archived: ['false', 0, null],
    date: [
      null,
      '2026-02-29',
      '2026-02-30',
      '2026-11-31',
      '2025-13-01',
      '0000-01-01',
      '2026-00-01',
      '2026-01-00',
      '2025-4-01',
      '2025-11-12T00:00Z',
    ],
    title: [null, '', ' \t', 'x'.repeat(161), 'two\nlines'],
    body: [false, 'x'.repeat(50001), 'a\0b', '\ud800'],
    label: [{}, 'x'.repeat(81), 'two\rlines'],
    stage: [null, ['draft'], 'todo', 'scheduled', 'unknown'],
  }
  for (const [key, values] of Object.entries(bad))
    for (const value of values) rejected.push({ ...action, item: { ...item, [key]: value } })
  for (const invalid of rejected) assert.throws(() => writeDesk(db, invalid), { status: 400 })
  snapshot(db, 0)
  const valid = change('content', {
    title: 'x'.repeat(160),
    label: 'x'.repeat(80),
    body: '📝'.repeat(25000),
    stage: 'scheduled',
    date: '2028-02-29',
  })
  const scheduled = writeDesk(db, valid)
  const published = writeDesk(
    db,
    change('content', { ...valid.item, stage: 'published', revision: scheduled.revision }),
  )
  snapshot(db, 2, [published])
})
