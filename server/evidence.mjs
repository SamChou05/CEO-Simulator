// Shared with the task editor. Keep this module independent of the Node transport.
/** @typedef {{project: string, worker: string, item: string, start: number, end: number, digest: string}} ReplySource */
/** @typedef {{kind: 'reply', text: string, edited: false, source: ReplySource}} ReplyEvidence */
/** @typedef {{project: string, note: string, revision: number, start: number, end: number, digest: string}} FindingSource */
/** @typedef {{kind: 'finding', text: string, edited: false, source: FindingSource}} FindingEvidence */
/** @typedef {{project: string, message: string, from: string|null, to: string, at: number, createdByUser: boolean, task: string|null, replyTo: string|null}} HandoffSource */
/** @typedef {{kind: 'handoff', text: string, edited: false, source: HandoffSource}} HandoffEvidence */
/** @typedef {{project: string, task: string, run: string, worker: string, generation: string, version: string}} CheckSource */
/** @typedef {{kind: 'check', text: string, edited: false, source: CheckSource}} CheckEvidence */
/** @typedef {{kind: 'github' | 'files' | 'terminal' | 'review' | 'preview', text: string, edited: boolean} | ReplyEvidence | FindingEvidence | HandoffEvidence | CheckEvidence | {kind: 'result', text: string, edited: false}} TaskEvidence */

const encoder = new TextEncoder()
const limit = 96 * 1024
const invalid = 'Invalid task reference. Review or remove the attached evidence.'
const oversized = 'Task evidence exceeds 96 KiB after encoding. Shorten or remove the reference.'

/** @param {unknown} value @returns {object} */
function record(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw new Error(invalid)
  return value
}

/** @param {object} value @param {string} key */
const field = (value, key) => Object.getOwnPropertyDescriptor(value, key)?.value

/** @param {unknown} id */
const validId = (id) =>
  typeof id === 'string' && id.length > 0 && id.length <= 256 && !/[\s\x00-\x1f\x7f]/.test(id)

/** @param {object} data @param {string} text */
function passage(data, text) {
  const project = field(data, 'project')
  const start = field(data, 'start')
  const end = field(data, 'end')
  const digest = field(data, 'digest')
  if (
    !validId(project) ||
    !Number.isSafeInteger(start) ||
    start < 0 ||
    !Number.isSafeInteger(end) ||
    end - start !== text.length ||
    typeof digest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(digest)
  )
    throw new Error(invalid)
  return { project, start, end, digest }
}

/** @param {unknown} value @param {string} text @returns {ReplySource} */
function replySource(value, text) {
  const data = record(value)
  const worker = field(data, 'worker')
  const item = field(data, 'item')
  if (!validId(worker) || !validId(item)) throw new Error(invalid)
  const { project, start, end, digest } = passage(data, text)
  return { project, worker, item, start, end, digest }
}

/** @param {unknown} value @param {string} text @returns {FindingSource} */
function findingSource(value, text) {
  const data = record(value)
  const note = field(data, 'note')
  const revision = field(data, 'revision')
  if (!validId(note) || !Number.isSafeInteger(revision) || revision < 1) throw new Error(invalid)
  return { ...passage(data, text), note, revision }
}

/** @param {unknown} value @returns {HandoffSource} */
function handoffSource(value) {
  const data = record(value)
  const project = field(data, 'project')
  const message = field(data, 'message')
  const from = field(data, 'from')
  const to = field(data, 'to')
  const at = field(data, 'at')
  const createdByUser = field(data, 'createdByUser')
  const task = field(data, 'task')
  const replyTo = field(data, 'replyTo')
  if (
    ![project, message, to].every(validId) ||
    ![from, task, replyTo].every((id) => id === null || validId(id)) ||
    !Number.isSafeInteger(at) ||
    at < 0 ||
    typeof createdByUser !== 'boolean'
  )
    throw new Error(invalid)
  return { project, message, from, to, at, createdByUser, task, replyTo }
}

