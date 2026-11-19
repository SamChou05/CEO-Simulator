// Only the host opens SQLite. All scopes, request keys and digests come from
// the host alongside a plain JSON value returned by the isolated handler.
import { privateText } from './files/private.mjs'

const maxStores = 64
const replayWindow = 64
const identifier = (s) => typeof s === 'string' && /^[\w-]{1,128}$/.test(s)

function validateScope(db, project, component, api) {
  if (
    ![project, component, api].every(identifier) ||
    !db.prepare('SELECT 1 FROM projects WHERE id=?').get(project)
  )
    throw new Error('This project or API is unavailable.')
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

export function readApiStore({ db }, project, component, api) {
  validateScope(db, project, component, api)
  const row = db
    .prepare('SELECT revision,data FROM component_api_data WHERE project=? AND component=? AND api=?')
    .get(project, component, api)
  return row ? { store: JSON.parse(row.data), revision: row.revision } : { store: {}, revision: 0 }
}

export function lookupApiCall({ db }, project, component, api, { key, digest }) {
  validateScope(db, project, component, api)
  if (!identifier(key) || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest))
    throw new Error('Invalid API request identity.')
  const receipt = db
    .prepare('SELECT component,api,digest,result FROM component_api_calls WHERE project=? AND request=?')
    .get(project, key)
  if (!receipt) return
  if (receipt.component !== component || receipt.api !== api || receipt.digest !== digest)
    throw new Error('This request key belongs to a different API call.')
  if (receipt.result === null) throw new Error('This API call already completed. Its saved response expired.')
  return JSON.parse(receipt.result)
}

export function commitApiStore(workspace, project, component, api, call) {
  const { db } = workspace
  const { revision, store, key, digest, result } = call
  const scope = [project, component, api]
  // No asynchronous work inside the transaction. Two workers may have run
  // concurrently against the same prior revision, even for the same key.
  db.exec('BEGIN IMMEDIATE')
  try {
    const prior = lookupApiCall(workspace, project, component, api, call)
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
      const { count } = db
        .prepare('SELECT count(*) AS count FROM component_api_data WHERE project=?')
        .get(project)
      if (count >= maxStores) throw new Error('This project reached its API storage limit.')
      const inserted = db
        .prepare(
          'INSERT INTO component_api_data(project,component,api,revision,data) VALUES(?,?,?,1,?) ON CONFLICT DO NOTHING',
        )
        .run(...scope, data)
      if (inserted.changes !== 1) throw new Error(stale)
    } else {
      const updated = db
        .prepare(
          'UPDATE component_api_data SET revision=revision+1,data=? WHERE project=? AND component=? AND api=? AND revision=?',
        )
        .run(data, ...scope, revision)
      if (updated.changes !== 1) throw new Error(stale)
    }
    const saved = db
      .prepare(
        'INSERT INTO component_api_calls(project,component,api,revision,request,digest,result) VALUES(?,?,?,?,?,?,?)',
      )
      .run(...scope, revision + 1, key, digest, response)
    if (saved.changes !== 1) throw new Error('Could not save the API response.')
    // Retain small key receipts to prevent delayed retries from running twice.
    if (revision >= replayWindow)
      db.prepare(
        'UPDATE component_api_calls SET result=NULL WHERE project=? AND component=? AND api=? AND revision=?',
      ).run(...scope, revision + 1 - replayWindow)
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
