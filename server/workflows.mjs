import { createHash, randomUUID } from 'node:crypto'
import { accountPattern } from './accounts/routing.mjs'
import { hasSpace } from './desk-spaces.mjs'
import { traceService, startTrace } from './traces.mjs'
import { discoverWorkflows, independentExamples } from './workflow-discovery.mjs'
import { safeExcerpt, workflowEvidence } from './workflow-evidence.mjs'
import { induceWorkflow, workflowPayload } from './workflow-induction.mjs'

const fields = {
  inspect: [],
  settings: ['enabled', 'expected'],
  correct: ['id', 'correction', 'expected'],
  forget: ['id', 'expected'],
  remove: ['id', 'expected'],
  preview: ['ids', 'expected'],
  analyze: ['ticket', 'account'],
  save: ['draft', 'expected'],
}
function fail(message = 'Check the workflow request.', status = 400) {
  throw Object.assign(new Error(message), { status })
}
function changed() {
  fail('The examples or settings changed. Refresh and review before continuing.', 409)
}
function validate(body) {
  const { action, space } = body ?? {}
  if (
    typeof space !== 'string' ||
    typeof action !== 'string' ||
    !Object.hasOwn(fields, action) ||
    Object.keys(body).length !== 2 + fields[action].length ||
    fields[action].some((key) => !Object.hasOwn(body, key))
  )
    fail()
  if (Object.hasOwn(body, 'id') && typeof body.id !== 'string') fail()
}

