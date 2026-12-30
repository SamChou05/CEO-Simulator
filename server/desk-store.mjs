import { createHash, randomUUID } from 'node:crypto'
import { deskRecordStages, validCreateRecordInput, validRecordDate } from './component-api-spec.mjs'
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
    CREATE TABLE IF NOT EXISTS desk_record_create_results (
      sequence INTEGER PRIMARY KEY REFERENCES desk_receipts(sequence), result TEXT NOT NULL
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
  if (typeof space !== 'string' || !Object.hasOwn(deskRecordStages, space))
    throw new Error('This workspace has no record index.')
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

function text(value, max) {
  return typeof value === 'string' && value.length <= max && !value.includes('\0') && value.isWellFormed()
}

function validate(action) {
  fields(action, ['space', 'requestId', 'item'])
  const { space, requestId, item } = action
  if (typeof space !== 'string' || !Object.hasOwn(deskRecordStages, space)) fail('Unknown workspace.')
  fields(item, ['id', 'revision', 'title', 'body', 'stage', 'date', 'label', 'archived'])
  const { id, revision, title, body, stage, date, label, archived } = item
  if (!uuid(id) || !uuid(requestId)) fail('Invalid item or request ID.')
  if (!Number.isSafeInteger(revision) || revision < 0 || !Number.isSafeInteger(revision + 1))
    fail('Invalid item revision.')
  if (!text(title, 160) || !title.trim() || /[\r\n]/.test(title))
    fail('Enter a title on one line, up to 160 characters.')
  if (!text(label, 80) || /[\r\n]/.test(label)) fail('Use a label on one line, up to 80 characters.')
  if (!text(body, 50000)) fail('Enter text up to 50,000 characters.')
  if (!deskRecordStages[space].includes(stage)) fail('Choose a stage for this workspace.')
  if (!validRecordDate(date)) fail('Enter a valid date in YYYY-MM-DD format.')
  if (stage === 'scheduled' && !date) fail('Choose a date for scheduled content.')
  if (typeof archived !== 'boolean') fail('Invalid archive state.')
  return { title, body, stage, date, label, archived }
}

function transaction(db, change) {
  ensureTables(db)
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

function saveChange(db, space, id, revision, data, request, digest, updatedAt) {
  const saved = db
    .prepare('INSERT INTO desk_receipts(request,digest,updated) VALUES(?,?,?)')
    .run(request, digest, updatedAt)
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
  return sequence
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
  return transaction(db, () => {
    const receipt = db.prepare('SELECT digest,updated FROM desk_receipts WHERE request=?').get(requestId)
    const updatedAt = receipt?.updated ?? Date.now()
    if (receipt) {
      if (receipt.digest !== digest) fail('This request ID was used for a different change.', 409)
    } else saveChange(db, space, id, revision, data, requestId, digest, updatedAt)
    return { id, revision: revision + 1, ...data, updatedAt }
  })
}

function createRequest({ key, digest }) {
  if (
    typeof key !== 'string' ||
    !/^[-\w]{1,128}$/.test(key) ||
    typeof digest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(digest)
  )
    fail('Invalid record request identity.')
  // Use one namespace across both desks so a retry cannot be retargeted.
  return 'component-create:' + key
}

function recordCreateResult(db, request, digest) {
  const receipt = db
    .prepare(
      `
      SELECT digest,result FROM desk_receipts
      LEFT JOIN desk_record_create_results USING(sequence) WHERE request=?
    `,
    )
    .get(request)
  if (!receipt) return
  if (receipt.digest !== digest) fail('This request key belongs to a different record creation.', 409)
  if (receipt.result === null) fail('This record was already created. The saved response expired.', 409)
  return JSON.parse(receipt.result)
}

export function lookupDeskRecordCreate(db, call) {
  ensureTables(db)
  return recordCreateResult(db, createRequest(call), call.digest)
}

export function createDeskRecord(db, space, input, call, result) {
  if (
    typeof space !== 'string' ||
    !Object.hasOwn(deskRecordStages, space) ||
    !validCreateRecordInput(input, space)
  )
    fail('Invalid workspace record.')
  const { title, body, label, date, stage } = input
  const data = { title, body, stage, date, label, archived: false }
  const request = createRequest(call)
  const { digest } = call
  const response = JSON.stringify(result)
  return transaction(db, () => {
    const prior = recordCreateResult(db, request, digest)
    if (prior !== undefined) return prior
    const sequence = saveChange(db, space, randomUUID(), 0, data, request, digest, Date.now())
    const saved = db
      .prepare('INSERT INTO desk_record_create_results(sequence,result) VALUES(?,?)')
      .run(sequence, response)
    if (saved.changes !== 1) throw new Error('Could not save the record creation response.')
    // Retain the request identity even after aging out the bounded response.
    db.prepare(
      `
      DELETE FROM desk_record_create_results WHERE sequence <= (
        SELECT sequence FROM desk_record_create_results ORDER BY sequence DESC LIMIT 1 OFFSET 64
      )
    `,
    ).run()
    return result
  })
}
