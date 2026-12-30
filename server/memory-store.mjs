import { sharingIssue } from './memory-sharing.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { hasSpace } from './desk-spaces.mjs'
import { privateText } from './files/private.mjs'
import { rankMemory } from './memory-rank.mjs'

const kinds = ['fact', 'event', 'preference', 'procedure']
const fields = {
  settings: ['expected', 'contribute', 'read'],
  clear: ['expected'],
  forget: ['expected', 'id'],
  revoke: ['expected', 'id'],
  share: ['expected', 'id', 'text'],
  edit: ['expected', 'id', 'text'],
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const retention = 100

function fail(message = 'Check the memory request.', status = 400) {
  throw Object.assign(new Error(message), { status })
}

function conflict() {
  fail('Memory changed. Refresh and review the current version.', 409)
}

function exact(value, keys) {
  if (
    !value ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Reflect.ownKeys(value).length !== keys.length ||
    !keys.every((key) => {
      const prop = Object.getOwnPropertyDescriptor(value, key)
      return prop?.enumerable && Object.hasOwn(prop, 'value')
    })
  )
    fail()
}

function safe(value, size) {
  if (
    typeof value !== 'string' ||
    value.length > size ||
    !value.isWellFormed() ||
    !value.trim() ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Bidi_Control}]/u.test(value)
  )
    return false
  const normalized = value.normalize('NFKC').replace(/\p{Cf}/gu, '')
  return (
    !privateText(normalized) &&
    !/\b(?:bearer\s+\S+|(?:password|passphrase|secret|token|api[ _-]?key|authorization|cookie)\s*(?:[:=]|is\b)|(?:sk-|ghp_|github_pat_|xox[baprs]-)[\w-]{6,})/iu.test(
      normalized,
    )
  )
}

function validateAction(change) {
  const name = change && Object.getOwnPropertyDescriptor(change, 'action')?.value
  if (typeof name !== 'string' || !Object.hasOwn(fields, name)) fail()
  exact(change, ['action', ...fields[name]])
  if (!Number.isSafeInteger(change.expected) || change.expected < 0) fail()
  if (name === 'settings' && (typeof change.read !== 'boolean' || typeof change.contribute !== 'boolean'))
    fail()
  if (fields[name].includes('id') && (typeof change.id !== 'string' || !uuid.test(change.id))) fail()
  if (fields[name].includes('text') && !safe(change.text, 1000))
    fail('Enter up to 1,000 characters without credentials or hidden controls.')
}

function validateEvent(space, event) {
  exact(event, ['kind', 'text', 'sources'])
  const { kind, sources } = event
  if (!kinds.includes(kind) || !Array.isArray(sources) || !sources.length || sources.length > 8) fail()
  const keys = new Map()
  for (let index = 0; index < sources.length; index++) {
    const source = Object.getOwnPropertyDescriptor(sources, index)?.value
    exact(source, ['space', 'kind', 'id', 'revision'])
    if (
      source.space !== space ||
      !safe(source.kind, 48) ||
      !safe(source.id, 128) ||
      !/^[a-zA-Z][\w-]*$/u.test(source.kind) ||
      !/^[a-zA-Z0-9][\w.:-]*$/u.test(source.id) ||
      !Number.isSafeInteger(source.revision) ||
      source.revision < 1
    )
      fail()
    // Receipts survive deletion, but have neither text nor reversible source identifiers.
    const key = createHash('sha256')
      .update(JSON.stringify([space, source.kind, source.id]))
      .digest('hex')
    if (keys.has(key)) fail()
    keys.set(key, source)
  }
  return { keys: [...keys.keys()], sources: [...keys.values()] }
}

function personalText(value, row) {
  const text = value.trim()
  if (sharingIssue(text, row.text, JSON.parse(row.sources))) {
    fail(
      'Use fresh, general wording about formatting or work steps in simple English. Leave out names, numbers, links and source details.',
    )
  }
  return text
}

function item(row) {
  return { ...row, sources: JSON.parse(row.sources) }
}

