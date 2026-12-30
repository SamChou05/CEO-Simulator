// Only the host opens SQLite. All scopes, request keys and digests come from
// the host alongside a plain JSON value returned by the isolated handler.
import { privateText } from './files/private.mjs'
import { hasSpace } from './desk-spaces.mjs'

const maxStores = 64
const replayWindow = 64
const identifier = (s) => typeof s === 'string' && /^[\w-]{1,128}$/.test(s)
const ready = new WeakSet()

// Keep the existing project foreign key and deletion semantics intact. A
// workspace and a project may share an ID without sharing data or receipts.
function ensureDeskStorage(db) {
  if (ready.has(db)) return
  db.exec(`
    CREATE TABLE IF NOT EXISTS desk_api_data(
      space TEXT NOT NULL, component TEXT NOT NULL, api TEXT NOT NULL,
      revision INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(space,component,api)
    );
    CREATE TABLE IF NOT EXISTS desk_api_calls(
      space TEXT NOT NULL, component TEXT NOT NULL, api TEXT NOT NULL,
      revision INTEGER NOT NULL, request TEXT NOT NULL, digest TEXT NOT NULL, result TEXT,
      PRIMARY KEY(space,request), UNIQUE(space,component,api,revision),
      FOREIGN KEY(space,component,api) REFERENCES desk_api_data(space,component,api) ON DELETE CASCADE
    );
  `)
  ready.add(db)
}

// Only these fixed table and column names are interpolated. All identifiers
// supplied by the caller are bound as values.
function storage(db, owner, component, api) {
  if (identifier(component) && identifier(api)) {
    if (identifier(owner) && db.prepare('SELECT 1 FROM projects WHERE id=?').get(owner))
      return { prefix: 'component_api', column: 'project', id: owner }
    if (identifier(owner?.space) && hasSpace(db, owner.space)) {
      ensureDeskStorage(db)
      return { prefix: 'desk_api', column: 'space', id: owner.space }
    }
  }
  throw new Error('This workspace or API is unavailable.')
}

function encode(value, maxBytes) {
  let json
  try {
    if (!value || Object.getPrototypeOf(value) !== Object.prototype) throw new Error()
    json = JSON.stringify(value, (_, v) => {
      if (typeof v === 'number' && !Number.isFinite(v)) throw new Error()
      if (!['object', 'boolean', 'number', 'string'].includes(typeof v)) throw new Error()
      return v
    })
    if (!json.startsWith('{') || privateText(json)) throw new Error()
  } catch {
    throw new Error('The API must return a JSON object without private credentials.')
  }
  if (Buffer.byteLength(json) > maxBytes)
    throw new Error('The API exceeded its storage or result size limit.')
  return json
}

export function readApiStore({ db }, owner, component, api) {
  const { prefix, column, id } = storage(db, owner, component, api)
  const row = db
    .prepare(`SELECT revision,data FROM ${prefix}_data WHERE ${column}=? AND component=? AND api=?`)
    .get(id, component, api)
  return row ? { store: JSON.parse(row.data), revision: row.revision } : { store: {}, revision: 0 }
}

export function lookupApiCall({ db }, owner, component, api, call) {
  return lookup(db, storage(db, owner, component, api), component, api, call)
}

function lookup(db, { prefix, column, id }, component, api, { key, digest }) {
  if (!identifier(key) || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest))
    throw new Error('Invalid API request identity.')
  const receipt = db
    .prepare(`SELECT component,api,digest,result FROM ${prefix}_calls WHERE ${column}=? AND request=?`)
    .get(id, key)
  if (!receipt) return
  if (receipt.component !== component || receipt.api !== api || receipt.digest !== digest)
    throw new Error('This request key belongs to a different API call.')
  if (receipt.result === null) throw new Error('This API call already completed. Its saved response expired.')
  return JSON.parse(receipt.result)
}

export function commitApiStore({ db }, owner, component, api, call) {
  const { revision, store, key, digest, result } = call
  // Ensure the workspace tables exist outside the transaction so that a
  // failed first write cannot roll back their creation.
  if (owner?.space) ensureDeskStorage(db)
  // No asynchronous work inside the transaction. Two workers may have run
  // concurrently against the same prior revision, even for the same key.
  db.exec('BEGIN IMMEDIATE')
  try {
    const target = storage(db, owner, component, api)
    const { prefix, column, id } = target
    const scope = [id, component, api]
    const prior = lookup(db, target, component, api, call)
    if (prior !== undefined) {
      db.exec('COMMIT')
      return prior
    }
    if (!Number.isSafeInteger(revision) || revision < 0 || !Number.isSafeInteger(revision + 1))
      throw new Error('Invalid API storage revision.')
    const data = encode(store, 32768)
    const response = encode(result, 8192)
    const stale = 'API data changed. Refresh and try again.'
    if (revision === 0) {
      const { count } = db.prepare(`SELECT count(*) AS count FROM ${prefix}_data WHERE ${column}=?`).get(id)
      if (count >= maxStores) throw new Error('This workspace reached its API storage limit.')
      const inserted = db
        .prepare(
          `INSERT INTO ${prefix}_data(${column},component,api,revision,data) VALUES(?,?,?,1,?) ON CONFLICT DO NOTHING`,
        )
        .run(...scope, data)
      if (inserted.changes !== 1) throw new Error(stale)
    } else {
      const updated = db
        .prepare(
          `UPDATE ${prefix}_data SET revision=revision+1,data=? WHERE ${column}=? AND component=? AND api=? AND revision=?`,
        )
        .run(data, ...scope, revision)
      if (updated.changes !== 1) throw new Error(stale)
    }
    const saved = db
      .prepare(
        `INSERT INTO ${prefix}_calls(${column},component,api,revision,request,digest,result) VALUES(?,?,?,?,?,?,?)`,
      )
      .run(...scope, revision + 1, key, digest, response)
    if (saved.changes !== 1) throw new Error('Could not save the API response.')
    // Retain small key receipts to prevent delayed retries from running twice.
    if (revision >= replayWindow)
      db.prepare(
        `UPDATE ${prefix}_calls SET result=NULL WHERE ${column}=? AND component=? AND api=? AND revision=?`,
      ).run(...scope, revision + 1 - replayWindow)
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
