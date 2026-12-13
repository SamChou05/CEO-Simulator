import { identifier } from './attempt-evidence.mjs'

const revision = (value) => Number.isSafeInteger(value) && value > 0

function exact(value, keys) {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}

// Persist just the ordered revision references from the destination's recent window.
export function validGuidanceReceipt(receipt) {
  if (!exact(receipt, ['revision', 'decisions']) || !revision(receipt.revision)) return false
  const refs = receipt.decisions
  if (!Array.isArray(refs) || refs.length > 10) return false
  const seen = new Set()
  for (const ref of refs) {
    if (!exact(ref, ['id', 'revision']) || !identifier(ref.id) || !revision(ref.revision) || seen.has(ref.id))
      return false
    seen.add(ref.id)
  }
  return true
}

// Check the immutable destination copy, even after its source project is closed.
// Whether this is a pending guard or an attempt receipt is the caller's decision.
/**
 * @param {import('../src/types').Task} task
 * @param {import('../src/types').ResultBrief | undefined} guard
 */
export function validResultBrief(task, guard) {
  const h = task?.handoff
  const source = h?.source
  const evidence = task?.evidence
  if (
    !guard ||
    !source ||
    task.planOnly ||
    task.proposal ||
    !identifier(h.to) ||
    h.to !== task.worker ||
    h.to !== guard.worker ||
    !identifier(h.intent) ||
    h.intent !== guard.intent ||
    ![source.project, source.task, source.worker, source.attempt].every(identifier) ||
    typeof source.version !== 'string' ||
    !/^[a-f0-9]{32}$/.test(source.version) ||
    typeof source.digest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(source.digest) ||
    evidence?.kind !== 'result' ||
    evidence.edited !== false ||
    typeof evidence.text !== 'string' ||
    !evidence.text.trim() ||
    !Number.isSafeInteger(source.start) ||
    source.start < 0 ||
    !Number.isSafeInteger(source.end) ||
    source.end - source.start !== evidence.text.length
  )
    return false
  const confirmed = Object.hasOwn(guard, 'confirmedBrief')
  return (
    exact(guard, ['worker', 'intent', 'atReview', ...(confirmed ? ['confirmedBrief'] : [])]) &&
    validGuidanceReceipt(guard.atReview) &&
    (!confirmed || validGuidanceReceipt(guard.confirmedBrief))
  )
}