export function memoryStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_settings (
      space TEXT PRIMARY KEY NOT NULL, contribute INTEGER NOT NULL DEFAULT 0,
      read INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS memory_items (
      id TEXT PRIMARY KEY NOT NULL, space TEXT NOT NULL REFERENCES memory_settings(space),
      kind TEXT NOT NULL, text TEXT NOT NULL, sources TEXT NOT NULL,
      revision INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
      parent TEXT UNIQUE REFERENCES memory_items(id) ON DELETE CASCADE,
      CHECK (parent IS NULL OR (kind IN ('preference','procedure') AND sources='[]'))
    );
    CREATE INDEX IF NOT EXISTS memory_workspace ON memory_items(space,updatedAt);
    CREATE TABLE IF NOT EXISTS memory_receipts (
      digest TEXT NOT NULL, kind TEXT NOT NULL, revision INTEGER NOT NULL,
      item TEXT REFERENCES memory_items(id) ON DELETE SET NULL,
      corrected INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(digest,kind)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS memory_evidence ON memory_receipts(item);
  `)

  const settings = db.prepare('SELECT contribute,read,revision FROM memory_settings WHERE space=?')
  const local = db.prepare(`
    SELECT id,space,kind,text,revision,sources,updatedAt,
      CASE WHEN parent IS NULL THEN 'workspace' ELSE 'personal' END AS scope
    FROM memory_items WHERE space=? ORDER BY updatedAt DESC,rowid DESC`)
  const current = db.prepare('SELECT * FROM memory_items WHERE space=? AND id=?')
  const remove = db.prepare('DELETE FROM memory_items WHERE space=? AND id=?')
  const unshare = db.prepare('DELETE FROM memory_items WHERE space=? AND parent=?')
  const touch = db.prepare('UPDATE memory_items SET revision=revision+1,updatedAt=? WHERE space=? AND id=?')
  const bump = db.prepare('UPDATE memory_settings SET revision=revision+1 WHERE space=?')
  const receipt = db.prepare('SELECT item,revision,corrected FROM memory_receipts WHERE digest=? AND kind=?')
  const remember = db.prepare(`
    INSERT INTO memory_receipts(digest,kind,revision,item) VALUES (?,?,?,?)
    ON CONFLICT(digest,kind) DO UPDATE SET revision=excluded.revision,item=excluded.item,corrected=0`)
  // A learned step cannot outlive a completion that supported it. The
  // personal copy cascades away too, even if its wording was different.
  const dropDerived = db.prepare(`
    DELETE FROM memory_items WHERE space=? AND id IN (
      SELECT d.item FROM memory_receipts d JOIN memory_receipts e USING(digest)
      WHERE e.kind='event' AND e.item=? AND d.kind IN ('preference','procedure')
    )`)

  function allowed(space) {
    return space === 'coding' || hasSpace(db, space)
  }

  function checkSpace(space) {
    if (!allowed(space)) fail('Choose an existing workspace.')
  }

  // Hooks may run inside the transaction saving the original work.
  function write(fn) {
    db.exec('SAVEPOINT memory_write')
    try {
      const result = fn()
      db.exec('RELEASE memory_write')
      return result
    } catch (error) {
      db.exec('ROLLBACK TO memory_write; RELEASE memory_write')
      throw error
    }
  }

  function status(space) {
    checkSpace(space)
    const config = settings.get(space)
    return {
      contribute: config?.contribute === 1,
      read: config?.read === 1,
      revision: config?.revision ?? 0,
    }
  }

  function inspect(space) {
    return {
      ...status(space),
      items: local.all(space).map(item),
    }
  }

  function act(space, change) {
    checkSpace(space)
    validateAction(change)
    return write(() => {
      const config = settings.get(space)
      const { action, id, expected } = change
      if (action === 'settings' || action === 'clear') {
        if (expected !== (config?.revision ?? 0)) conflict()
        db.prepare('INSERT OR IGNORE INTO memory_settings(space) VALUES (?)').run(space)
        if (action === 'settings')
          db.prepare('UPDATE memory_settings SET contribute=?,read=? WHERE space=?').run(
            Number(change.contribute),
            Number(change.read),
            space,
          )
        else db.prepare('DELETE FROM memory_items WHERE space=?').run(space)
      } else {
        const row = current.get(space, id)
        if (!row || row.revision !== expected) conflict()
        const now = Date.now()
        if (action === 'forget' || action === 'revoke') {
          if (action === 'revoke' && !row.parent) fail('Select the personal copy to stop sharing.')
          dropDerived.run(space, id)
          remove.run(space, id)
          if (row.parent) touch.run(now, space, row.parent)
        } else if (action === 'edit') {
          if (row.parent) fail('Share a new version from the workspace memory.')
          dropDerived.run(space, id)
          db.prepare('UPDATE memory_receipts SET corrected=1 WHERE item=?').run(id)
          unshare.run(space, id)
          db.prepare('UPDATE memory_items SET text=? WHERE space=? AND id=?').run(
            change.text.trim(),
            space,
            id,
          )
          touch.run(now, space, id)
        } else {
          if (!config.contribute || row.parent || !['preference', 'procedure'].includes(row.kind))
            fail('Share only a workspace preference or procedure while contributing.')
          const text = personalText(change.text, row)
          db.prepare(
            `
            INSERT INTO memory_items(id,space,kind,text,sources,revision,updatedAt,parent)
            VALUES (?,?,?,?,'[]',1,?,?)
            ON CONFLICT(parent) DO UPDATE SET text=excluded.text,revision=revision+1,updatedAt=excluded.updatedAt`,
          ).run(randomUUID(), space, row.kind, text, now, id)
          touch.run(now, space, id)
        }
      }
      bump.run(space)
      return inspect(space)
    })
  }

  function record(space, event) {
    checkSpace(space)
    if (settings.get(space)?.contribute !== 1) return
    const { keys, sources } = validateEvent(space, event)
    if (!safe(event.text, 1000)) return
    return write(() => {
      const { kind } = event
      const prior = keys.map((key) => receipt.get(key, kind))
      if (kind === 'procedure' || kind === 'preference') {
        for (const [i, key] of keys.entries()) {
          const evidence = receipt.get(key, 'event')
          if (evidence && (!evidence.item || evidence.corrected || evidence.revision !== sources[i].revision))
            return
        }
      }
      // A forgotten, corrected or superseded example must not come back via
      // retries, reordered sources or a batch containing another example.
      if (
        prior.some(
          (seen, i) =>
            seen &&
            (seen.revision > sources[i].revision || (!seen.item && seen.revision === sources[i].revision)),
        )
      )
        return
      const ids = new Set(prior.flatMap((seen) => (seen?.item ? [seen.item] : [])))
      if (ids.size > 1) return
      const [existing] = ids
      if (
        existing &&
        (!prior.every((seen) => seen?.item === existing) ||
          JSON.parse(current.get(space, existing).sources).length !== keys.length ||
          prior.every((seen, i) => seen.revision === sources[i].revision))
      )
        return

      const id = existing ?? randomUUID()
      if (existing) dropDerived.run(space, id)
      unshare.run(space, id)
      db.prepare(
        `
        INSERT INTO memory_items(id,space,kind,text,sources,revision,updatedAt)
        VALUES (?,?,?,?,?,1,?)
        ON CONFLICT(id) DO UPDATE SET text=excluded.text,sources=excluded.sources,
          revision=revision+1,updatedAt=excluded.updatedAt`,
      ).run(id, space, kind, event.text.trim(), JSON.stringify(sources), Date.now())
      keys.forEach((key, i) => remember.run(key, kind, sources[i].revision, id))
      const expired = db
        .prepare(
          `
        SELECT id FROM memory_items WHERE space=? AND parent IS NULL
        ORDER BY updatedAt DESC,rowid DESC LIMIT -1 OFFSET ?`,
        )
        .all(space, retention)
      for (const row of expired) {
        dropDerived.run(space, row.id)
        remove.run(space, row.id)
      }
      bump.run(space)
      const saved = current.get(space, id)
      if (saved) {
        const { parent, ...entry } = saved
        return item({ ...entry, scope: 'workspace' })
      }
    })
  }

  function retrieve(space, request) {
    checkSpace(space)
    exact(request, Object.hasOwn(request ?? {}, 'limit') ? ['query', 'limit'] : ['query'])
    const { query, limit = 5 } = request
    if (
      typeof query !== 'string' ||
      query.length > 4000 ||
      !query.isWellFormed() ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 10
    )
      fail()
    if (settings.get(space)?.read !== 1 || !query.trim()) return []
    const own = local
      .all(space)
      .filter((row) => row.scope === 'workspace')
      .map(item)
    // Foreign records are never loaded into the ranker's candidate set.
    // A share has an independent ID and timestamps. Project even its workspace
    // to the requesting space and leave its private parent behind in SQLite.
    const contributors = db
      .prepare('SELECT space FROM memory_settings WHERE contribute=1 AND space<>?')
      .all(space)
      .map((row) => row.space)
      .filter(allowed)
    const shared = db
      .prepare(
        `
      SELECT id,? AS space,kind,text,revision,updatedAt,'personal' AS scope,'[]' AS sources
      FROM memory_items
      WHERE parent IS NOT NULL AND space IN (SELECT value FROM json_each(?))
      ORDER BY updatedAt DESC,rowid DESC LIMIT ?`,
      )
      .all(space, JSON.stringify(contributors), retention)
      .map(item)
    return rankMemory([...own, ...shared], query, limit)
  }

  return { status, inspect, act, record, retrieve }
}
