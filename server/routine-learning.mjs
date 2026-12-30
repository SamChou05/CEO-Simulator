const entryId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const actionFields = {
  learning: ['action', 'enabled'],
  forget: ['action', 'id'],
  correct: ['action', 'id', 'correction', 'expected'],
}

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status })
}

function routineSpace(db, space) {
  if (typeof space !== 'string' || !space.startsWith('custom-') || !entryId.test(space.slice(7)))
    fail('Choose a custom routine workspace.')
  const schema = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='desk_routines'").get()
  if (!schema || !db.prepare('SELECT 1 FROM desk_routines WHERE space=?').get(space))
    fail('This workspace has no routine.')
}

function ensureTables(db) {
  // A first save can initialize these tables inside its own transaction. Read
  // the schema again after a rollback instead of caching that initialization.
  const { count } = db
    .prepare(
      `
    SELECT count(*) AS count FROM sqlite_schema
    WHERE type='table' AND name IN ('desk_routine_learning', 'desk_routine_observations')
  `,
    )
    .get()
  if (count === 2) return
  db.exec(`
    CREATE TABLE IF NOT EXISTS desk_routine_learning (
      space TEXT PRIMARY KEY NOT NULL REFERENCES desk_routines(space) ON DELETE CASCADE,
      enabled INTEGER NOT NULL CHECK(enabled IN (0, 1))
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS desk_routine_observations (
      space TEXT NOT NULL REFERENCES desk_routine_learning(space) ON DELETE CASCADE,
      id TEXT NOT NULL,
      correction TEXT NOT NULL DEFAULT '' CHECK(length(correction) <= 300),
      PRIMARY KEY(space, id),
      FOREIGN KEY(space, id) REFERENCES desk_routine_entries(space, id) DEFERRABLE INITIALLY DEFERRED
    ) WITHOUT ROWID;
  `)
}

function readLearning(db, space) {
  const rows = db
    .prepare(
      `
    SELECT COALESCE(learning.enabled, 0) AS enabled, entry.id, entry.revision,
      entry.created_at AS createdAt, json_extract(entry.data, '$.title') AS title, observation.correction
    FROM desk_routines AS routine
    LEFT JOIN desk_routine_learning AS learning ON learning.space = routine.space
    LEFT JOIN desk_routine_observations AS observation ON observation.space = learning.space
    LEFT JOIN desk_routine_entries AS entry ON entry.space = observation.space AND entry.id = observation.id
    WHERE routine.space = ?
    ORDER BY entry.created_at DESC, entry.sequence DESC
  `,
    )
    .all(space)
  if (!rows.length) fail('This workspace has no routine.')
  const observations = rows.flatMap(({ id, revision, createdAt, title, correction }) =>
    id === null ? [] : [{ id, revision, createdAt, title, correction }],
  )
  return { enabled: rows[0].enabled === 1, observations }
}

export function learningState(db, space) {
  routineSpace(db, space)
  ensureTables(db)
  return readLearning(db, space)
}

function validateAction(action) {
  if (!action || Object.getPrototypeOf(action) !== Object.prototype) fail('Choose a valid learning action.')
  const name = Object.getOwnPropertyDescriptor(action, 'action')?.value
  const fields = typeof name === 'string' && Object.hasOwn(actionFields, name) && actionFields[name]
  if (
    !fields ||
    Reflect.ownKeys(action).length !== fields.length ||
    !fields.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(action, key)
      return descriptor?.enumerable && Object.hasOwn(descriptor, 'value')
    })
  )
    fail('Choose a valid learning action.')
  if (name === 'learning') {
    if (typeof action.enabled !== 'boolean') fail('Choose whether learning is enabled.')
    return
  }
  if (
    typeof action.id !== 'string' ||
    (!entryId.test(action.id) && !(name === 'forget' && action.id === '*'))
  )
    fail('Choose a saved observation.')
  if (name === 'correct') {
    for (const correction of [action.correction, action.expected])
      if (
        typeof correction !== 'string' ||
        correction.length > 300 ||
        !correction.isWellFormed() ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Bidi_Control}]/u.test(correction)
      )
        fail('Enter a correction up to 300 characters.')
  }
}

function correctObservation(db, space, id, correction, expected) {
  if (db.prepare('SELECT enabled FROM desk_routine_learning WHERE space=?').get(space)?.enabled !== 1)
    fail('Turn on learning before marking a correction.', 409)
  const changed = db
    .prepare(
      `
    UPDATE desk_routine_observations SET correction=?
    WHERE space=? AND id=? AND correction=? AND EXISTS (
      SELECT 1 FROM desk_routine_entries WHERE space=? AND id=? AND revision=COALESCE(
        (SELECT max(revision) FROM desk_routine_versions WHERE space=?), 1
      )
    )
  `,
    )
    .run(correction.trim() ? correction : '', space, id, expected, space, id, space)
  if (changed.changes !== 1)
    fail('This example changed or is no longer available. Review the latest version.', 409)
}

export function changeLearning(db, space, action) {
  validateAction(action)
  db.exec('BEGIN IMMEDIATE')
  try {
    routineSpace(db, space)
    ensureTables(db)
    if (action.action === 'learning') {
      db.prepare(
        `
        INSERT INTO desk_routine_learning (space, enabled) VALUES (?, ?)
        ON CONFLICT(space) DO UPDATE SET enabled=excluded.enabled
      `,
      ).run(space, Number(action.enabled))
    } else if (action.action === 'correct') {
      correctObservation(db, space, action.id, action.correction, action.expected)
    } else if (action.id === '*') {
      db.prepare('DELETE FROM desk_routine_observations WHERE space=?').run(space)
    } else {
      const removed = db
        .prepare('DELETE FROM desk_routine_observations WHERE space=? AND id=?')
        .run(space, action.id)
      if (removed.changes !== 1) fail('This observation is unavailable.', 409)
    }
    const result = readLearning(db, space)
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

// Called only after a new validated report is inserted, in its save transaction.
export function recordRoutineObservation(db, space, entry) {
  if (entry.inputs.some((input) => !input.trim())) return
  ensureTables(db)
  db.prepare(
    `
    INSERT INTO desk_routine_observations (space, id)
    SELECT space, ? FROM desk_routine_learning WHERE space=? AND enabled=1
    ON CONFLICT(space, id) DO NOTHING
  `,
  ).run(entry.id, space)
}

// The deferred entry reference lets removal and forgetting commit together.
export function removeRoutineObservation(db, space, id) {
  ensureTables(db)
  db.prepare('DELETE FROM desk_routine_observations WHERE space=? AND id=?').run(space, id)
}
