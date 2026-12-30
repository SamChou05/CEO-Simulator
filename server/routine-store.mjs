import { createSpace, hasSpace } from './desk-spaces.mjs'
import { recordRoutineObservation, removeRoutineObservation } from './routine-learning.mjs'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const spacePrefix = 'custom-'
const historyLimit = 100
const layouts = ['columns', 'stacked', 'writing-first']
const accents = ['default', 'teal', 'amber', 'rose', 'blue']
const reservedSpaceNames = ['coding', 'today', 'content', 'operations']
const actionFields = {
  create: ['action', 'space', 'routine'],
  open: ['action', 'space'],
  inspect: ['action', 'space'],
  revise: ['action', 'space', 'revision', 'plan'],
  restore: ['action', 'space', 'revision', 'target'],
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

function validateRoutinePlan(value, fieldCount) {
  requireFields(value, ['routine', 'sources', 'layout', 'accent'])
  const { sources, layout, accent } = value
  const routine = validateRoutine(value.routine)
  if (!layouts.includes(layout)) fail('Choose a supported layout for this routine.')
  if (!accents.includes(accent)) fail('Choose a supported accent for this routine.')
  if (!Array.isArray(sources) || sources.length !== routine.fields.length)
    fail('Supply a field source for each proposed routine field.')
  const used = new Set()
  for (const source of sources) {
    if (!Number.isSafeInteger(source) || source < -1 || source >= fieldCount)
      fail('Each field source must be an existing field or a new field.')
    if (source === -1) continue
    if (used.has(source)) fail('An existing field can be used only once in a routine plan.')
    used.add(source)
  }
  return { routine, sources, layout, accent }
}

function validateRevision(revision) {
  if (!Number.isSafeInteger(revision) || revision < 1) fail('Invalid routine revision.')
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
  transaction(db, () => {
    db.exec(`
    CREATE TABLE IF NOT EXISTS desk_routines (
      space TEXT PRIMARY KEY NOT NULL REFERENCES custom_spaces(id) ON DELETE CASCADE,
      definition TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS desk_routine_versions (
      space TEXT NOT NULL REFERENCES desk_routines(space) ON DELETE CASCADE,
      revision INTEGER NOT NULL CHECK(revision > 1),
      data TEXT NOT NULL, PRIMARY KEY(space, revision)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS desk_routine_entries (
      sequence INTEGER PRIMARY KEY,
      space TEXT NOT NULL REFERENCES desk_routines(space) ON DELETE CASCADE,
      id TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1 CHECK(revision >= 1),
      UNIQUE(space, id)
    );
    CREATE TABLE IF NOT EXISTS desk_routine_entry_removals (
      space TEXT NOT NULL REFERENCES desk_routines(space) ON DELETE CASCADE,
      id TEXT NOT NULL, PRIMARY KEY(space, id)
    ) WITHOUT ROWID;
    `)
    const columns = db.prepare('PRAGMA table_info(desk_routine_entries)').all()
    if (!columns.some(({ name }) => name === 'revision'))
      db.exec(
        'ALTER TABLE desk_routine_entries ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK(revision >= 1)',
      )
    const routines = db.prepare('PRAGMA table_info(desk_routines)').all()
    if (!routines.some(({ name }) => name === 'history_revision'))
      db.exec('ALTER TABLE desk_routines ADD COLUMN history_revision INTEGER NOT NULL DEFAULT 0')
  })
  initialized.add(db)
}

export function routineSpaces(db) {
  return new Set(routineHistoryRevisions(db).keys())
}

export function routineHistoryRevisions(db) {
  ensureTables(db)
  return new Map(
    db
      .prepare('SELECT space, history_revision AS revision FROM desk_routines')
      .all()
      .map(({ space, revision }) => [space, revision]),
  )
}

function advanceHistory(db, space) {
  db.prepare('UPDATE desk_routines SET history_revision = history_revision + 1 WHERE space=?').run(space)
}

function transaction(db, change, begin = 'BEGIN IMMEDIATE') {
  db.exec(begin)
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

// The original definition is the immutable first revision, including for databases
// created before routine editing was available.
function initialVersion(data) {
  const routine = JSON.parse(data)
  return {
    revision: 1,
    routine,
    fieldIds: routine.fields.map((_, index) => `initial-${index}`),
    layout: 'columns',
    accent: 'default',
  }
}

function currentVersion(db, space, original) {
  const latest = db
    .prepare('SELECT data FROM desk_routine_versions WHERE space=? ORDER BY revision DESC LIMIT 1')
    .get(space)
  return latest ? JSON.parse(latest.data) : initialVersion(original)
}

function requireCurrent(expected, current) {
  if (expected !== current.revision)
    fail('This routine has changed. Open the latest version before trying again.', 409)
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

function readEntry({ data, createdAt, revision }, versioned) {
  const entry = { ...JSON.parse(data), createdAt }
  return versioned ? { ...entry, revision } : entry
}

function entries(db, space, versioned) {
  return db
    .prepare(
      'SELECT data, created_at AS createdAt, revision FROM desk_routine_entries WHERE space=? ORDER BY sequence DESC',
    )
    .all(space)
    .map((entry) => readEntry(entry, versioned))
}

function inspectRoutine(db, space, original) {
  const versions = db
    .prepare('SELECT data FROM desk_routine_versions WHERE space=? ORDER BY revision DESC')
    .all(space)
    .map(({ data }) => JSON.parse(data))
  versions.push(initialVersion(original))
  return { versions, entries: entries(db, space, true) }
}

function renameSpace(db, space, name) {
  // Match the registry's canonical uniqueness and reserved workspace names.
  const canonical = name.normalize('NFKC').toLowerCase()
  if (reservedSpaceNames.includes(canonical)) fail('This workspace name is already in use.', 409)
  const renamed = db
    .prepare('UPDATE OR IGNORE custom_spaces SET name=?, canonical=? WHERE id=?')
    .run(name, canonical, space)
  if (renamed.changes !== 1) fail('This workspace name is already in use.', 409)
}

function plannedVersion(plan, current) {
  const { routine, sources, layout, accent } = validateRoutinePlan(plan, current.fieldIds.length)
  const revision = current.revision + 1
  const fieldIds = sources.map((source, index) =>
    source === -1 ? `revision-${revision}-${index}` : current.fieldIds[source],
  )
  return { revision, routine, fieldIds, layout, accent }
}

function restoredVersion(db, space, original, current, target) {
  if (target >= current.revision) fail('Choose an older routine revision to restore.')
  const revision = current.revision + 1
  if (target === 1) return { ...initialVersion(original), revision }
  const saved = db
    .prepare('SELECT data FROM desk_routine_versions WHERE space=? AND revision=?')
    .get(space, target)
  if (!saved) fail('This routine revision is unavailable.')
  return { ...JSON.parse(saved.data), revision }
}

function changeRoutine(db, space, original, body) {
  validateRevision(body.revision)
  if (body.action === 'restore') validateRevision(body.target)
  return transaction(db, () => {
    const current = currentVersion(db, space, original)
    requireCurrent(body.revision, current)
    const next =
      body.action === 'revise'
        ? plannedVersion(body.plan, current)
        : restoredVersion(db, space, original, current, body.target)
    if (next.routine.name !== current.routine.name) renameSpace(db, space, next.routine.name)
    const saved = db
      .prepare('INSERT INTO desk_routine_versions (space, revision, data) VALUES (?, ?, ?)')
      .run(space, next.revision, JSON.stringify(next))
    if (saved.changes !== 1) throw new Error('Could not save this routine revision.')
    return inspectRoutine(db, space, original)
  })
}

function requireAvailableRun(db, space, revision, runId, entryId) {
  if (typeof runId !== 'string' || !uuid.test(runId)) fail('Invalid automation run ID.')
  // The scheduler initializes its own tables, so they may not exist yet.
  const runs = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='desk_routine_runs'").get()
  const completed =
    runs &&
    db
      .prepare(
        `
      SELECT 1 FROM desk_routine_runs AS run JOIN desk_routine_jobs AS job ON job.id=run.job
      WHERE run.id=? AND run.status='complete' AND job.space=? AND job.revision=?
    `,
      )
      .get(runId, space, revision)
  if (!completed) fail('This report is unavailable for this routine version.', 409)

  // BEGIN IMMEDIATE serializes this check with insertion. Only the bounded
  // live history claims a run, so removing an entry frees it automatically.
  const saved = db
    .prepare("SELECT id FROM desk_routine_entries WHERE space=? AND json_extract(data, '$.runId')=? LIMIT 1")
    .get(space, runId)
  if (saved && saved.id !== entryId) fail('This report was already saved. Your draft is still here.', 409)
}

function saveEntry(db, space, original, body) {
  const versioned = Object.hasOwn(body, 'revision')
  const revision = versioned ? body.revision : 1
  const report = Object.hasOwn(body, 'runId')
  validateRevision(revision)
  return transaction(db, () => {
    if (report) requireAvailableRun(db, space, revision, body.runId, body.entry?.id)
    const current = currentVersion(db, space, original)
    requireCurrent(revision, current)
    const entry = validateEntry(body.entry, current.routine)
    if (report) entry.runId = body.runId
    const data = JSON.stringify(entry)
    const prior = db
      .prepare(
        'SELECT data, created_at AS createdAt, revision FROM desk_routine_entries WHERE space=? AND id=?',
      )
      .get(space, entry.id)
    if (prior) {
      if (prior.data !== data || prior.revision !== current.revision)
        fail('This entry ID is already in use for a different draft.', 409)
      return readEntry(prior, versioned)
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
      .prepare(
        'INSERT INTO desk_routine_entries (space, id, data, created_at, revision) VALUES (?, ?, ?, ?, ?)',
      )
      .run(space, entry.id, data, createdAt, current.revision)
    if (saved.changes !== 1) throw new Error('Could not save this routine entry.')
    advanceHistory(db, space)
    recordRoutineObservation(db, space, entry)
    return versioned ? { ...entry, createdAt, revision: current.revision } : { ...entry, createdAt }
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
      advanceHistory(db, space)
      removeRoutineObservation(db, space, id)
    }
    return { id }
  })
}

export function routineStore(db, body) {
  const action = body?.action
  if (typeof action !== 'string' || !Object.hasOwn(actionFields, action)) fail('Unknown routine action.')
  const optional = action === 'save' ? ['revision', 'runId'].filter((key) => Object.hasOwn(body, key)) : []
  requireFields(body, [...actionFields[action], ...optional])
  const { space } = body
  requireRoutineSpace(space)

  // Initialize the workspace registry before the write transaction so its cached
  // statements survive a rollback on the first routine creation.
  const exists = hasSpace(db, space)
  ensureTables(db)
  if (action === 'create') return createRoutine(db, space, body.routine)
  if (!exists) fail('This workspace is unavailable.')
  const data = definition(db, space)
  if (action === 'open') {
    if (!data) return null
    return transaction(
      db,
      () => ({
        routine: currentVersion(db, space, data).routine,
        entries: entries(db, space, false),
      }),
      'BEGIN',
    )
  }
  if (!data) fail('This workspace has no routine.')
  if (action === 'inspect') return transaction(db, () => inspectRoutine(db, space, data), 'BEGIN')
  if (action === 'revise' || action === 'restore') return changeRoutine(db, space, data, body)
  if (action === 'save') return saveEntry(db, space, data, body)
  return removeEntry(db, space, body.id)
}

function requireRoutineSpace(space) {
  if (
    typeof space !== 'string' ||
    !space.startsWith(spacePrefix) ||
    !uuid.test(space.slice(spacePrefix.length))
  )
    fail('Choose a custom workspace for this routine.')
}

// A provider-bound draft needs only the active setup. Avoid reading the
// user's saved entries and historic revisions for each pre-send check.
export function activeRoutineVersion(db, space) {
  requireRoutineSpace(space)
  if (!hasSpace(db, space)) fail('This workspace is unavailable.')
  ensureTables(db)
  const original = definition(db, space)
  if (!original) fail('This workspace has no routine.')
  return currentVersion(db, space, original)
}