/** @param {unknown} value @returns {CheckSource} */
function checkSource(value) {
  const data = record(value)
  const project = field(data, 'project')
  const task = field(data, 'task')
  const run = field(data, 'run')
  const worker = field(data, 'worker')
  const generation = field(data, 'generation')
  const version = field(data, 'version')
  if (
    ![project, task, run, worker, generation].every(validId) ||
    typeof version !== 'string' ||
    !/^[a-f0-9]{32}$/.test(version)
  )
    throw new Error(invalid)
  return { project, task, run, worker, generation, version }
}

/** @param {CheckSource | undefined} s */
export function checkSourceTuple(s) {
  return s ? [s.project, s.task, s.run, s.worker, s.generation, s.version] : []
}

/** @param {HandoffSource | undefined} s */
export function handoffSourceTuple(s) {
  return s ? [s.project, s.message, s.from, s.to, s.at, s.createdByUser, s.task, s.replyTo] : []
}

/** @param {FindingSource | undefined} source */
export function findingSourceTuple(source) {
  if (!source) return []
  return [source.project, source.note, source.revision, source.start, source.end, source.digest]
}

// Keep review signatures independent of key order, including after a restart.
/** @param {ReplySource | undefined} source */
export function replySourceTuple(source) {
  if (!source) return []
  return [source.project, source.worker, source.item, source.start, source.end, source.digest]
}

/** @param {import('../src/types').Task['handoff']} handoff */
export function resultSourceTuple(handoff) {
  if (!handoff?.source) return []
  const s = handoff.source
  return [s.project, s.task, s.worker, s.attempt, s.version, s.digest, s.start, s.end, handoff.to]
}

/** @param {unknown} value */
function prepare(value) {
  // Only copy own data fields. Never serialize provider metadata, getters or
  // caller-supplied IDs, keys or toJSON methods into the model context.
  const data = record(value)
  const kind = field(data, 'kind')
  const text = field(data, 'text')
  const edited = field(data, 'edited')
  if (
    (kind !== 'github' &&
      kind !== 'files' &&
      kind !== 'terminal' &&
      kind !== 'preview' &&
      kind !== 'review' &&
      kind !== 'reply' &&
      kind !== 'finding' &&
      kind !== 'handoff' &&
      kind !== 'check' &&
      kind !== 'result') ||
    ((kind === 'reply' ||
      kind === 'finding' ||
      kind === 'handoff' ||
      kind === 'check' ||
      kind === 'result') &&
      edited !== false) ||
    typeof text !== 'string' ||
    typeof edited !== 'boolean'
  )
    throw new Error(invalid)
  if (text.length > limit) throw new Error(oversized)
  if (!text.trim()) throw new Error(invalid)

  /** @type {TaskEvidence} */
  const evidence =
    kind === 'reply'
      ? { kind, text, edited: false, source: replySource(field(data, 'source'), text) }
      : kind === 'finding'
        ? { kind, text, edited: false, source: findingSource(field(data, 'source'), text) }
        : kind === 'handoff'
          ? { kind, text, edited: false, source: handoffSource(field(data, 'source')) }
          : kind === 'check'
            ? { kind, text, edited: false, source: checkSource(field(data, 'source')) }
            : kind === 'result'
              ? { kind, text, edited: false }
              : { kind, text, edited }
  // Source provenance stays local. Only the reviewed excerpt travels.
  // Codex wraps each chunk in external tags. Escape after JSON encoding so
  // decoding restores the exact selection, including literal backslashes.
  const wire = JSON.stringify([{ id: 'E1', kind, text, edited }])
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
  if (encoder.encode(wire).byteLength > limit) throw new Error(oversized)
  return { evidence, wire }
}

/**
 * Undefined leaves an existing attachment alone. Null explicitly removes it.
 * @param {unknown} value
 * @returns {TaskEvidence | null | undefined}
 */
export function taskEvidence(value) {
  if (value === undefined || value === null) return value
  return prepare(value).evidence
}

