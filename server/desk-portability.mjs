import { deskRevision } from './desk-store.mjs'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function exactObject(value, keys) {
  return (
    value &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}

function validCopy(copy) {
  return (
    exactObject(copy, ['id', 'requestId', 'digest']) &&
    typeof copy.id === 'string' &&
    uuid.test(copy.id) &&
    typeof copy.requestId === 'string' &&
    uuid.test(copy.requestId) &&
    typeof copy.digest === 'string' &&
    /^[0-9a-f]{64}$/.test(copy.digest)
  )
}

// POST /api/desks/portability, using the existing local JSON request guard.
// Takes {space, copies:[{id, requestId, digest}]} with up to 128 entries.
// Each entry describes a revision-0 writeDesk request and its canonical digest.
// Returns {result: ['new' | 'copied' | 'conflict', ...]} in request order.
// Malformed input throws status 400. It saves no records or receipts and publishes no events.
// Actual copies use POST /api/desks with the same ID and request ID.
export function inspectDeskCopies(db, body) {
  if (
    !exactObject(body, ['space', 'copies']) ||
    (body.space !== 'content' && body.space !== 'operations') ||
    !Array.isArray(body.copies) ||
    body.copies.length > 128 ||
    !body.copies.every(validCopy)
  )
    throw Object.assign(new Error('Invalid workspace copy check.'), { status: 400 })

  deskRevision(db)
  const rows = db
    .prepare(
      `
    SELECT CASE
      WHEN receipt.digest = json_extract(copy.value, '$.digest') AND item.id IS NOT NULL THEN 'copied'
      WHEN receipt.request IS NOT NULL OR item.id IS NOT NULL THEN 'conflict'
      ELSE 'new'
    END AS status
    FROM json_each(?) AS copy
      LEFT JOIN desk_receipts AS receipt ON receipt.request = json_extract(copy.value, '$.requestId')
      LEFT JOIN desk_items AS item ON item.space = ? AND item.id = json_extract(copy.value, '$.id')
    ORDER BY CAST(copy.key AS INTEGER)
  `,
    )
    .all(JSON.stringify(body.copies), body.space)
  return { result: rows.map(({ status }) => status) }
}