export function workflowService(db, workspace, { clock = Date.now, induce = induceWorkflow } = {}) {
  const traces = traceService(db)
  const evidence = workflowEvidence(db, clock)
  traces.attachLearning(evidence)
  const config = db.prepare('SELECT * FROM workflow_settings WHERE space=?')
  const list =
    db.prepare(`SELECT x.run AS id, r.endedAt AS at,r.details, x.request,x.result,x.correction,x.outcome
    FROM workflow_examples x JOIN trace_runs r ON r.id=x.run AND r.space=x.space
    WHERE x.space=? ORDER BY r.endedAt DESC,r.rowid DESC`)
  const events = db.prepare('SELECT kind,fields FROM trace_events WHERE run=? ORDER BY rowid')
  const saved = db.prepare('SELECT * FROM workflow_saved WHERE space=? ORDER BY rowid DESC')
  const bump = db.prepare('UPDATE workflow_settings SET revision=revision+1 WHERE space=?')
  function status(space) {
    const recording = traces.trimSpace(space)
    const settings = config.get(space)
    return { space, recording, enabled: recording && !!settings?.enabled, revision: settings?.revision ?? 0 }
  }
  function examples(space) {
    return list.all(space).map(({ details, correction, ...row }) => {
      const { provider, operation, project, task } = JSON.parse(details)
      const sources = new Map()
      const steps = events.all(row.id).map(({ kind, fields }) => {
        const { tool, item, revision } = JSON.parse(fields)
        if (kind === 'source.selected' && item && revision > 0 && !tool) sources.set(item, revision)
        return tool ? kind + ':' + tool : kind
      })
      const keys = [...sources.keys()].sort()
      const sourceSet = keys.length ? keys.join(',') : undefined
      const versions = keys.map((key) => sources.get(key)).join(',')
      return {
        ...row,
        sourceSet,
        versions,
        provider,
        operation,
        project,
        task,
        ...(correction && { correction }),
        steps,
      }
    })
  }
  function inspect(space) {
    const state = status(space)
    const rows = examples(space)
    return {
      ...state,
      examples: rows.map(({ sourceSet, versions, ...example }) => example),
      groups: state.enabled ? discoverWorkflows(rows) : [],
      saved: saved
        .all(space)
        .map((row) => ({ id: row.id, ids: JSON.parse(row.sources), workflow: JSON.parse(row.workflow) })),
    }
  }

  // The browser cannot submit arbitrary text to the provider or invent a
  // saved procedure. Tickets hold only ordered IDs, never example content.
  const tickets = new Map()
  function issue(data, minutes) {
    while (tickets.size >= 100) tickets.delete(tickets.keys().next().value)
    const id = randomUUID()
    tickets.set(id, { ...data, expires: clock() + minutes * 60000 })
    return id
  }
  function prune() {
    evidence.prune()
    for (const [id, ticket] of tickets) {
      if (ticket.expires <= clock() || config.get(ticket.space)?.revision !== ticket.revision)
        tickets.delete(id)
    }
  }
  function take(id, space, kind) {
    const entry = tickets.get(id)
    if (!entry || entry.space !== space || entry.kind !== kind)
      fail('This preview expired or changed. Review the examples again.', 409)
    tickets.delete(id)
    return entry
  }
  function select(space, ids) {
    if (!Array.isArray(ids) || ids.length < 2 || ids.length > 6 || ids.some((id) => typeof id !== 'string'))
      fail()
    const rows = new Map(examples(space).map((row) => [row.id, row]))
    const selected = ids.map((id) => rows.get(id))
    if (selected.some((row) => !row) || !independentExamples(selected))
      fail('Choose distinct requests and results from the same project.')
    return selected
  }

  function digest(payload) {
    return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
  }
  async function analyze({ space, ticket, account }, signal) {
    if (typeof account !== 'string' || !accountPattern.test(account)) fail()
    const { ids, revision, preview } = take(ticket, space, 'preview')
    const current = () => {
      const state = status(space)
      if (
        !state.enabled ||
        state.revision !== revision ||
        signal?.aborted ||
        digest(workflowPayload(select(space, ids))) !== preview
      )
        changed()
    }
    current()
    const selected = select(space, ids)
    let trace
    try {
      const workflow = await induce(workspace, signal, {
        examples: selected,
        account,
        beforeSend: current,
        onDispatch(model) {
          trace = startTrace(db, space, {
            provider: 'codex',
            operation: 'workflow',
            coverage: 'summary',
            model,
          })
        },
      })
      // Analysis itself can evict an old trace at the workspace limit.
      // Discard the response if evidence was corrected, removed or expired.
      current()
      trace?.end('succeeded')
      return { workflow, draft: workflow ? issue({ space, ids, revision, workflow, kind: 'draft' }, 30) : '' }
    } catch (error) {
      trace?.end(signal?.aborted ? 'cancelled' : 'failed')
      if (error.status === 409) throw error
      if (
        error.message?.startsWith('Could not analyze these examples.') ||
        error.message?.startsWith('Could not verify a safe workflow')
      )
        fail(error.message)
      fail('Analysis unavailable. Check the selected Codex connection and review the examples again.', 409)
    }
  }

  async function request(body, signal) {
    validate(body)
    const { space, action, id, expected, enabled, ids, correction } = body
    if (space !== 'coding' && !hasSpace(db, space)) fail()
    prune()
    if (action === 'inspect') return inspect(space)
    if (action === 'analyze') return analyze(body, signal)
    const state = status(space)
    if (expected !== state.revision) changed()
    if (!state.enabled && !['settings', 'forget', 'remove'].includes(action)) changed()
    if (action === 'preview') {
      const payload = workflowPayload(select(space, ids))
      const ticket = issue(
        { space, ids: [...ids], revision: expected, preview: digest(payload), kind: 'preview' },
        5,
      )
      return { payload, ticket }
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      if (action === 'settings') {
        if (!state.recording || typeof enabled !== 'boolean')
          fail('Turn on run traces in this workspace first.')
        db.prepare(
          `INSERT INTO workflow_settings VALUES(?,?,1,1) ON CONFLICT(space)
          DO UPDATE SET enabled=excluded.enabled,revision=revision+1,generation=generation+1`,
        ).run(space, Number(enabled))
      } else if (action === 'forget') {
        const removed = db
          .prepare("DELETE FROM workflow_examples WHERE space=? AND (run=? OR ?='*')")
          .run(space, id, id)
        if (id === '*')
          db.prepare(
            'UPDATE workflow_settings SET revision=revision+1,generation=generation+1 WHERE space=?',
          ).run(space)
        else if (!removed.changes) changed()
      } else if (action === 'correct') {
        if (
          typeof correction !== 'string' ||
          correction.length > 400 ||
          (correction.trim() && !safeExcerpt(correction, 400))
        )
          fail('Use up to 400 characters without links, credentials or private identifiers.')
        const result = db
          .prepare(
            "UPDATE workflow_examples SET correction=? WHERE space=? AND run=? AND coalesce(correction,'')<>?",
          )
          .run(correction.trim() || null, space, id, correction.trim())
        if (!result.changes) changed()
      } else if (action === 'remove') {
        if (!db.prepare('DELETE FROM workflow_saved WHERE space=? AND id=?').run(space, id).changes) changed()
        bump.run(space)
      } else if (action === 'save') {
        const draft = take(body.draft, space, 'draft')
        if (draft.revision !== expected) changed()
        select(space, draft.ids)
        if (saved.all(space).length >= 100) fail('Remove a saved workflow before saving another.')
        db.prepare('INSERT INTO workflow_saved VALUES(?,?,?,?)').run(
          randomUUID(),
          space,
          JSON.stringify(draft.ids),
          JSON.stringify(draft.workflow),
        )
        bump.run(space)
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    prune()
    return inspect(space)
  }
  return { request, prune }
}
