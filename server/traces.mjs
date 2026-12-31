import { createHmac, randomUUID } from 'node:crypto'
import { hasSpace } from './desk-spaces.mjs'

// The trace tables only accept typed metadata. The separate learning observer
// requires explicit consent at dispatch and again when a result is available.
const providers = new Set([
  'codex',
  'claude',
  'gemini',
  'antigravity',
  'acp',
  'copilot',
  'grok',
  'mcp',
  'relay',
])
const operations = new Set([
  'chat',
  'review',
  'subagent',
  'coding',
  'team',
  'panes',
  'linked',
  'desk',
  'routine',
  'design',
  'read',
  'correction',
  'rewrite',
  'automation',
  'workflow',
])
const terminal = new Set(['succeeded', 'failed', 'cancelled', 'interrupted', 'rejected'])
const kinds = new Set([
  'tool.started',
  'tool.succeeded',
  'tool.failed',
  'tool.completed',
  'approval.requested',
  'approval.accepted',
  'approval.rejected',
  'approval.resolved',
  'change.applied',
  'change.proposed',
  'change.undone',
  'change.partiallyUndone',
  'steer.accepted',
  'steer.rejected',
  'peer.received',
  'change.corrected',
  'source.selected',
  'request.sent',
  'result.received',
  'change.dismissed',
])
const tools = new Set(['command', 'file', 'mcp', 'search', 'other'])
const day = 86400000
const services = new WeakMap()
const disabled = Object.freeze({ id: undefined, event() {}, end() {} })
function invalid(status = 400) {
  throw Object.assign(
    new Error(status === 409 ? 'Trace settings changed. Refresh and try again.' : 'Check the trace request.'),
    { status },
  )
}
function number(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined
}
function reference(salt, key, value) {
  if (typeof value !== 'string' || !value || value.length > 1024) return
  return createHmac('sha256', salt)
    .update(JSON.stringify([key, value]))
    .digest('hex')
    .slice(0, 24)
}
// Only report recognized public model families/versions. Custom deployment
// names and provider-controlled labels can contain client or account data.
function modelName(model) {
  return typeof model === 'string' &&
    /^(?:gpt-\d+(?:\.\d+)?(?:-(?:codex|mini|nano|astra|sol|luna|pro|max))*|o[134](?:-mini)?|claude-(?:sonnet|haiku|opus)(?:-\d{1,2}){1,2}|gemini-helium|gemini-4-hydrogen|gemini-\d+(?:\.\d+)?-(?:flash|pro)(?:-preview)?|grok-\d+(?:\.\d+)?(?:-fast)?)$/.test(
      model,
    )
    ? model
    : undefined
}
function track(fn) {
  try {
    return fn()
  } catch {
    // A trace is secondary evidence. Never retry or fail the original action.
    return undefined
  }
}
export function startTrace(db, space, details) {
  return track(() => services.get(db)?.start(space, details)) ?? disabled
}

