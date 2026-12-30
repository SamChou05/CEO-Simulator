import { DatabaseSync } from 'node:sqlite'
import { createHmac, randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import { mkdirSync } from 'node:fs'

export const id = () => randomUUID()
export const makeProject = (name, cwd, branch) => ({
  id: id(),
  name,
  cwd,
  branch,
  workers: [],
  tasks: [],
  issues: [],
  messages: [],
  notes: [],
  events: [],
  calls: {},
  brief: { goals: '', constraints: '', conventions: '' },
})

// Only the project-local prefix length is encoded. Authenticate the project
// and its last row without disclosing global sequence numbers or event data.
function historyCursor(key, project, count, head) {
  const tag = createHmac('sha256', key)
    .update(JSON.stringify([project, count, head?.sequence, head?.event]))
    .digest('base64url')
  return Buffer.from(count + ':' + tag).toString('base64url')
}

export class Store {
  #historyKey = randomUUID()
  #resetKeys = new Map()

  constructor(path) {
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      // Locally own the dispatch queue for the life of this process. SQLite
      // releases the lock even if the process is killed during a turn.
      this.lock = new DatabaseSync(path + '.lock')
      try {
        this.lock.exec('BEGIN EXCLUSIVE')
      } catch {
        this.lock.close()
        throw new Error('Another Relay server already owns this workspace.')
      }
    }
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS component_api_data(
        project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        component TEXT NOT NULL, api TEXT NOT NULL, revision INTEGER NOT NULL,
        data TEXT NOT NULL, PRIMARY KEY(project,component,api)
      );
      CREATE TABLE IF NOT EXISTS component_api_calls(
        project TEXT NOT NULL, component TEXT NOT NULL, api TEXT NOT NULL,
        revision INTEGER NOT NULL, request TEXT NOT NULL, digest TEXT NOT NULL, result TEXT,
        PRIMARY KEY(project,request), UNIQUE(project,component,api,revision),
        FOREIGN KEY(project,component,api) REFERENCES component_api_data(project,component,api)
          ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS history(sequence INTEGER PRIMARY KEY, project TEXT, event TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS history_by_project ON history(project,sequence);
      CREATE TABLE IF NOT EXISTS codex_login_holds(account TEXT PRIMARY KEY NOT NULL);
      CREATE TABLE IF NOT EXISTS codex_default_home(
        slot INTEGER PRIMARY KEY CHECK(slot = 1), profile TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workspace_capacity(
        revision INTEGER PRIMARY KEY, request TEXT UNIQUE NOT NULL,
        slots INTEGER NOT NULL CHECK(slots BETWEEN 0 AND 50), updated INTEGER NOT NULL
      );
    `)
  }
  hasLoginHold(account) {
    return !!this.db.prepare('SELECT 1 FROM codex_login_holds WHERE account=?').get(account)
  }
  defaultHome() {
    return this.db.prepare('SELECT profile FROM codex_default_home WHERE slot=1').get()?.profile
  }
  bindDefaultHome(profile, previous) {
    this.db.exec('SAVEPOINT default_home')
    try {
      if (!profile || this.defaultHome() !== previous) throw new Error('Check the Default Codex home.')
      this.db.prepare('INSERT OR REPLACE INTO codex_default_home VALUES(1, ?)').run(profile)
      if (this.defaultHome() !== profile) throw new Error('Default home did not persist')
      if (previous !== undefined) this.setLoginHold('default', false)
      this.db.exec('RELEASE default_home')
    } catch (error) {
      this.db.exec('ROLLBACK TO default_home; RELEASE default_home')
      throw error
    }
  }
  setLoginHold(account, held) {
    this.db
      .prepare(
        held
          ? 'INSERT OR IGNORE INTO codex_login_holds(account) VALUES(?)'
          : 'DELETE FROM codex_login_holds WHERE account=?',
      )
      .run(account)
    if (this.hasLoginHold(account) !== held) throw new Error('Login hold did not persist')
  }
  close() {
    this.db.close()
    this.lock?.close()
  }
  load() {
    return this.db
      .prepare('SELECT data FROM projects')
      .all()
      .map(({ data }) => JSON.parse(data))
  }
  // A response can be lost while an in-memory change is still waiting for
  // disk. Only the committed project can confirm that the action was saved.
  savedAction(project, key) {
    if (typeof key !== 'string' || !/^[0-9a-f-]{36}$/.test(key)) return
    const row = this.db
      .prepare('SELECT json_extract(data, ?) AS receipt FROM projects WHERE id=?')
      .get('$.calls."action:' + key + '"', project)
    if (row?.receipt) return JSON.parse(row.receipt)
  }
  history(p) {
    return this.db
      .prepare('SELECT event FROM history WHERE project = ? ORDER BY sequence DESC')
      .all(p.id)
      .map((row) => JSON.parse(row.event))
  }
  historyIncrement(p, after) {
    const key = this.#resetKeys.get(p.id) ?? this.#historyKey
    // The offset is only a hint. Verify the exact cursor against the current
    // prefix before selecting any delta. Event IDs and timestamps can repeat.
    const count =
      typeof after === 'string' && after.length <= 256
        ? Number.parseInt(Buffer.from(after, 'base64url').toString('ascii'), 10)
        : NaN
    const knownSize = Number.isSafeInteger(count) && count >= 0
    const head =
      knownSize && count > 0
        ? this.db
            .prepare('SELECT sequence, event FROM history WHERE project=? ORDER BY sequence LIMIT 1 OFFSET ?')
            .get(p.id, count - 1)
        : undefined
    const valid = knownSize && (count === 0 || head) && historyCursor(key, p.id, count, head) === after
    // A first visit uses the existing full read. The newest row and all
    // older rows are read synchronously under Relay's single-writer lock.
    if (!valid) {
      const events = this.history(p)
      const newest = this.db
        .prepare('SELECT sequence, event FROM history WHERE project=? ORDER BY sequence DESC LIMIT 1')
        .get(p.id)
      return { events, cursor: historyCursor(key, p.id, events.length, newest) }
    }
    const rows = this.db
      .prepare('SELECT sequence, event FROM history WHERE project=? AND sequence>? ORDER BY sequence DESC')
      .all(p.id, head?.sequence ?? 0)
    return {
      events: rows.map((row) => JSON.parse(row.event)),
      base: after,
      cursor: rows.length ? historyCursor(key, p.id, count + rows.length, rows[0]) : after,
    }
  }
  // Group the entire exact scope before paging. A replay older than the
  // cursor must still disqualify its newer twin. Only the page's event
  // bodies cross into JS, without reading the project's general history.
  commandReceipts(project, { task, attempt, worker, turn }, before, limit) {
    return this.db
      .prepare(
        `
        WITH page AS (
          SELECT max(sequence) AS seq FROM history
          WHERE project = ? AND json_valid(event)
            AND json_extract(event, '$.kind') = 'command'
            AND json_extract(event, '$.worker') = ?
            AND json_extract(event, '$.commandReceipt.task') = ?
            AND json_extract(event, '$.commandReceipt.attempt') = ?
            AND json_extract(event, '$.commandReceipt.turn') = ?
            AND json_type(event, '$.ref') = 'text'
          GROUP BY json_extract(event, '$.ref')
          HAVING count(*) = 1 AND max(sequence) < ?
          ORDER BY seq DESC LIMIT ?
        )
        SELECT sequence, event FROM page JOIN history ON sequence = seq
        ORDER BY sequence DESC
      `,
      )
      .all(project, worker, task, attempt, turn, before, limit)
  }
  // One SQLite statement commits the limit, history and retry receipt together.
  capacity(key) {
    const sql = 'SELECT revision, slots AS "limit" FROM workspace_capacity'
    if (key !== undefined) return this.db.prepare(sql + ' WHERE request = ?').get(key)
    return this.db.prepare(sql + ' ORDER BY revision DESC LIMIT 1').get()
  }
  saveCapacity(key, revision, limit) {
    this.db
      .prepare('INSERT INTO workspace_capacity(revision,request,slots,updated) VALUES(?,?,?,?)')
      .run(revision, key, limit, Date.now())
  }
  save(p, events = [], reset = false) {
    const nextKey = reset && randomUUID()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (reset) {
        this.db.prepare('DELETE FROM history WHERE project=?').run(p.id)
        this.db.prepare('DELETE FROM component_api_data WHERE project=?').run(p.id)
      }
      // REPLACE would delete the parent row, cascading into component data.
      this.db
        .prepare('INSERT INTO projects(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
        .run(p.id, JSON.stringify(p))
      const insert = this.db.prepare('INSERT INTO history(project,event) VALUES(?,?)')
      for (const e of events) insert.run(p.id, JSON.stringify(e))
      this.db.exec('COMMIT')
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
    // A committed reset can recycle even an identical sequence and event.
    if (reset) this.#resetKeys.set(p.id, nextKey)
  }
}
