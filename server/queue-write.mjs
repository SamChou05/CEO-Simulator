import { actionReceipt } from './request-digest.mjs'
import { saveDraft } from './runtime-writes.mjs'
import { prunePeerGuards } from './peer-guard.mjs'
import { schedule } from './scheduling.mjs'
import { id } from './store.mjs'

// Completion and human acceptance commit the same Activity record shape.
export function queueLog(events) {
  return (worker, kind, text, ref, detail, completionSkip) => {
    events.push({
      id: id(),
      at: Date.now(),
      worker,
      kind,
      text,
      ref,
      detail,
      ...(completionSkip && { completionSkip }),
    })
  }
}

// Queue decisions can release several assignments, including work on other
// threads. Do not expose any change to the pump until the whole decision,
// its history and its replay receipt have been accepted by SQLite.
export function writeQueue(c, p, a, change) {
  const rows = new Map()
  const copy = (row) => {
    const next = { ...row }
    rows.set(next, row)
    return next
  }
  const draft = {
    ...p,
    tasks: p.tasks.map(copy),
    issues: p.issues.map(copy),
    messages: p.messages.map(copy),
    ...(p.peerGuards && { peerGuards: p.peerGuards.map((guard) => ({ ...guard })) }),
  }
  const events = []
  const publish = []
  const log = queueLog(events)
  // Draft rows are shallow. Replace nested data on write, and register
  // publication of additional rows (such as a question's sender attempt).
  const result = change(draft, log, (commit) => publish.push(commit))
  prunePeerGuards(draft)
  schedule(draft)
  const op = a.key && 'action:' + a.key.trim()
  if (op) draft.calls = { ...p.calls, [op]: actionReceipt(a, result) }
  draft.events = [...events].reverse().concat(p.events).slice(0, 200)
  saveDraft(c, p, draft, events)

  // Preserve identities held by in-flight turns and provider requests.
  for (const [next, row] of rows) {
    for (const key of Object.keys(row)) if (!Object.hasOwn(next, key)) delete row[key]
    Object.assign(row, next)
  }
  if (draft.peerGuards) p.peerGuards = draft.peerGuards
  else delete p.peerGuards
  p.events = draft.events
  if (op) p.calls[op] = draft.calls[op]
  // A reordered queue publishes its original rows in the new order.
  for (const commit of publish) commit((row) => rows.get(row))
  c.changed()
  return result
}