/** @param {string} text @param {number} offset */
function splitsPair(text, offset) {
  const before = text.charCodeAt(offset - 1)
  const after = text.charCodeAt(offset)
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
}

/**
 * @param {string} original
 * @param {ReplyEvidence | FindingEvidence} evidence
 */
function matchesExcerpt(original, { text, source: { start, end } }) {
  return (
    end <= original.length &&
    !splitsPair(original, start) &&
    !splitsPair(original, end) &&
    original.slice(start, end) === text
  )
}

/** Return only unambiguous current findings. A missing revision denotes v1.
 * @param {import('../src/types').Project} p
 */
export function activeFindings(p) {
  const counts = new Map()
  for (const n of p.notes ?? []) counts.set(n.id, (counts.get(n.id) || 0) + 1)
  return (p.notes ?? []).filter(
    (n) =>
      validId(n.id) &&
      counts.get(n.id) === 1 &&
      (n.decision === undefined || n.decision === false) &&
      !n.withdrawn &&
      (n.revision === undefined || (Number.isSafeInteger(n.revision) && n.revision > 0)) &&
      typeof n.text === 'string' &&
      n.text.trim(),
  )
}

/** Callers must also compare the digest of the complete current finding.
 * @param {import('../src/types').Project} p
 * @param {unknown} value
 */
export function resolveFindingSource(p, value) {
  const evidence = taskEvidence(value)
  if (evidence?.kind !== 'finding' || p.id !== evidence.source.project) return
  const note = activeFindings(p).find((n) => n.id === evidence.source.note)
  if (note && (note.revision ?? 1) === evidence.source.revision && matchesExcerpt(note.text, evidence))
    return note
}

/**
 * @param {import('../src/types').Project} project
 * @param {import('../src/types').Worker} worker
 * @param {import('../src/types').Worker['chat'][number]} reply
 */
function planningReply(project, worker, reply) {
  if (field(reply, 'planningReply') || worker.run?.planningMessage === reply.id) return true
  const structured = /^\s*\{/.test(reply.text)
  return project.tasks?.some(({ proposal, worker: owner, planOnly, attempts }) => {
    if (proposal?.message === reply.id && (proposal.worker ?? owner) === worker.id) return true
    // As in proposal search, an older failed plan can lack both a row marker
    // and a saved proposal. Only exclude structured output from its own attempt.
    return (
      planOnly &&
      structured &&
      attempts?.some(
        (attempt) =>
          attempt.worker === worker.id &&
          attempt.endedAt &&
          (!proposal?.message || attempt.id !== proposal.attempt) &&
          reply.at >= attempt.startedAt &&
          reply.at <= attempt.endedAt,
      )
    )
  })
}

/**
 * Resolve the exact raw excerpt. Callers must also check the full reply digest
 * before opening the original or attaching a new reference.
 * @param {import('../src/types').Project | undefined | null} project
 * @param {unknown} value
 * @returns {import('../src/types').Worker['chat'][number] | undefined}
 */
export function resolveReplySource(project, value) {
  let evidence
  try {
    evidence = taskEvidence(value)
  } catch {
    return
  }
  if (evidence?.kind !== 'reply' || project?.id !== evidence.source.project) return
  const { source } = evidence

  // Forks can share item IDs. Check uniqueness within this exact worker,
  // including archived workers, before considering role or completion.
  const workers = project.workers?.filter((w) => w.id === source.worker)
  if (workers?.length !== 1) return
  const [worker] = workers
  const rows = worker.chat?.filter((row) => row.id === source.item)
  if (rows?.length !== 1) return
  const [reply] = rows
  if (
    reply.role !== 'agent' ||
    reply.completedReply !== true ||
    typeof reply.text !== 'string' ||
    planningReply(project, worker, reply)
  )
    return
  if (!matchesExcerpt(reply.text, evidence)) return
  return reply
}

// Use the same validated, escaped wire for client limits and dispatch.
/** @param {unknown} evidence */
export function evidenceWire(evidence) {
  return prepare(evidence).wire
}
