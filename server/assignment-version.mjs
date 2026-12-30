import { createHash } from 'node:crypto'
import {
  checkSourceTuple,
  findingSourceTuple,
  handoffSourceTuple,
  replySourceTuple,
  resultSourceTuple,
} from './evidence.mjs'
import { revisionFeedback } from './revision-input.mjs'

// One entry per live task. Rebuild the small fields on every read because
// prerequisites and decision references can change in place.
const versions = new WeakMap()

export function assignmentVersion(task) {
  const { github, evidence } = task
  const fields = JSON.stringify({
    id: task.id,
    worker: task.worker,
    deps: task.deps ?? [],
    codeDeps: task.codeDeps ?? [],
    decisionRefs: (task.decisionRefs ?? []).map((ref) => [ref.id, ref.revision]),
    // Omitting the key allows legacy context matching. Null explicitly unlinks.
    github: github == null ? github : [github.repo, github.kind, github.number],
    // Preserve the original hash input for assignments without evidence.
    evidence: evidence == null ? undefined : [evidence.kind, evidence.edited],
    checkSource: evidence?.kind === 'check' ? checkSourceTuple(evidence.source) : undefined,
    findingSource: evidence?.kind === 'finding' ? findingSourceTuple(evidence.source) : undefined,
    handoffSource: evidence?.kind === 'handoff' ? handoffSourceTuple(evidence.source) : undefined,
    replySource: evidence?.kind === 'reply' ? replySourceTuple(evidence.source) : undefined,
    resultSource: task.handoff ? resultSourceTuple(task.handoff) : undefined,
    ciRepair: task.ciRepair,
    trackedRepair: task.trackedRepair,
    reviewedText: task.reviewedText,
    claudePatch: task.claudePatch,
    claudeHandoff: task.claudeHandoff,
    review: task.review ?? false,
    checkAfterDelegation: task.checkAfterDelegation,
    requireCheck: task.requireCheck ?? false,
    checkGeneration: task.checkGeneration ?? null,
    parent: task.parent ?? null,
    delegation: task.delegation && [task.delegation.mode, task.delegation.limit],
    delegationRecipients: task.delegation?.recipients,
    delegatedByLead: task.delegatedByLead,
    moveNote: task.moveNote,
    resultFilter: task.resultFilter,
    resultBrief: task.resultBrief,
    moveCommit: task.moveCommit,
    completionUpdate: task.completionUpdate,
  })
  // Compare immutable strings directly to avoid copying or hashing long
  // instructions on each snapshot. Never cache a mutable text value by identity.
  const text = [task.title ?? '', task.expected ?? '', task.files ?? '', task.context ?? '']
  if (evidence != null) text.push(evidence.text)
  // Include only editable review instructions. Other continuations are
  // runtime state and must leave existing assignment versions unchanged.
  const feedback = revisionFeedback(task)
  if (feedback !== undefined) text.push(feedback)
  const saved = versions.get(task)
  if (
    saved?.fields === fields &&
    saved.text.length === text.length &&
    text.every((value, i) => value === saved.text[i])
  )
    return saved.version

  const hash = createHash('sha256').update(fields)
  const strings = text.every((value) => typeof value === 'string')
  if (strings) {
    // Lengths frame each string in UTF-16 code units. Stream the exact units,
    // including lone surrogates, without JSON-escaping the entire context.
    hash.update(JSON.stringify(text.map((value) => value.length)))
    for (const value of text) hash.update(value, 'utf16le')
  } else {
    hash.update(JSON.stringify({ text }))
  }
  const version = hash.digest('hex').slice(0, 32)
  if (strings) versions.set(task, { fields, text, version })
  return version
}

export function checkAssignmentVersion(task, action) {
  if (action.expectedAssignmentVersion !== undefined) requireAssignmentVersion(task, action)
}

// A reviewed decision must have a version even if the client predates this guard.
export function requireAssignmentVersion(task, action) {
  if (action.expectedAssignmentVersion === undefined)
    throw new Error(
      'This assignment changed or the review is incomplete. Reload Relay and review the current task.',
    )
  if (action.expectedAssignmentVersion !== assignmentVersion(task))
    throw new Error('This assignment changed. Reopen it and review the latest details before continuing.')
}
