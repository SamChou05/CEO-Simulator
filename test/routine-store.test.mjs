import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createSpace, listSpaces } from '../server/desk-spaces.mjs'
import { routineHistoryRevisions, routineSpaces, routineStore } from '../server/routine-store.mjs'
import { Store } from '../server/store.mjs'

const spaceId = () => `custom-${randomUUID()}`
const routine = {
  name: 'Weekly client update',
  instructions: 'Summarize progress and call out next steps.\nKeep the update brief.',
  fields: ['Notes', 'Next steps'],
}

function database(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  return store.db
}

function create(db, space, definition = routine) {
  return routineStore(db, { action: 'create', space, routine: definition })
}

function open(db, space) {
  return routineStore(db, { action: 'open', space })
}

function entry(overrides) {
  return {
    id: randomUUID(),
    title: 'Update for December 30',
    inputs: ['Shared the draft ✨\nWaiting for feedback.', ''],
    output: 'The draft is ready for review.\nFeedback is due Friday.',
    ...overrides,
  }
}

function save(db, space, value) {
  return routineStore(db, { action: 'save', space, entry: value })
}

function remove(db, space, id) {
  return routineStore(db, { action: 'remove', space, id })
}

function inspect(db, space) {
  return routineStore(db, { action: 'inspect', space })
}

function revise(db, space, revision, plan) {
  return routineStore(db, { action: 'revise', space, revision, plan })
}

function restore(db, space, revision, target) {
  return routineStore(db, { action: 'restore', space, revision, target })
}

function versionedSave(db, space, revision, entry) {
  return routineStore(db, { action: 'save', space, revision, entry })
}

function plan(overrides) {
  return { routine, sources: [0, 1], layout: 'columns', accent: 'default', ...overrides }
}

const initialVersion = {
  revision: 1,
  routine,
  fieldIds: ['initial-0', 'initial-1'],
  layout: 'columns',
  accent: 'default',
}

