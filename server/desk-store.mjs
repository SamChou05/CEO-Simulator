import { createHash } from 'node:crypto'
import { privateText } from './files/private.mjs'

// These records belong to the local Relay installation. Opening, removing or
// resetting a coding project must never change an editorial draft or task.
const revisionQueries = new WeakMap()
function ensureTables(db) {
  if (revisionQueries.has(db)) return
  db.exec(`
    CREATE TABLE IF NOT EXISTS desk_receipts (
      sequence INTEGER PRIMARY KEY, request TEXT NOT NULL UNIQUE,
      digest TEXT NOT NULL, updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS desk_items (
      space TEXT NOT NULL CHECK(space IN ('content','operations')), id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK(revision > 0), data TEXT NOT NULL,
      sequence INTEGER NOT NULL UNIQUE REFERENCES desk_receipts(sequence),
      PRIMARY KEY(space,id)
    );
  `)
  revisionQueries.set(db, db.prepare('SELECT coalesce(max(sequence),0) AS revision FROM desk_receipts'))
}

export function deskRevision(db) {
  ensureTables(db)
  return revisionQueries.get(db).get().revision
}

export function readDesks(db) {
  ensureTables(db)
  const result = { content: [], operations: [], revision: 0 }
  // The first row's sequence is the latest commit, even for archived items.
  // Use one snapshot rather than reading rows and the version separately.
  const rows = db
    .prepare(
      `
    SELECT space,id,revision,data,sequence,updated AS updatedAt
    FROM desk_items JOIN desk_receipts USING(sequence) ORDER BY sequence DESC
  `,
    )
    .all()
  for (const { space, id, revision, data, updatedAt } of rows)
    result[space].push({ id, revision, ...JSON.parse(data), updatedAt })
  result.revision = rows[0]?.sequence ?? 0
  return result
}

// The records permission covers the active workspace's index only. Project
// the allowed fields in SQL so draft text and notes stay outside the handler.
export function readDeskRecordSummaries(db, space) {
  if (space !== 'content' && space !== 'operations') throw new Error('This workspace has no record index.')
  ensureTables(db)
  const limit = 100
  const rows = db
    .prepare(
      `
      SELECT id, json_extract(data,'$.title') AS title, json_extract(data,'$.stage') AS stage,
        json_extract(data,'$.label') AS label, json_extract(data,'$.date') AS date
      FROM desk_items WHERE space=? AND json_extract(data,'$.archived')=0
      ORDER BY sequence DESC LIMIT ?`,
    )
    .all(space, limit + 1)
  const records = rows
    .slice(0, limit)
    .filter(({ title, label }) =>
      [title, label].every((s) => !privateText(s) && !/[\p{Cc}\p{Bidi_Control}]/u.test(s)),
    )
  return { records, truncated: records.length !== rows.length }
}

const stages = {
  content: ['draft', 'review', 'scheduled', 'published'],
  operations: ['todo', 'doing', 'blocked', 'done'],
}
const uuid = (s) =>
  typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s)

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status })
}

function fields(record, names) {
  if (
    !record ||
    typeof record !== 'object' ||
    Object.getPrototypeOf(record) !== Object.prototype ||
    Object.keys(record).length !== names.length ||
    !names.every((name) => Object.hasOwn(record, name))
  )
    fail('Unexpected or missing workspace fields.')
}

function validDate(date) {
  if (date === '') return true
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')) return false
  const day = Date.parse(date + 'T00:00:00Z')
  return Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === date
}

function text(value, max) {
  return typeof value === 'string' && value.length <= max && !value.includes('\0') && value.isWellFormed()
}

function validate(action) {
  fields(action, ['space', 'requestId', 'item'])
  const { space, requestId, item } = action
  if (typeof space !== 'string' || !Object.hasOwn(stages, space)) fail('Unknown workspace.')
  fields(item, ['id', 'revision', 'title', 'body', 'stage', 'date', 'label', 'archived'])
  const { id, revision, title, body, stage, date, label, archived } = item
  if (!uuid(id) || !uuid(requestId)) fail('Invalid item or request ID.')
  if (!Number.isSafeInteger(revision) || revision < 0 || !Number.isSafeInteger(revision + 1))
    fail('Invalid item revision.')
  if (!text(title, 160) || !title.trim() || /[\r\n]/.test(title))
    fail('Enter a title on one line, up to 160 characters.')
  if (!text(label, 80) || /[\r\n]/.test(label)) fail('Use a label on one line, up to 80 characters.')
  if (!text(body, 50000)) fail('Enter text up to 50,000 characters.')
  if (!stages[space].includes(stage)) fail('Choose a stage for this workspace.')
  if (!validDate(date)) fail('Enter a valid date in YYYY-MM-DD format.')
  if (stage === 'scheduled' && !date) fail('Choose a date for scheduled content.')
  if (typeof archived !== 'boolean') fail('Invalid archive state.')
  return { title, body, stage, date, label, archived }
}

export function writeDesk(db, action) {
  const data = validate(action)
  const {
    space,
    requestId,
    item: { id, revision },
  } = action
  // Bind retries to the canonical input. The digest and original timestamp
  // suffice to replay the exact response without retaining old document bodies.
  const digest = createHash('sha256')
    .update(JSON.stringify([space, id, revision, data]))
    .digest('hex')
  ensureTables(db)
  db.exec('BEGIN IMMEDIATE')
  try {
    const receipt = db.prepare('SELECT digest,updated FROM desk_receipts WHERE request=?').get(requestId)
    const updatedAt = receipt?.updated ?? Date.now()
    if (receipt) {
      if (receipt.digest !== digest) fail('This request ID was used for a different change.', 409)
    } else {
      const saved = db
        .prepare('INSERT INTO desk_receipts(request,digest,updated) VALUES(?,?,?)')
        .run(requestId, digest, updatedAt)
      if (saved.changes !== 1) throw new Error('Could not save this workspace request.')
      const sequence = saved.lastInsertRowid
      const json = JSON.stringify(data)
      const change =
        revision === 0
          ? db
              .prepare(
                `INSERT INTO desk_items(space,id,revision,data,sequence) VALUES(?,?,1,?,?)
                      ON CONFLICT(space,id) DO NOTHING`,
              )
              .run(space, id, json, sequence)
          : db
              .prepare(
                `UPDATE desk_items SET revision=revision+1,data=?,sequence=?
                      WHERE space=? AND id=? AND revision=?`,
              )
              .run(json, sequence, space, id, revision)
      if (change.changes !== 1) fail('This item changed. Refresh to review the latest version.', 409)
    }
    db.exec('COMMIT')
    return { id, revision: revision + 1, ...data, updatedAt }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
