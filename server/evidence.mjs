// Shared with the task editor. Keep this module independent of the Node transport.
/** @typedef {{kind: 'github' | 'files' | 'terminal', text: string, edited: boolean}} TaskEvidence */
/** @typedef {Record<string, {kind: 'application' | 'untrusted', value: string}>} ContextEntries */

const encoder = new TextEncoder()
const limit = 96 * 1024
const invalid = 'Invalid task reference. Review or remove the attached evidence.'
const oversized = 'Task evidence exceeds 96 KiB after encoding. Shorten or remove the reference.'

/** @param {unknown} value */
function prepare(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw new Error(invalid)

  // Only copy own data fields. Never serialize provider metadata, getters or
  // caller-supplied IDs, keys or toJSON methods into the model context.
  const kind = Object.getOwnPropertyDescriptor(value, 'kind')?.value
  const text = Object.getOwnPropertyDescriptor(value, 'text')?.value
  const edited = Object.getOwnPropertyDescriptor(value, 'edited')?.value
  if (
    (kind !== 'github' && kind !== 'files' && kind !== 'terminal') ||
    typeof text !== 'string' ||
    typeof edited !== 'boolean'
  )
    throw new Error(invalid)
  if (text.length > limit) throw new Error(oversized)
  if (!text.trim()) throw new Error(invalid)

  /** @type {TaskEvidence} */
  const evidence = { kind, text, edited }
  // Codex wraps each chunk in external tags. Escape after JSON encoding so
  // decoding restores the exact selection, including literal backslashes.
  const wire = JSON.stringify([{ id: 'E1', ...evidence }])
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
