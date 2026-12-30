import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createSpace, listSpaces } from '../server/desk-spaces.mjs'
import { routineSpaces, routineStore } from '../server/routine-store.mjs'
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
      assert.deepEqual(remove(db, space, second.id), { id: second.id })
      assert.deepEqual(remove(db, space, second.id), { id: second.id })
    } finally {
      reopened.close()
    }

    const afterRemoval = new Store(path)
    try {
      assert.throws(() => save(afterRemoval.db, space, next), { status: 409, message: /entry was removed/ })
      assert.deepEqual(open(afterRemoval.db, space), { routine, entries: [saved] })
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
