import { openIssue, task } from './scheduling.mjs'
import { traceApproval } from './coding-trace.mjs'

const command = 'item/commandExecution/requestApproval'
const access = 'item/permissions/requestApproval'
const file = 'item/fileChange/requestApproval'
const text = (value) => typeof value === 'string' && value.trim().length > 0

export function permissionRequest(c, w, method, q) {
  if (method !== access && q.permissions != null) return
  if (
    method !== command &&
    (q.command != null || q.additionalPermissions != null || q.networkApprovalContext != null)
  )
    return
  if (method !== file && q.grantRoot != null) return
  let title, permissions, patch
  if (method === command) {
    if (q.kind != null && !['command', 'writeStdin'].includes(q.kind)) return
    // Relay offers exactly these two options. Never substitute a session
    // approval, policy amendment or cancellation for a one-time answer.
    const choices = q.availableDecisions
    if (
      choices != null &&
      (!Array.isArray(choices) || !choices.includes('accept') || !choices.includes('decline'))
    )
      return
    title = q.kind === 'writeStdin' ? 'Allow input to this terminal?' : 'Allow this command?'
  } else if (method === access) {
    permissions = q.permissions
    if (!permissions || typeof permissions !== 'object' || Array.isArray(permissions)) return
    title = 'Grant these permissions for this turn?'
  } else if (method === file) {
    const cached = c.patches.get(w.run)?.get(q.itemId)
    if (cached === null) return
    patch = cached?.body
    title = 'Allow these file changes?'
  } else return

  if (
    [q.command, q.reason, q.cwd, q.grantRoot, q.environmentId].some((s) => s != null && typeof s !== 'string')
  )
    return
  const reason = [
    q.reason,
    q.command,
    q.cwd,
    q.environmentId && 'Environment · ' + q.environmentId,
    q.grantRoot && 'Requested root · ' + q.grantRoot,
    permissions && JSON.stringify(permissions, null, 2),
    q.additionalPermissions && JSON.stringify(q.additionalPermissions, null, 2),
    q.networkApprovalContext && JSON.stringify(q.networkApprovalContext, null, 2),
    patch,
  ]
    .filter(Boolean)
    .join('\n')
  return { title, reason: reason || 'Codex needs permission to continue.', permissions }
}

function proposal(changes) {
  if (!Array.isArray(changes)) return null
  const fields = []
  for (const change of changes) {
    if (!text(change?.path) || typeof change.diff !== 'string') return null
    const type = change.kind?.type ?? 'update'
    const move = change.kind?.move_path ?? null
    if (!['update', 'add', 'delete'].includes(type) || (move !== null && !text(move))) return null
    fields.push([type, change.path, move, change.diff])
  }
  // Keep the identity independent of display formatting and JSON key order.
  return {
    key: JSON.stringify(fields),
    body: fields
      .map(([type, path, move, diff]) => type + ' ' + path + (move ? ' → ' + move : '') + '\n' + diff)
      .join('\n'),
  }
}

// A changed patch cannot inherit permission for an earlier set of edits.
// Keep the original evidence on the closed issue, even on a live tab.
export function updatePatch(c, p, w, item, changes) {
  if (!text(item)) return
  const run = w.run
  if (!c.patches.has(run)) c.patches.set(run, new Map())
  const cache = c.patches.get(run)
  const next = proposal(changes)
  if (next && next.key === cache.get(item)?.key) return
  cache.set(item, next)
  let declined = false
  for (const [id, live] of c.requests) {
    const issue = live.issue
    if (live.run !== run || issue.method !== file || live.fileItem !== item || issue.closed) continue
    c.requests.delete(id)
    // A last stdout update may arrive after the provider closed stdin.
    // Retire this evidence locally even if the decline cannot be delivered.
    let sent = false
    if (c.client.online) {
      try {
        c.client.answer(id, { decision: 'decline' })
        sent = true
      } catch {
        // Reconnecting must never replay a response to a reused request ID.
      }
    }
    if (sent) traceApproval(live, 'approval.rejected')
    issue.closed = sent ? 'Declined because the patch changed' : 'Patch changed. Could not confirm decline.'
    const t = issue.task && task(p, issue.task)
    if (t?.status === 'blocked' && !openIssue(p, w.id)) t.status = 'working'
    c.activity(p, w.id, sent ? 'decision' : 'warning', issue.closed, issue.id)
    declined = true
  }
  if (declined) c.pump(p)
}