test('routine definitions, entry order, and idempotent saves survive reopening SQLite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-routines-'))
  const path = join(dir, 'workspace.sqlite')
  const space = spaceId()
  const workspace = { id: space, name: routine.name }
  const value = entry()
  const next = entry({ title: 'Another update' })
  let saved
  let second
  try {
    const initial = new Store(path)
    try {
      const { db } = initial
      assert.deepEqual(routineSpaces(db), new Set())
      assert.deepEqual(create(db, space, { ...routine, name: ` ${routine.name} ` }), workspace)
      assert.deepEqual(open(db, space), { routine, entries: [] })
      assert.equal(routineHistoryRevisions(db).get(space), 0)
      const before = Date.now()
      saved = save(db, space, value)
      assert.ok(
        Number.isSafeInteger(saved.createdAt) && saved.createdAt >= before && saved.createdAt <= Date.now(),
      )
      assert.deepEqual(saved, { ...value, createdAt: saved.createdAt })
      second = save(db, space, next)
    } finally {
      initial.close()
    }

    const reopened = new Store(path)
    try {
      const { db } = reopened
      assert.deepEqual(routineSpaces(db), new Set([space]))
      assert.deepEqual(
        listSpaces(db).map((row) => ({ ...row })),
        [workspace],
      )
      const reversed = (value) => Object.fromEntries(Object.entries(value).reverse())
      assert.deepEqual(create(db, space, reversed(routine)), workspace)
      assert.deepEqual(save(db, space, reversed(value)), saved)
      assert.throws(() => save(db, space, { ...value, output: 'Different output' }), { status: 409 })
      assert.deepEqual(open(db, space), { routine, entries: [second, saved] })
      assert.equal(routineHistoryRevisions(db).get(space), 2)
      assert.deepEqual(remove(db, space, second.id), { id: second.id })
      assert.deepEqual(remove(db, space, second.id), { id: second.id })
    } finally {
      reopened.close()
    }

    const afterRemoval = new Store(path)
    try {
      assert.throws(() => save(afterRemoval.db, space, next), { status: 409, message: /entry was removed/ })
      assert.deepEqual(open(afterRemoval.db, space), { routine, entries: [saved] })
      assert.equal(routineHistoryRevisions(afterRemoval.db).get(space), 3)
    } finally {
      afterRemoval.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('ordinary custom spaces, routine definitions, and entry identities are isolated by workspace', (t) => {
  const db = database(t)
  const ordinary = spaceId()
  const first = spaceId()
  const second = spaceId()
  const missing = spaceId()
  const otherRoutine = { ...routine, name: 'Research brief', fields: ['Question'] }
  createSpace(db, { id: ordinary, name: 'My workspace' })
  create(db, first)
  create(db, second, otherRoutine)

  assert.deepEqual(routineSpaces(db), new Set([first, second]))
  assert.equal(open(db, ordinary), null)
  assert.throws(() => open(db, missing), { status: 400 })
  assert.throws(() => save(db, ordinary, entry()), { status: 400 })
  assert.throws(() => remove(db, ordinary, randomUUID()), { status: 400 })
  assert.throws(() => save(db, missing, entry()), { status: 400 })
  assert.throws(() => create(db, ordinary, { ...routine, name: 'My workspace' }), { status: 409 })
  assert.throws(() => create(db, first, { ...routine, instructions: 'Different instructions' }), {
    status: 409,
  })
  assert.throws(() => create(db, missing, { ...routine, name: routine.name.toUpperCase() }), { status: 409 })
  assert.throws(() => create(db, missing, { ...routine, name: 'Content' }), { status: 409 })
  assert.equal(listSpaces(db).length, 3)

  const firstSaved = save(db, first, entry())
  const secondEntry = entry({ id: firstSaved.id, inputs: ['What changed?'] })
  const secondSaved = save(db, second, secondEntry)
  assert.throws(() => save(db, second, entry()), { status: 400 })
  assert.deepEqual(remove(db, first, firstSaved.id), { id: firstSaved.id })
  assert.deepEqual(save(db, second, secondEntry), secondSaved)
  assert.deepEqual(open(db, first), { routine, entries: [] })
  assert.deepEqual(open(db, second), { routine: otherRoutine, entries: [secondSaved] })
})

test('an unsuccessful routine insert rolls back workspace creation and allows a retry', (t) => {
  const db = database(t)
  const space = spaceId()
  assert.deepEqual(routineSpaces(db), new Set())
  db.exec(
    "CREATE TRIGGER reject_routine BEFORE INSERT ON desk_routines BEGIN SELECT RAISE(ABORT, 'failed'); END",
  )
  assert.throws(() => create(db, space), /failed/)
  assert.deepEqual(listSpaces(db), [])
  assert.deepEqual(routineSpaces(db), new Set())
  db.exec('DROP TRIGGER reject_routine')
  assert.deepEqual(create(db, space), { id: space, name: routine.name })
})

test('the 100-entry limit preserves history, permits retries, and frees capacity after removal', (t) => {
  const db = database(t)
  const space = spaceId()
  const another = spaceId()
  create(db, space)
  create(db, another, { ...routine, name: 'Meeting follow-up' })
  const values = Array.from({ length: 100 }, () => entry())
  const saved = values.map((value) => save(db, space, value))
  const extra = entry()
  assert.throws(() => save(db, space, extra), { status: 409, message: /100 entries.*Remove an entry/ })
  assert.deepEqual(save(db, space, values[0]), saved[0])
  assert.deepEqual(open(db, space).entries, saved.toReversed())
  assert.deepEqual(save(db, another, extra).id, extra.id)
  remove(db, space, saved[0].id)
  const newest = save(db, space, extra)
  assert.deepEqual(open(db, space).entries, [newest, ...saved.slice(1).reverse()])
})

test('routine and entry validation accepts boundary lengths and rejects malformed requests', (t) => {
  const db = database(t)
  const space = spaceId()
  for (const body of [
    null,
    [],
    { action: 'constructor', space },
    { action: 'open', space: 'content' },
    { action: 'open', space: 'custom-00000000-0000-1000-8000-000000000000' },
    { action: 'open', space: `${space}\n` },
    { action: 'open', space, entry: null },
    { action: 'create', space },
    { action: 'create', space, routine: null },
    { action: 'create', space, routine: { ...routine, entries: [] } },
  ])
    assert.throws(() => routineStore(db, body), { status: 400 })

  for (const invalid of [
    { name: ' ' },
    { name: 'a'.repeat(49) },
    { name: 'Name\u001f' },
    { name: 'Name\u202e' },
    { name: '\ud800' },
    { instructions: '' },
    { instructions: ' \n' },
    { instructions: 'Instructions\0' },
    { instructions: 'Instructions\ud800' },
    { instructions: 'x'.repeat(2001) },
    { fields: [] },
    { fields: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] },
    { fields: ['Notes', 'Notes'] },
    { fields: ['Notes', ' notes '] },
    { fields: [''] },
    { fields: ['x'.repeat(61)] },
    { fields: ['Next\tsteps'] },
    { fields: ['Notes\u2067'] },
    { fields: Array(1) },
  ])
    assert.throws(() => create(db, space, { ...routine, ...invalid }), { status: 400 })
  assert.deepEqual(listSpaces(db), [])

  const maxRoutine = {
    name: 'n'.repeat(48),
    instructions: 'i'.repeat(2000),
    fields: ['a', 'b', 'c', 'd', 'e', 'f'].map((letter) => letter.repeat(60)),
  }
  create(db, space, maxRoutine)
  const maxEntry = entry({
    title: 't'.repeat(160),
    inputs: ['', 'x'.repeat(8000), '', '', '', ''],
    output: 'o'.repeat(16000),
  })
  const saved = save(db, space, maxEntry)
  assert.deepEqual(open(db, space), { routine: maxRoutine, entries: [saved] })
  for (const invalid of [
    { id: '00000000-0000-4000-7000-000000000000' },
    { id: `${maxEntry.id} ` },
    { title: ' ' },
    { title: 'x'.repeat(161) },
    { title: 'two\nlines' },
    { title: 'Text\u202d' },
    { title: '\ud800' },
    { inputs: maxEntry.inputs.slice(1) },
    { inputs: [...maxEntry.inputs, ''] },
    { inputs: ['x'.repeat(8001), ...maxEntry.inputs.slice(1)] },
    { inputs: [0, ...maxEntry.inputs.slice(1)] },
    { inputs: ['x\0', ...maxEntry.inputs.slice(1)] },
    { inputs: ['x\ud800', ...maxEntry.inputs.slice(1)] },
    { inputs: Array(6) },
    { output: '' },
    { output: ' \n' },
    { output: 'Output\0' },
    { output: 'Output\ud800' },
    { output: 'o'.repeat(16001) },
    { output: 1 },
    { createdAt: Date.now() },
  ])
    assert.throws(() => save(db, space, { ...maxEntry, ...invalid }), { status: 400 })
  assert.throws(() => remove(db, space, 'invalid'), { status: 400 })
  assert.deepEqual(open(db, space).entries, [saved])
})

test('revisions and restores keep the original labels, field IDs, and values for every entry', (t) => {
  const db = database(t)
  const space = spaceId()
  create(db, space)
  const firstEntry = entry({ inputs: ['Shared the draft', 'Follow up on Friday'] })
  const first = versionedSave(db, space, 1, firstEntry)
  assert.equal(first.revision, 1)
  assert.deepEqual(versionedSave(db, space, 1, firstEntry), first)
  assert.deepEqual(inspect(db, space), { versions: [initialVersion], entries: [first] })

  const reorganized = {
    name: 'Client action report',
    instructions: 'Lead with the next action, then summarize progress and risks.',
    fields: ['Actions', 'Risks', 'Progress', 'Budget'],
  }
  const editingPlan = plan({
    routine: reorganized,
    sources: [1, -1, 0, -1],
    layout: 'writing-first',
    accent: 'teal',
  })
  const changed = revise(db, space, 1, editingPlan)
  const [secondVersion] = changed.versions
  const [actions, risks, progress, budget] = secondVersion.fieldIds
  assert.deepEqual(secondVersion, {
    revision: 2,
    routine: reorganized,
    fieldIds: [actions, risks, progress, budget],
    layout: 'writing-first',
    accent: 'teal',
  })
  assert.equal(actions, 'initial-1')
  assert.equal(progress, 'initial-0')
  assert.ok([risks, budget].every((id) => typeof id === 'string' && id.length > 0))
  assert.equal(new Set(secondVersion.fieldIds).size, 4)
  assert.deepEqual(changed, { versions: [secondVersion, initialVersion], entries: [first] })
  assert.equal(listSpaces(db)[0].name, reorganized.name)
  const second = versionedSave(
    db,
    space,
    2,
    entry({ inputs: ['Call client', 'Schedule', 'Draft done', 'On budget'] }),
  )

  const simplified = { ...reorganized, name: 'Client summary', fields: ['Budget', 'Progress', 'Status'] }
  const thirdState = revise(
    db,
    space,
    2,
    plan({ routine: simplified, sources: [3, 2, -1], layout: 'stacked', accent: 'rose' }),
  )
  const [thirdVersion] = thirdState.versions
  assert.deepEqual(thirdVersion.fieldIds.slice(0, 2), [budget, progress])
  assert.ok(!secondVersion.fieldIds.includes(thirdVersion.fieldIds[2]))
  const third = versionedSave(db, space, 3, entry({ inputs: ['10 hours', 'Reviewing', 'On track'] }))

  const restoredSecond = restore(db, space, 3, 2)
  const fourthVersion = { ...secondVersion, revision: 4 }
  assert.deepEqual(restoredSecond, {
    versions: [fourthVersion, thirdVersion, secondVersion, initialVersion],
    entries: [third, second, first],
  })
  assert.equal(listSpaces(db)[0].name, reorganized.name)
  const fifthState = restore(db, space, 4, 1)
  const fifthVersion = { ...initialVersion, revision: 5 }
  assert.deepEqual(fifthState.versions, [
    fifthVersion,
    fourthVersion,
    thirdVersion,
    secondVersion,
    initialVersion,
  ])
  assert.equal(listSpaces(db)[0].name, routine.name)
  assert.deepEqual(create(db, space), { id: space, name: routine.name })
  assert.deepEqual(routineSpaces(db), new Set([space]))
  const savedFields = fifthState.entries.map(({ revision, inputs }) => {
    const version = fifthState.versions.find((version) => version.revision === revision)
    return Object.fromEntries(version.routine.fields.map((label, index) => [label, inputs[index]]))
  })
  assert.deepEqual(savedFields, [
    { Budget: '10 hours', Progress: 'Reviewing', Status: 'On track' },
    { Actions: 'Call client', Risks: 'Schedule', Progress: 'Draft done', Budget: 'On budget' },
    { Notes: 'Shared the draft', 'Next steps': 'Follow up on Friday' },
  ])
  const fifth = versionedSave(db, space, 5, entry())
  assert.deepEqual(inspect(db, space).entries, [fifth, third, second, first])
})

test('a stale revision or legacy save cannot change a revised routine or reinterpret its inputs', (t) => {
  const db = database(t)
  const space = spaceId()
  create(db, space)
  const value = entry()
  const saved = save(db, space, value)
  const revised = revise(db, space, 1, plan({ sources: [1, 0] }))
  for (const change of [
    () => save(db, space, value),
    () => save(db, space, entry()),
    () => versionedSave(db, space, 1, value),
    () => versionedSave(db, space, 3, entry()),
    () => versionedSave(db, space, 2, value),
    () => revise(db, space, 1, plan()),
    () => restore(db, space, 1, 1),
  ])
    assert.throws(change, { status: 409 })
  assert.deepEqual(inspect(db, space), revised)
  assert.deepEqual(open(db, space), { routine, entries: [saved] })
})

test('rename and restore use workspace name rules and commit atomically with their revision', (t) => {
  const db = database(t)
  const space = spaceId()
  const ordinary = spaceId()
  const other = spaceId()
  create(db, space)
  create(db, other, { ...routine, name: 'Research notes' })
  createSpace(db, { id: ordinary, name: 'Meeting notes' })
  assert.throws(() => inspect(db, ordinary), { status: 400 })
  for (const name of ['Ｍｅｅｔｉｎｇ notes', 'research NOTES', ' Ｃｏｎｔｅｎｔ '])
    assert.throws(() => revise(db, space, 1, plan({ routine: { ...routine, name } })), { status: 409 })
  assert.deepEqual(inspect(db, space).versions, [initialVersion])

  const renamed = plan({ routine: { ...routine, name: 'Weekly report' } })
  db.exec(
    "CREATE TRIGGER reject_version BEFORE INSERT ON desk_routine_versions BEGIN SELECT RAISE(ABORT, 'failed'); END",
  )
  assert.throws(() => revise(db, space, 1, renamed), /failed/)
  assert.equal(listSpaces(db)[0].name, routine.name)
  assert.deepEqual(inspect(db, space).versions, [initialVersion])
  db.exec('DROP TRIGGER reject_version')

  const changed = revise(db, space, 1, renamed)
  assert.equal(listSpaces(db)[0].name, renamed.routine.name)
  createSpace(db, { id: spaceId(), name: routine.name })
  assert.throws(() => restore(db, space, 2, 1), { status: 409 })
  assert.equal(listSpaces(db)[0].name, renamed.routine.name)
  assert.deepEqual(inspect(db, space), changed)
  assert.equal(inspect(db, other).versions[0].routine.name, 'Research notes')
  const caseChange = revise(db, space, 2, plan({ routine: { ...routine, name: 'Weekly Report' } }))
  assert.equal(caseChange.versions[0].revision, 3)
  assert.equal(listSpaces(db)[0].name, 'Weekly Report')
})

test('revision requests validate exact plan shapes and permit each existing field only once', (t) => {
  const db = database(t)
  const space = spaceId()
  create(db, space)
  for (const invalid of [
    null,
    plan({ layout: 'grid' }),
    plan({ accent: 'red' }),
    plan({ sources: [0] }),
    plan({ sources: [0, 0] }),
    plan({ sources: [1, 1] }),
    plan({ sources: [0, 2] }),
    plan({ sources: [0, -2] }),
    plan({ sources: [0, 0.5] }),
    plan({ sources: [0, '1'] }),
    plan({ sources: Array(2) }),
    plan({ routine: { ...routine, fields: ['Notes', ' notes '] } }),
    plan({ privateValues: ['private'] }),
  ])
    assert.throws(() => revise(db, space, 1, invalid), { status: 400 })
  for (const invalid of [null, 0, -1, '1', undefined, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => revise(db, space, invalid, plan()), { status: 400 })
    assert.throws(() => restore(db, space, 1, invalid), { status: 400 })
    assert.throws(() => versionedSave(db, space, invalid, entry()), { status: 400 })
  }
  assert.throws(() => restore(db, space, 1, 1), { status: 400 })
  assert.throws(() => routineStore(db, { action: 'inspect', space, routine }), { status: 400 })
  assert.deepEqual(inspect(db, space), { versions: [initialVersion], entries: [] })
})

test('opening a pre-revision database migrates entries and keeps removals through subsequent reopen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-routine-migration-'))
  const path = join(dir, 'workspace.sqlite')
  const space = spaceId()
  const oldValue = entry()
  const removed = entry()
  const createdAt = 1234
  let changed
  try {
    const legacy = new Store(path)
    try {
      const { db } = legacy
      createSpace(db, { id: space, name: routine.name })
      db.exec(`
        CREATE TABLE desk_routines (
          space TEXT PRIMARY KEY NOT NULL REFERENCES custom_spaces(id) ON DELETE CASCADE,
          definition TEXT NOT NULL
        );
        CREATE TABLE desk_routine_entries (
          sequence INTEGER PRIMARY KEY,
          space TEXT NOT NULL REFERENCES desk_routines(space) ON DELETE CASCADE,
          id TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL,
          UNIQUE(space, id)
        );
        CREATE TABLE desk_routine_entry_removals (
          space TEXT NOT NULL REFERENCES desk_routines(space) ON DELETE CASCADE,
          id TEXT NOT NULL, PRIMARY KEY(space, id)
        ) WITHOUT ROWID;
      `)
      db.prepare('INSERT INTO desk_routines VALUES (?, ?)').run(space, JSON.stringify(routine))
      db.prepare('INSERT INTO desk_routine_entries (space, id, data, created_at) VALUES (?, ?, ?, ?)').run(
        space,
        oldValue.id,
        JSON.stringify(oldValue),
        createdAt,
      )
      db.prepare('INSERT INTO desk_routine_entry_removals VALUES (?, ?)').run(space, removed.id)
    } finally {
      legacy.close()
    }
    const migrated = new Store(path)
    try {
      const { db } = migrated
      assert.deepEqual(routineSpaces(db), new Set([space]))
      assert.deepEqual(inspect(db, space), {
        versions: [initialVersion],
        entries: [{ ...oldValue, createdAt, revision: 1 }],
      })
      assert.deepEqual(save(db, space, oldValue), { ...oldValue, createdAt })
      assert.equal(routineHistoryRevisions(db).get(space), 0)
      assert.throws(() => save(db, space, removed), { status: 409, message: /entry was removed/ })
      const firstChange = revise(db, space, 1, plan({ routine: { ...routine, name: 'Status report' } }))
      const newer = versionedSave(db, space, 2, entry())
      changed = { versions: firstChange.versions, entries: [newer, ...firstChange.entries] }
    } finally {
      migrated.close()
    }
    const reopened = new Store(path)
    try {
      assert.deepEqual(inspect(reopened.db, space), changed)
      assert.equal(routineHistoryRevisions(reopened.db).get(space), 1)
      assert.equal(listSpaces(reopened.db)[0].name, 'Status report')
    } finally {
      reopened.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('routine versions have their own complete history beyond the saved-entry cap', (t) => {
  const db = database(t)
  const space = spaceId()
  create(db, space)
  const saved = versionedSave(db, space, 1, entry())
  for (let revision = 1; revision <= 101; revision++) revise(db, space, revision, plan())
  const history = restore(db, space, 102, 1)
  assert.deepEqual(
    history.versions.map(({ revision }) => revision),
    Array.from({ length: 103 }, (_, index) => 103 - index),
  )
  assert.deepEqual(history.versions.at(-1), initialVersion)
  assert.deepEqual(history.entries, [saved])
})
