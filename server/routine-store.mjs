import { createSpace, hasSpace } from './desk-spaces.mjs'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const spacePrefix = 'custom-'
const historyLimit = 100
const actionFields = {
  create: ['action', 'space', 'routine'],
  open: ['action', 'space'],
  save: ['action', 'space', 'entry'],
  remove: ['action', 'space', 'id'],
}
const initialized = new WeakSet()

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status })
}

function requireFields(value, fields) {
  if (
    !value ||
    typeof value !== 'object' ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).length !== fields.length ||
    !fields.every((field) => Object.hasOwn(value, field))
  )
    fail('Unexpected or missing routine fields.')
}

function text(value, min, max) {
  return (
    typeof value === 'string' &&
    value.length >= min &&
    value.length <= max &&
    value.isWellFormed() &&
    !value.includes('\0')
  )
}

function plainText(value, max) {
  return text(value, 1, max) && !!value.trim() && !/[\p{Cc}\p{Bidi_Control}]/u.test(value)
}

export function validateRoutine(value) {
  requireFields(value, ['name', 'instructions', 'fields'])
  const { name, instructions, fields } = value
  if (!plainText(name, 48)) fail('Enter a plain text routine name up to 48 characters.')
  if (!text(instructions, 1, 2000) || !instructions.trim())
    fail('Enter routine instructions up to 2,000 characters.')
  if (!Array.isArray(fields) || fields.length < 1 || fields.length > 6)
    fail('Add 1 to 6 fields to the routine.')
  for (const field of fields) {
    if (!plainText(field, 60)) fail('Enter a plain text label up to 60 characters for each field.')
  }
  if (new Set(fields.map((field) => field.trim().toLowerCase())).size !== fields.length)
    fail('Use a distinct label for each field.')
  return { name: name.trim(), instructions, fields }
}

export function validateRoutineInputs(inputs, fieldCount) {
  if (!Array.isArray(inputs) || inputs.length !== fieldCount) fail('Supply a value for each routine field.')
  for (const input of inputs) {
    if (!text(input, 0, 8000)) fail('Enter up to 8,000 characters per routine field.')
  }
  return inputs
}

function validateEntryId(id) {
  if (typeof id !== 'string' || !uuid.test(id)) fail('Invalid routine entry ID.')
}

function validateEntry(value, routine) {
  requireFields(value, ['id', 'title', 'inputs', 'output'])
  const { id, title, inputs, output } = value
  validateEntryId(id)
  if (!plainText(title, 160)) fail('Enter a plain text title up to 160 characters.')
  validateRoutineInputs(inputs, routine.fields.length)
  if (!text(output, 1, 16000) || !output.trim()) fail('Enter output up to 16,000 characters.')
  return { id, title, inputs, output }
}

function ensureTables(db) {
  if (initialized.has(db)) return
  db.exec(`
    CREATE TABLE IF NOT EXISTS desk_routines (
      space TEXT PRIMARY KEY NOT NULL REFERENCES custom_spaces(id) ON DELETE CASCADE,
      definition TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS desk_routine_entries (
      sequence INTEGER PRIMARY KEY,
      space TEXT NOT NULL REFERENCES desk_routines(space) ON DELETE CASCADE,
      id TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL,
      UNIQUE(space, id)
    );
    CREATE TABLE IF NOT EXISTS desk_routine_entry_removals (
      space TEXT NOT NULL REFERENCES desk_routines(space) ON DELETE CASCADE,
      id TEXT NOT NULL, PRIMARY KEY(space, id)
    ) WITHOUT ROWID;
  `)
  initialized.add(db)
}

export function routineSpaces(db) {
  ensureTables(db)
  return new Set(
    db
      .prepare('SELECT space FROM desk_routines')
      .all()
      .map(({ space }) => space),
  )
}

function transaction(db, change) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = change()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function definition(db, space) {
  return db.prepare('SELECT definition FROM desk_routines WHERE space=?').get(space)?.definition
}

