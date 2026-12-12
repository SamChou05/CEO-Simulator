import { identifier } from './attempt-evidence.mjs'
import { attemptOf } from './handoffs.mjs'
import { id } from './store.mjs'

// Native IDs are reusable across accounts and turns. Correlate them only
// within this live run. Persist references to Relay's original records, never
// another copy of a command, patch, permission payload or output.
const pending = new WeakMap()

function observe(p, w, kind, item, source, declined = false) {
  const run = w.run
  if (!run?.task || run.planning || p.demo) return
  const attempt = attemptOf(p, run)
  if (!attempt || attempt.worker !== w.id || !run.turn || attempt.turn !== run.turn) return

  if (!pending.has(run)) pending.set(run, new Map())
  const items = pending.get(run)
  // An allowed request without an item ID is evidence of permission only.
  // No subsequent event can establish that it refers to that same action.
  const key = identifier(item) ? kind + ':' + item : Symbol()
  const row = items.get(key)
  if (!source) {
    if (declined && row?.approval) return
    // Keep terminal IDs to ignore replays and out-of-order starts, even
    // when a completion arrived first. The live activity cap is unrelated.
    items.set(key, null)
    if (!row) return
    attempt.unconfirmed = attempt.unconfirmed.filter((entry) => entry !== row)
    if (!attempt.unconfirmed.length) delete attempt.unconfirmed
    return
  }
  if (row === null || (row?.event && source.event)) return
  if (row) {
    Object.assign(row, source)
    return
  }
  const entry = { kind, at: Date.now(), ...source }
  items.set(key, entry)
  attempt.unconfirmed ??= []
  attempt.unconfirmed.push(entry)
}

export function actionStarted(c, p, w, item, turnId, kind, text, detail) {
  const event = { id: id(), at: Date.now(), worker: w.id, kind, text, ref: item.id, detail }
  if (turnId === w.run?.turn && identifier(item.id)) observe(p, w, kind, item.id, { event: event.id })
  c.observe(p, event)
}

export function actionDecision(p, w, live, allowed) {
  const { issue } = live
  const kind =
    issue.method === 'item/commandExecution/requestApproval'
      ? 'command'
      : issue.method === 'item/fileChange/requestApproval'
        ? 'file'
        : undefined
  // Refusing input to a terminal says nothing about its existing process.
  if (!kind || (!allowed && live.commandKind === 'writeStdin')) return
  observe(
    p,
    w,
    kind,
    live.commandItem ?? live.fileItem,
    allowed ? { approval: issue.id } : undefined,
    !allowed,
  )
}

export function actionFinished(p, w, item) {
  if (!identifier(item?.id)) return
  const command = item.type === 'commandExecution'
  if (!command && item.type !== 'fileChange') return
  if (
    ['completed', 'failed', 'declined'].includes(item.status) ||
    (command && Number.isSafeInteger(item.exitCode))
  )
    observe(p, w, command ? 'command' : 'file', item.id)
}
