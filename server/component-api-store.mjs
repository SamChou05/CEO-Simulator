// Only the host opens SQLite. All scopes, request keys and digests come from
// the host alongside a plain JSON value returned by the isolated handler.
import { isDeepStrictEqual } from 'node:util'
import { privateText } from './files/private.mjs'
import { hasSpace } from './desk-spaces.mjs'

const maxStores = 64
const replayWindow = 64
const backupLimit = 10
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
    CREATE TABLE IF NOT EXISTS desk_api_backups(
      space TEXT NOT NULL, component TEXT NOT NULL, api TEXT NOT NULL,
      revision INTEGER NOT NULL, saved_at INTEGER NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(space,component,api,revision),
      FOREIGN KEY(space,component,api) REFERENCES desk_api_data(space,component,api) ON DELETE CASCADE
    ) WITHOUT ROWID;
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

function saveDeskBackup(db, scope, revision, data) {
  const saved = db
    .prepare('INSERT INTO desk_api_backups(space,component,api,revision,saved_at,data) VALUES(?,?,?,?,?,?)')
    .run(...scope, revision, Date.now(), data)
  if (saved.changes !== 1) throw new Error('Could not save the workspace backup.')
  db.prepare(
    `DELETE FROM desk_api_backups WHERE space=? AND component=? AND api=? AND revision <= (
       SELECT revision FROM desk_api_backups WHERE space=? AND component=? AND api=?
       ORDER BY revision DESC LIMIT 1 OFFSET ?
     )`,
  ).run(...scope, ...scope, backupLimit)
}

export function commitApiStore({ db }, owner, component, api, call) {
  const { revision, store, key, digest, result } = call
  // Ensure the workspace tables exist outside the transaction so that a
  // failed first write cannot roll back their creation.
  if (owner?.space) ensureDeskStorage(db)
  // Two workers may have run against the same prior revision or request key.
  return transaction(db, () => {
    const target = storage(db, owner, component, api)
    const { prefix, column, id } = target
    const scope = [id, component, api]
    const prior = lookup(db, target, component, api, call)
    if (prior !== undefined) return prior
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
      if (prefix === 'desk_api') {
        const previous = db
          .prepare('SELECT data FROM desk_api_data WHERE space=? AND component=? AND api=? AND revision=?')
          .get(...scope, revision)
        if (
          previous &&
          previous.data !== data &&
          !isDeepStrictEqual(JSON.parse(previous.data), JSON.parse(data))
        )
          saveDeskBackup(db, scope, revision, previous.data)
      }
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
    // A restore advances the store revision without producing an API receipt.
    // Count the receipts themselves to keep the replay window over API calls.
    if (revision >= replayWindow)
      db.prepare(
        `UPDATE ${prefix}_calls SET result=NULL WHERE ${column}=? AND component=? AND api=? AND revision=(
           SELECT revision FROM ${prefix}_calls WHERE ${column}=? AND component=? AND api=?
           ORDER BY revision DESC LIMIT 1 OFFSET ?
         )`,
      ).run(...scope, ...scope, replayWindow)
    return result
  })
}

const recoveryFields = {
  list: ['space', 'action'],
  inspect: ['space', 'action', 'component', 'api', 'target'],
  restore: ['space', 'action', 'component', 'api', 'target', 'revision'],
}

function failRecovery(message, status = 400) {
  throw Object.assign(new Error(message), { status })
}

function listDeskBackups(db, space) {
  const rows = db
    .prepare(
      `SELECT d.component,d.api,d.revision,b.revision AS backupRevision,b.saved_at AS savedAt
       FROM desk_api_data d LEFT JOIN desk_api_backups b USING(space,component,api)
       WHERE d.space=? ORDER BY d.component,d.api,b.revision DESC`,
    )
    .all(space)
  const stores = []
  for (const { component, api, revision, backupRevision, savedAt } of rows) {
    let store = stores.at(-1)
    if (!store || store.component !== component || store.api !== api) {
      store = { component, api, revision, backups: [] }
      stores.push(store)
    }
    if (backupRevision !== null) store.backups.push({ revision: backupRevision, savedAt })
  }
  return stores
}

function deskBackup(db, scope, target) {
  const row = db
    .prepare(
      `SELECT d.revision,d.data AS current,b.data AS previous
       FROM desk_api_data d JOIN desk_api_backups b USING(space,component,api)
       WHERE d.space=? AND d.component=? AND d.api=? AND b.revision=?`,
    )
    .get(...scope, target)
  if (!row) failRecovery('This backup is unavailable. Refresh to see the available versions.', 409)
  return row
}

// Trusted host only. Generated handlers receive the current store by value.
export function deskRecovery(db, body) {
  const action = body?.action
  if (typeof action !== 'string' || !Object.hasOwn(recoveryFields, action))
    failRecovery('Unknown workspace recovery action.')
  const fields = recoveryFields[action]
  if (
    Object.getPrototypeOf(body) !== Object.prototype ||
    Object.keys(body).length !== fields.length ||
    !fields.every((field) => Object.hasOwn(body, field))
  )
    failRecovery('Unexpected or missing workspace recovery fields.')
  const { space, component, api, target, revision } = body
  if (!identifier(space) || !hasSpace(db, space)) failRecovery('This workspace is unavailable.')
  ensureDeskStorage(db)
  if (action === 'list') return listDeskBackups(db, space)
  if (!identifier(component) || !identifier(api)) failRecovery('Invalid component or API ID.')
  if (!Number.isSafeInteger(target) || target < 1) failRecovery('Invalid backup revision.')
  const scope = [space, component, api]
  if (action === 'inspect') {
    const row = deskBackup(db, scope, target)
    return { revision: row.revision, current: JSON.parse(row.current), previous: JSON.parse(row.previous) }
  }
  if (!Number.isSafeInteger(revision) || revision < 1 || !Number.isSafeInteger(revision + 1))
    failRecovery('Invalid current revision.')
  return transaction(db, () => {
    const row = deskBackup(db, scope, target)
    const stale = 'API data changed. Refresh to review the latest version.'
    if (row.revision !== revision) failRecovery(stale, 409)
    saveDeskBackup(db, scope, revision, row.current)
    const updated = db
      .prepare(
        'UPDATE desk_api_data SET revision=revision+1,data=? WHERE space=? AND component=? AND api=? AND revision=?',
      )
      .run(row.previous, ...scope, revision)
    if (updated.changes !== 1) failRecovery(stale, 409)
    return { revision: revision + 1 }
  })
}