function createRoutine(db, space, value) {
  const routine = validateRoutine(value)
  const data = JSON.stringify(routine)
  return transaction(db, () => {
    const prior = definition(db, space)
    if (prior === data) return { id: space, name: routine.name }
    if (prior || hasSpace(db, space)) fail('This workspace ID is already in use.', 409)
    let workspace
    try {
      workspace = createSpace(db, { id: space, name: routine.name })
    } catch (error) {
      if (error.message === 'This workspace name is already in use.') fail(error.message, 409)
      throw error
    }
    const saved = db.prepare('INSERT INTO desk_routines (space, definition) VALUES (?, ?)').run(space, data)
    if (saved.changes !== 1) throw new Error('Could not save this routine.')
    return workspace
  })
}

function readEntry({ data, createdAt }) {
  return { ...JSON.parse(data), createdAt }
}

function saveEntry(db, space, entry) {
  const data = JSON.stringify(entry)
  return transaction(db, () => {
    const prior = db
      .prepare('SELECT data, created_at AS createdAt FROM desk_routine_entries WHERE space=? AND id=?')
      .get(space, entry.id)
    if (prior) {
      if (prior.data !== data) fail('This entry ID is already in use for a different draft.', 409)
      return readEntry(prior)
    }
    const removed = db
      .prepare('SELECT 1 FROM desk_routine_entry_removals WHERE space=? AND id=?')
      .get(space, entry.id)
    if (removed) fail('This entry was removed. Save a new entry to add this draft again.', 409)
    const { count } = db
      .prepare('SELECT count(*) AS count FROM desk_routine_entries WHERE space=?')
      .get(space)
    if (count >= historyLimit)
      fail(`This routine already has ${historyLimit} entries. Remove an entry to save another.`, 409)
    const createdAt = Date.now()
    const saved = db
      .prepare('INSERT INTO desk_routine_entries (space, id, data, created_at) VALUES (?, ?, ?, ?)')
      .run(space, entry.id, data, createdAt)
    if (saved.changes !== 1) throw new Error('Could not save this routine entry.')
    return { ...entry, createdAt }
  })
}

function removeEntry(db, space, id) {
  validateEntryId(id)
  return transaction(db, () => {
    const deleted = db.prepare('DELETE FROM desk_routine_entries WHERE space=? AND id=?').run(space, id)
    // Retain only the ID so a delayed save cannot restore a deleted draft.
    if (deleted.changes === 1) {
      const recorded = db
        .prepare('INSERT INTO desk_routine_entry_removals (space, id) VALUES (?, ?)')
        .run(space, id)
      if (recorded.changes !== 1) throw new Error('Could not record this routine entry removal.')
    }
    return { id }
  })
}

export function routineStore(db, body) {
  const action = body?.action
  if (typeof action !== 'string' || !Object.hasOwn(actionFields, action)) fail('Unknown routine action.')
  requireFields(body, actionFields[action])
  const { space } = body
  if (
    typeof space !== 'string' ||
    !space.startsWith(spacePrefix) ||
    !uuid.test(space.slice(spacePrefix.length))
  )
    fail('Choose a custom workspace for this routine.')

  // Initialize the workspace registry before the write transaction so its cached
  // statements survive a rollback on the first routine creation.
  const exists = hasSpace(db, space)
  ensureTables(db)
  if (action === 'create') return createRoutine(db, space, body.routine)
  if (!exists) fail('This workspace is unavailable.')
  const data = definition(db, space)
  if (action === 'open') {
    if (!data) return null
    const entries = db
      .prepare(
        'SELECT data, created_at AS createdAt FROM desk_routine_entries WHERE space=? ORDER BY sequence DESC',
      )
      .all(space)
      .map(readEntry)
    return { routine: JSON.parse(data), entries }
  }
  if (!data) fail('This workspace has no routine.')
  if (action === 'save') return saveEntry(db, space, validateEntry(body.entry, JSON.parse(data)))
  return removeEntry(db, space, body.id)
}
