import { decisionRevision, readableDecision } from './decision-gates.mjs'

const fields = ['goals', 'constraints', 'conventions']
const revision = (p) => (p.briefRevision === undefined ? 1 : p.briefRevision)
// A broken or ambiguous pin holds only assignments requiring it. Exclude
// those rows from both the background prompt and the matching receipt.
function recent(p) {
  const unique = new Map()
  for (const n of p.notes) unique.set(n.id, unique.has(n.id) ? null : n)
  return [...unique.values()].filter((n) => n && !n.withdrawn && readableDecision(n)).slice(0, 10)
}

// Only current text goes on the wire. The history and internal record IDs
// belong to the workspace and must stay out of Codex's background context.
export function brief(p, required = []) {
  const { goals, constraints, conventions } = p.brief || {}
  // Choose the same ten as the preview and receipt first. A required
  // revision is still included in the turn, just on its own line.
  const decisions = recent(p)
    .filter(
      (n) =>
        !required.some(
          (pin) => pin.id === n.id && pin.revision === decisionRevision(n) && pin.text === n.text,
        ),
    )
    .map((n) => n.text)
  return { goals, constraints, conventions, decisions }
}

// Store references once per attempt. Revisions are retained even when a
// decision is withdrawn or the developer clears every field of the brief.
export function briefReceipt(p) {
  return {
    revision: revision(p),
    decisions: recent(p).map((n) => ({ id: n.id, revision: decisionRevision(n) })),
  }
}

export function updateBrief(p, a, now = Date.now()) {
  const current = revision(p)
  if (!Number.isSafeInteger(current) || current < 1 || !Number.isSafeInteger(current + 1))
    throw new Error('Invalid brief revision.')
  if (a.expectedRevision !== current)
    throw new Error('The project brief changed. Compare your edits with the latest version.')
  if (!fields.every((key) => typeof a[key] === 'string' && !a[key].includes('\0')))
    throw new Error('Include the goals, constraints and conventions as text.')
  if (fields.every((key) => p.brief[key] === a[key])) return false
  p.briefHistory ??= []
  p.briefHistory.push({ revision: current, at: p.briefUpdatedAt, brief: { ...p.brief } })
  p.brief = Object.fromEntries(fields.map((key) => [key, a[key]]))
  p.briefRevision = current + 1
  p.briefUpdatedAt = now
  return true
}
