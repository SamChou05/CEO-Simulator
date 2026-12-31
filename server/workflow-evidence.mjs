import { blockedPaneText } from './pane-sharing.mjs'

// Only receive the visible request and final response. Never derive a
// learning example from the provider payload, system prompt or tool stream.
const supported = new Set(['coding', 'team', 'chat', 'desk', 'panes', 'linked', 'rewrite', 'review'])
const day = 86400000
const privateDetails =
  /(?:\b(?:bearer|basic)\s+[\w.+=/-]{8,}|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|\b(?:\d[ -]?){13,19}\b|(?:^|\s)(?:\/Users\/|\/home\/|[a-z]:\\Users\\)|\bRELAY_[A-Z_]+|\b(?:credential|passcode|password|api[ _-]?key|secret|token)\s+\S{4,})/i
export function safeExcerpt(value, limit = 600) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 100000 ||
    blockedPaneText(value) ||
    privateDetails.test(value)
  )
    return
  const text = value.trim()
  if (text.length <= limit) return text
  return (
    text
      .slice(0, limit - 1)
      .replace(/[\ud800-\udbff]$/, '')
      .trimEnd() + '…'
  )
}

export function workflowEvidence(db, clock) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workflow_settings(
      space TEXT PRIMARY KEY REFERENCES trace_settings(space) ON DELETE CASCADE,
      enabled INTEGER NOT NULL, revision INTEGER NOT NULL, generation INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workflow_examples(
      run TEXT PRIMARY KEY REFERENCES trace_runs(id) ON DELETE CASCADE,
      space TEXT NOT NULL REFERENCES workflow_settings(space) ON DELETE CASCADE,
      request TEXT NOT NULL, result TEXT NOT NULL, correction TEXT, outcome TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS workflow_by_space ON workflow_examples(space);
    CREATE TABLE IF NOT EXISTS workflow_saved(
      id TEXT PRIMARY KEY, space TEXT NOT NULL REFERENCES workflow_settings(space) ON DELETE CASCADE,
      sources TEXT NOT NULL, workflow TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS saved_by_space ON workflow_saved(space);
    CREATE TRIGGER IF NOT EXISTS pause_workflow_capture AFTER UPDATE OF enabled ON trace_settings
    WHEN NEW.enabled=0 BEGIN
      UPDATE workflow_settings SET enabled=0,generation=generation+1,revision=revision+1 WHERE space=NEW.space;
    END;
    CREATE TRIGGER IF NOT EXISTS workflow_insert AFTER INSERT ON workflow_examples BEGIN
      UPDATE workflow_settings SET revision=revision+1 WHERE space=NEW.space;
    END;
    CREATE TRIGGER IF NOT EXISTS workflow_delete AFTER DELETE ON workflow_examples BEGIN
      DELETE FROM workflow_saved WHERE space=OLD.space AND EXISTS(SELECT 1 FROM json_each(sources) WHERE value=OLD.run);
      UPDATE workflow_settings SET revision=revision+1 WHERE space=OLD.space;
    END;
    CREATE TRIGGER IF NOT EXISTS workflow_change AFTER UPDATE OF correction ON workflow_examples BEGIN
      DELETE FROM workflow_saved WHERE space=OLD.space AND EXISTS(SELECT 1 FROM json_each(sources) WHERE value=OLD.run);
      UPDATE workflow_settings SET revision=revision+1 WHERE space=OLD.space;
    END;
    CREATE TRIGGER IF NOT EXISTS workflow_undo AFTER INSERT ON trace_events
    WHEN NEW.kind IN ('change.undone','change.partiallyUndone','change.dismissed') BEGIN
      DELETE FROM workflow_examples WHERE run=NEW.run;
    END;
  `)
  const config = db.prepare('SELECT * FROM workflow_settings WHERE space=?')
  const get = db.prepare(`SELECT r.space,r.startedAt,s.days,c.generation FROM trace_runs r
    JOIN trace_settings s ON s.space=r.space JOIN workflow_settings c ON c.space=r.space
    WHERE r.id=? AND r.status='succeeded' AND r.truncated=0 AND s.enabled=1 AND c.enabled=1`)
  const insert = db.prepare(
    'INSERT OR IGNORE INTO workflow_examples(run,space,request,result,outcome) VALUES(?,?,?,?,?)',
  )
  const proposed = db.prepare("SELECT 1 FROM trace_events WHERE run=? AND kind='change.proposed'")
  // Pending edits never go to disk. Losing a window or restarting before
  // approval may miss an example, but cannot convert a proposal into a save.
  const pending = new Map()
  function eligible(id, generation) {
    const row = get.get(id)
    return row?.generation === generation && row.startedAt >= clock() - row.days * day
  }
  function prune() {
    for (const [id, row] of pending)
      if (row.expires <= clock() || !eligible(id, row.generation)) pending.delete(id)
  }
  function begin(space, operation) {
    if (!supported.has(operation)) return
    const row = config.get(space)
    if (!row?.enabled) return
    const { generation } = row
    return (id, example) => {
      if (!example || !eligible(id, generation)) return
      const request = safeExcerpt(example.request)
      const result = safeExcerpt(example.result)
      if (!request || !result) return
      if (!proposed.get(id))
        return insert.run(id, space, request, result, example.approved ? 'applied' : 'completed')
      prune()
      if (pending.size >= 100) pending.delete(pending.keys().next().value)
      pending.set(id, { space, request, result, generation, expires: clock() + 30 * 60000 })
    }
  }
  function reviewed(id, outcome) {
    const example = pending.get(id)
    pending.delete(id)
    if (outcome !== 'applied' || !example || example.expires <= clock() || !eligible(id, example.generation))
      return
    insert.run(id, example.space, example.request, example.result, 'applied')
  }
  return { begin, reviewed, prune }
}
