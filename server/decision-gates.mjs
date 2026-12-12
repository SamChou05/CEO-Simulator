// A task accepts a particular version of a project decision. The question
// that produced it, the answer text, and other notes are never substitutes.
const validRevision = (value) => Number.isSafeInteger(value) && value > 0

export function decisionRevision(note) {
  // Only old notes may omit their version. A request must always name one.
  if (note.revision === undefined) return 1
  if (!validRevision(note.revision)) throw new Error('Invalid decision revision.')
  return note.revision
}

function references(values) {
  if (!Array.isArray(values)) throw new Error('Decision prerequisites must be a list.')
  const ids = new Set()
  return Array.from(values, (value) => {
    const { id, revision } = value || {}
    if (typeof id !== 'string' || !id.trim() || !validRevision(revision))
      throw new Error('Choose a decision and its exact revision.')
    if (ids.has(id)) throw new Error('A decision can only be required once.')
    ids.add(id)
    return { id, revision }
  })
}

export function readableDecision(note) {
  return (
    note.decision === true &&
    typeof note.id === 'string' &&
    !!note.id.trim() &&
    (note.revision === undefined || validRevision(note.revision)) &&
    typeof note.text === 'string' &&
    !!note.text.trim()
  )
}

function block(p, { id, revision }) {
  const notes = p.notes.filter((n) => n.id === id)
  const note = notes[0]
  // Ambiguous or unreadable data should hold only the affected task.
  if (notes.length !== 1 || !readableDecision(note)) return { id, revision, reason: 'missing' }
  const currentRevision = decisionRevision(note)
  if (note.withdrawn) return { id, revision, currentRevision, reason: 'withdrawn' }
  if (currentRevision !== revision) return { id, revision, currentRevision, reason: 'revised' }
}

function requireCurrent(p, ref) {
  const problem = block(p, ref)
  if (!problem) return
  if (problem.reason === 'revised') throw new Error('The decision changed. Review the current revision.')
  throw new Error('The decision is ' + problem.reason + '. Choose another decision.')
}

// Omission preserves the task's accepted versions, including stale ones.
// Explicit edits can add or remove requirements, never advance a pinned one.
export function decisionRefs(p, requested, existing = []) {
  const saved = references(existing)
  if (requested === undefined) return saved
  const previous = new Map(saved.map(({ id, revision }) => [id, revision]))
  const refs = references(requested)
  for (const ref of refs) {
    if (!previous.has(ref.id)) requireCurrent(p, ref)
    else if (previous.get(ref.id) !== ref.revision)
      throw new Error('Review and confirm the changed decision separately.')
  }
  return refs
}

export function decisionBlocks(p, task) {
  return (task.decisionRefs || []).map((ref) => block(p, ref)).filter(Boolean)
}

// The planning task is immutable after a proposal arrives. Its only
// recovery actions are reviewing a newer decision or declining the plan.
export function proposalReviewReason(p, task) {
  const changes = decisionBlocks(p, task)
  if (changes.some((block) => block.reason !== 'revised'))
    return 'A required decision is missing or withdrawn. Decline this proposal and request a new plan.'
  if (changes.length)
    return 'Required decisions changed. Confirm the current versions before editing this proposal, or decline it.'
  return 'Review the proposed stages and owners before launching, or decline the proposal.'
}

export function decisionWaitReason(p, task) {
  const blocks = decisionBlocks(p, task)
  if (!blocks.length) return
  if (blocks.length === 1) {
    const { reason, revision, currentRevision } = blocks[0]
    if (reason === 'revised')
      return (
        'A required decision changed from v' +
        revision +
        ' to v' +
        currentRevision +
        '. Review the new version.'
      )
    return 'A required decision is ' + reason + '. Edit the task to remove or replace it.'
  }
  const counts = ['revised', 'withdrawn', 'missing'].flatMap((reason) => {
    const count = blocks.filter((b) => b.reason === reason).length
    return count ? [count + ' ' + reason] : []
  })
  return blocks.length + ' required decisions need review (' + counts.join(', ') + ').'
}

// Completed work remains visible for historical review. No task is restarted
// and an indirect dependency does not imply acceptance of a decision.
export function affectedTasks(p, noteId) {
  return p.tasks.filter(
    (task) => task.status !== 'cancelled' && decisionBlocks(p, task).some((b) => b.id === noteId),
  )
}

export function confirmDecision(p, task, request) {
  if (['completed', 'cancelled'].includes(task.status)) throw new Error('This assignment has already ended.')
  const [next] = references([request])
  const saved = references(task.decisionRefs ?? [])
  const previous = saved.find((ref) => ref.id === next.id)
  if (!previous || request.previousRevision !== previous.revision || next.revision <= previous.revision)
    throw new Error('The task’s decision prerequisite changed. Review it again.')
  requireCurrent(p, next)
  return saved.map((ref) => (ref.id === next.id ? next : ref))
}
