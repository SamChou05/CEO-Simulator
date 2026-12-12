import { one, checkIsolation } from './cross-project.mjs'
import { checkDeferred } from './deferred-messages.mjs'
import { missionVersion } from './missions/authority.mjs'
import { requestDigest } from './request-digest.mjs'
import { saveDraft } from './runtime-writes.mjs'
import { id } from './store.mjs'
import { tagUsageMessage } from './usage/index.mjs'
import { check } from './validation.mjs'

const fields = new Set([
  'type',
  'project',
  'key',
  'destination',
  'to',
  'expectedOwner',
  'note',
  'at',
  'revision',
  'decision',
  'start',
  'end',
  'text',
])
const invalid = 'Review the selected passage and recipient before sharing.'
const stale = 'This brief entry changed or is no longer available. Review the latest version.'
const unavailable = 'The destination agent changed. Choose an active agent and review its settings.'
const identifier = (s) =>
  typeof s === 'string' && s.length > 0 && s.length <= 256 && s.trim() === s && !/[\x00-\x1f\x7f]/.test(s)

function selection(p, a) {
  const { note, at, revision, decision, start, end, text } = a
  const n = one(p.notes, note, stale)
  check(
    !n.withdrawn &&
      Number.isSafeInteger(at) &&
      n.at === at &&
      Number.isSafeInteger(revision) &&
      revision >= 1 &&
      (n.revision ?? 1) === revision &&
      !!n.decision === decision &&
      typeof n.text === 'string',
    stale,
  )
  check(
    Number.isSafeInteger(start) &&
      start >= 0 &&
      Number.isSafeInteger(end) &&
      end > start &&
      end <= n.text.length &&
      typeof text === 'string' &&
      text.trim() &&
      text.isWellFormed() &&
      n.text.slice(start, end) === text,
    'Select a complete, nonempty passage from the current brief entry.',
  )
  return { project: p.id, note, at, revision, decision, start, end }
}

// Write only to the receiving project. Source-side links can be reconstructed
// from durable receipts without a second, independently fallible project save.
export function shareNote(c, a, key) {
  check(
    Object.keys(a).every((k) => fields.has(k)) &&
      [a.key, a.project, a.destination, a.to, a.note].every(identifier),
    invalid,
  )
  const op = 'shareNote:' + key
  const digest = requestDigest(a)
  const { projects } = c
  const receipts = projects.flatMap((p) => p.calls[op] ?? [])
  if (receipts.length) {
    check(
      receipts.length === 1 && receipts[0].digest === digest,
      'This request already shared a different passage or recipient.',
    )
    return receipts[0].result
  }
  const source = one(projects, a.project, stale)
  const destination = one(projects, a.destination, 'Choose an available destination project.')
  check(source !== destination && !source.demo && !destination.demo, 'Choose two different local projects.')
  check(
    !c.runtimeWrites.hold(source) && !c.runtimeWrites.hold(destination),
    'Save pending activity in both projects before sharing.',
  )
  const noteSource = selection(source, a)
  const worker = one(destination.workers, a.to, unavailable)
  check(
    !worker.archived &&
      !c.archiving.has(worker) &&
      missionVersion(destination, worker, c.modelCatalog()) === a.expectedOwner,
    unavailable,
  )
  checkIsolation(projects, source, destination, worker)
  check(
    !destination.messages.some(
      (m) =>
        !m.dismissed &&
        m.to === worker.id &&
        m.noteSource &&
        Object.keys(noteSource).every((k) => m.noteSource[k] === noteSource[k]),
    ),
    'This agent already has that passage. Open its message to see delivery status.',
  )

  const message = {
    id: id(),
    kind: 'message',
    state: 'sent',
    createdByUser: true,
    defer: true,
    at: Date.now(),
    to: worker.id,
    text: a.text,
    noteSource,
  }
  checkDeferred(destination, worker.id, message)
  tagUsageMessage(destination, message)
  const event = {
    id: id(),
    at: message.at,
    worker: worker.id,
    kind: 'message',
    ref: message.id,
    text: 'Queued a brief excerpt for the next assignment',
  }
  const result = { project: destination.id, message: message.id }
  const changes = {
    messages: [message, ...destination.messages],
    events: [event, ...destination.events].slice(0, 200),
    calls: { ...destination.calls, [op]: { digest, result } },
  }
  saveDraft(c, destination, { ...destination, ...changes }, [event])
  Object.assign(destination, changes)
  c.changed()
  return result
}
