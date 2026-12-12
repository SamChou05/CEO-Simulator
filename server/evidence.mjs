// Shared with the task editor. Keep this module independent of the Node transport.
/** @typedef {{project: string, worker: string, item: string, start: number, end: number, digest: string}} ReplySource */
/** @typedef {{kind: 'reply', text: string, edited: false, source: ReplySource}} ReplyEvidence */
/** @typedef {{kind: 'github' | 'files' | 'terminal' | 'review', text: string, edited: boolean} | ReplyEvidence} TaskEvidence */
/** @typedef {Record<string, {kind: 'application' | 'untrusted', value: string}>} ContextEntries */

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

/** @param {unknown} value @param {string} text @returns {ReplySource} */
function replySource(value, text) {
  const data = record(value)
  const project = field(data, 'project')
  const worker = field(data, 'worker')
  const item = field(data, 'item')
  const start = field(data, 'start')
  const end = field(data, 'end')
  const digest = field(data, 'digest')
  if (
    !validId(project) ||
    !validId(worker) ||
    !validId(item) ||
    !Number.isSafeInteger(start) ||
    start < 0 ||
    !Number.isSafeInteger(end) ||
    end - start !== text.length ||
    typeof digest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(digest)
  )
    throw new Error(invalid)
  return { project, worker, item, start, end, digest }
}

// Keep review signatures independent of key order, including after a restart.
/** @param {ReplySource | undefined} source */
export function replySourceTuple(source) {
  if (!source) return []
  return [source.project, source.worker, source.item, source.start, source.end, source.digest]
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
    (kind !== 'github' && kind !== 'files' && kind !== 'terminal' && kind !== 'review' && kind !== 'reply') ||
    (kind === 'reply' && edited !== false) ||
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
      : { kind, text, edited }
  // Reply provenance stays local. Only the reviewed excerpt travels.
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
  const { source, text } = evidence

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
  const { start, end } = source
  if (
    end > reply.text.length ||
    splitsPair(reply.text, start) ||
    splitsPair(reply.text, end) ||
    reply.text.slice(start, end) !== text
  )
    return
  return reply
}

/**
 * Revalidate at dispatch, including after a restart. No peer delivery or
 * acknowledgement is associated with this assignment's reference.
 * @param {unknown} evidence
 * @returns {ContextEntries}
 */
export function evidenceEntries(evidence) {
  if (evidence === undefined || evidence === null) return {}
  return contextEntries(prepare(evidence).wire, 'untrusted', 'relayEvidence')
}

/**
 * Codex truncates the middle of individual context entries above 4 KB.
 * @param {string} text
 * @param {'application' | 'untrusted'} [kind]
 * @param {'relay' | 'relayDeferred' | 'relayEvidence'} [prefix]
 */
export function contextEntries(
  text,
  kind = 'application',
  prefix = kind === 'untrusted' ? 'relayDeferred' : 'relay',
) {
  const application = kind === 'application' && prefix === 'relay'
  const reference = kind === 'untrusted' && (prefix === 'relayDeferred' || prefix === 'relayEvidence')
  if (typeof text !== 'string' || (!application && !reference))
    throw new Error('Invalid Relay context channel.')

  const buffer = new Uint8Array(3600)
  /** @type {ContextEntries} */
  const entries = {}
  let offset = 0
  let index = 0
  do {
    // encodeInto counts consumed UTF-16 units without splitting a Unicode scalar.
    const { read } = encoder.encodeInto(text.slice(offset, offset + buffer.length), buffer)
    const key = application && !index ? prefix : prefix + String(index).padStart(application ? 5 : 3, '0')
    entries[key] = { kind, value: text.slice(offset, offset + read) }
    offset += read
    index++
  } while (offset < text.length)
  return entries
}