export function traceService(db, { clock = Date.now } = {}) {
  if (services.has(db)) return services.get(db)
  db.exec(`
    CREATE TABLE IF NOT EXISTS trace_settings(
      space TEXT PRIMARY KEY, enabled INTEGER NOT NULL, days INTEGER NOT NULL,
      revision INTEGER NOT NULL, generation INTEGER NOT NULL, salt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS trace_runs(
      id TEXT PRIMARY KEY, space TEXT NOT NULL REFERENCES trace_settings(space),
      startedAt INTEGER NOT NULL, endedAt INTEGER, status TEXT NOT NULL,
      details TEXT NOT NULL, generation INTEGER NOT NULL, tokens INTEGER, truncated INTEGER NOT NULL DEFAULT 0
    );
    CREATE TRIGGER IF NOT EXISTS trace_new_run AFTER INSERT ON trace_runs BEGIN
      UPDATE trace_settings SET revision=revision+1 WHERE space=NEW.space;
    END;
    CREATE INDEX IF NOT EXISTS trace_workspace ON trace_runs(space,startedAt);
    CREATE TABLE IF NOT EXISTS trace_events(
      run TEXT NOT NULL REFERENCES trace_runs(id) ON DELETE CASCADE,
      at INTEGER NOT NULL, kind TEXT NOT NULL, fields TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS trace_by_run ON trace_events(run);
  `)
  // The desktop store has a single dispatch owner. Never replay a prior
  // provider request when that owner is restarted.
  db.prepare("UPDATE trace_runs SET status='interrupted',endedAt=? WHERE status='running'").run(clock())
  const settings = db.prepare('SELECT * FROM trace_settings WHERE space=?')
  const get = db.prepare('SELECT * FROM trace_runs WHERE space=? AND id=?')
  const prune = db.prepare(`DELETE FROM trace_runs WHERE space=? AND
      (startedAt < ? OR id IN (SELECT id FROM trace_runs WHERE space=? ORDER BY startedAt DESC,rowid DESC LIMIT -1 OFFSET 100))`)
  function trim({ space, days }) {
    prune.run(space, clock() - days * day, space)
  }
  let learning
  function sweep() {
    for (const row of db.prepare('SELECT * FROM trace_settings').all()) trim(row)
    learning?.prune()
  }
  sweep()
  const add = db.prepare(
    "INSERT INTO trace_runs(id,space,startedAt,status,generation,details) VALUES(?,?,?,'running',?,?)",
  )
  const insert = db.prepare('INSERT INTO trace_events(run,at,kind,fields) VALUES(?,?,?,?)')
  const finish = db.prepare(
    "UPDATE trace_runs SET endedAt=?,status=?,tokens=? WHERE id=? AND status='running'",
  )
  const count = db.prepare('SELECT count(*) AS n FROM trace_events WHERE run=?')
  function append(id, kind, fields, salt) {
    if (!kinds.has(kind)) return
    if (count.get(id).n >= 128) {
      db.prepare('UPDATE trace_runs SET truncated=1 WHERE id=?').run(id)
      return
    }
    const { tool, item } = fields
    insert.run(
      id,
      clock(),
      kind,
      JSON.stringify({
        tool: tools.has(tool) ? tool : undefined,
        item: reference(salt, fields.native ? 'native:' + id : 'item', item),
        count: number(fields.count),
        revision: number(fields.revision),
      }),
    )
  }
  function start(space, { provider, operation, coverage, project, task, worker, model, parent }) {
    if (
      typeof space !== 'string' ||
      !providers.has(provider) ||
      !operations.has(operation) ||
      !['events', 'summary'].includes(coverage)
    )
      return
    const config = settings.get(space)
    if (!config?.enabled) return
    const { salt } = config
    const id = randomUUID()
    add.run(
      id,
      space,
      clock(),
      config.generation,
      JSON.stringify({
        provider,
        operation,
        coverage,
        model: modelName(model),
        project: reference(salt, 'project', project),
        task: reference(salt, 'task', task),
        worker: reference(salt, 'worker', worker),
        parent: typeof parent === 'string' ? get.get(space, parent)?.id : undefined,
      }),
    )
    trim(config)
    const collect = track(() => learning?.begin(space, operation))
    return {
      id,
      event(kind, fields = {}) {
        track(() => {
          if (get.get(space, id)?.status === 'running' && settings.get(space)?.enabled)
            append(id, kind, fields, salt)
        })
      },
      example(data) {
        if (collect) track(() => collect(id, data))
      },
      end(status, fields = {}) {
        track(() => {
          if (!terminal.has(status)) return
          const ended = finish.run(clock(), status, number(fields.tokens) ?? null, id)
          if (ended.changes === 1 && status === 'succeeded' && collect) collect(id, fields.example)
        })
      },
    }
  }

  function inspect(space) {
    const config = settings.get(space)
    if (config) trim(config)
    const rows = db
      .prepare('SELECT * FROM trace_runs WHERE space=? ORDER BY startedAt DESC,rowid DESC')
      .all(space)
    const events = db.prepare('SELECT * FROM trace_events WHERE run=? ORDER BY rowid')
    return {
      space,
      enabled: !!config?.enabled,
      days: config?.days ?? 30,
      revision: config?.revision ?? 0,
      runs: rows.map(({ id, status, startedAt, endedAt, details, tokens, truncated }) => ({
        id,
        status,
        startedAt,
        endedAt,
        ...JSON.parse(details),
        ...(tokens !== null && { tokens }),
        ...(truncated && { truncated: true }),
        events: events.all(id).map(({ kind, at, fields }) => ({ kind, at, ...JSON.parse(fields) })),
      })),
    }
  }
  // Browser-owned edits commit in IndexedDB. A review can only annotate
  // its own validated proposal once. It cannot grant access or create a run.
  function review(space, id, config, { outcome, revision, count: accepted, project }) {
    if (
      typeof id !== 'string' ||
      !['applied', 'undone', 'partiallyUndone', 'dismissed'].includes(outcome) ||
      number(accepted) === undefined ||
      number(revision) === undefined
    )
      invalid()
    if (!config?.enabled) return { recorded: false }
    trim(config)
    const row = get.get(space, id)
    if (!row || row.status !== 'succeeded' || row.generation !== config.generation) return { recorded: false }
    const events = db
      .prepare("SELECT kind,fields FROM trace_events WHERE run=? AND kind LIKE 'change.%' ORDER BY rowid")
      .all(id)
    const last = events.at(-1)
    if (!last) return { recorded: false }
    const previous = JSON.parse(last.fields)
    if (outcome === 'undone' || outcome === 'partiallyUndone') {
      if (last.kind !== 'change.applied' || previous.revision !== revision || accepted !== 0)
        return { recorded: false }
    } else if (
      last.kind !== 'change.proposed' ||
      accepted > previous.count ||
      (outcome === 'applied') !== Boolean(accepted)
    )
      return { recorded: false }
    append(id, 'change.' + outcome, { count: accepted || undefined, revision, item: project }, config.salt)
    track(() => learning?.reviewed(id, outcome))
    return { recorded: true }
  }
  function request(body) {
    const { space, action, enabled, days, expected, id } = body ?? {}
    if (typeof space !== 'string' || (space !== 'coding' && !hasSpace(db, space))) invalid()
    const keys = Object.keys(body).sort().join(',')
    if (action === 'inspect' && keys === 'action,space') return inspect(space)
    const config = settings.get(space)
    // Increasing the retention window must not revive expired evidence.
    if (config && action === 'settings') trim(config)
    // The original batch's revision survives focus changes and reloads.
    // Match it with the same project in this workspace only, never by time.
    if (action === 'undoPane' && keys === 'action,partial,project,revision,space') {
      const { revision, project, partial } = body
      if (
        !Number.isSafeInteger(revision) ||
        revision < 1 ||
        typeof partial !== 'boolean' ||
        typeof project !== 'string'
      )
        invalid()
      if (!config?.enabled) return { recorded: false }
      const item = reference(config.salt, 'item', project)
      if (!item) invalid()
      const rows = db
        .prepare(
          `SELECT run FROM trace_events JOIN trace_runs ON id=run
        WHERE space=? AND generation=? AND json_extract(details,'$.operation')='panes'
        AND kind='change.applied' AND json_extract(fields,'$.item')=? AND json_extract(fields,'$.revision')=?`,
        )
        .all(space, config.generation, item, revision)
      if (rows.length !== 1) return { recorded: false }
      return review(space, rows[0].run, config, {
        outcome: partial ? 'partiallyUndone' : 'undone',
        revision,
        count: 0,
        project,
      })
    }
    if (
      action === 'review' &&
      keys === 'action,count,id,outcome,project,revision,space' &&
      typeof body.project === 'string' &&
      body.outcome === 'applied'
    )
      return review(space, id, config, body)
    if (action === 'review' && keys === 'action,count,id,outcome,revision,space')
      return review(space, id, config, body)
    if (
      action === 'settings' &&
      keys === 'action,days,enabled,expected,space' &&
      typeof enabled === 'boolean' &&
      [7, 30, 90].includes(days)
    ) {
      if (expected !== (config?.revision ?? 0)) invalid(409)
    } else if (
      action === 'forget' &&
      keys === 'action,expected,id,space' &&
      typeof id === 'string' &&
      config
    ) {
      if (expected !== config.revision) invalid(409)
      if (id !== '*' && !get.get(space, id)) invalid()
    } else invalid()
    db.exec('BEGIN IMMEDIATE')
    try {
      if (action === 'settings') {
        db.prepare(
          `INSERT INTO trace_settings VALUES(?,?,?,1,1,?)
          ON CONFLICT(space) DO UPDATE SET enabled=excluded.enabled,days=excluded.days,revision=revision+1,generation=generation+(excluded.enabled=0)`,
        ).run(space, Number(enabled), days, randomUUID())
        if (!enabled)
          db.prepare(
            "UPDATE trace_runs SET status='interrupted',endedAt=? WHERE space=? AND status='running'",
          ).run(clock(), space)
      } else {
        db.prepare("DELETE FROM trace_runs WHERE space=? AND (id=? OR ?='*')").run(space, id, id)
        db.prepare('UPDATE trace_settings SET revision=revision+1,salt=? WHERE space=?').run(
          id === '*' ? randomUUID() : config.salt,
          space,
        )
      }
      const snapshot = inspect(space)
      db.exec('COMMIT')
      track(() => learning?.prune())
      return snapshot
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  const api = {
    request,
    start,
    sweep,
    attachLearning(observer) {
      learning = observer
    },
    trimSpace(space) {
      const row = settings.get(space)
      if (row) trim(row)
      return !!row?.enabled
    },
  }
  services.set(db, api)
  return api
}
