import { isMap, isScalar, parseDocument, stringify } from 'yaml'
import { MAX_TRANSFER_BYTES } from './transfer.mjs'

/** @typedef {Pick<import('./presets.mjs').Role, 'name' | 'role' | 'instructions' | 'model' | 'effort'>} Definition */

// An explicit projection keeps connection IDs, permissions, checkout paths
// and conversation data out of files, even when passed a whole draft.
/** @param {Definition} draft */
export function agentYaml({ name, role, instructions, model, effort }) {
  return stringify(
    {
      name: name.trim(),
      role: role.trim(),
      model: model.trim(),
      effort: effort.trim(),
      instructions: instructions.trim().replace(/\r\n?/g, '\n'),
    },
    { lineWidth: 0 },
  )
}

/** @param {string} text @returns {Definition} */
export function readAgentYaml(text) {
  if (text.length > MAX_TRANSFER_BYTES || new TextEncoder().encode(text).length > MAX_TRANSFER_BYTES)
    throw new Error('An agent file cannot exceed 512 KiB.')
  const doc = parseDocument(text, { resolveKnownTags: false, prettyErrors: false })
  const issue = doc.errors[0] ?? doc.warnings[0]
  if (issue) throw new Error(issue.message)
  if (!isMap(doc.contents) || doc.contents.tag || doc.contents.anchor)
    throw new Error('Use a single YAML mapping with a name and role.')
  const fields = { name: '', role: '', model: '', effort: '', instructions: '' }
  // Read only plain string scalars. Never resolve aliases or merge keys.
  for (const { key, value } of doc.contents.items) {
    if (
      !isScalar(key) ||
      key.tag ||
      key.anchor ||
      typeof key.value !== 'string' ||
      !Object.hasOwn(fields, key.value)
    )
      throw new Error('Only name, role, model, effort and instructions are supported.')
    if (!isScalar(value) || value.tag || value.anchor || typeof value.value !== 'string')
      throw new Error('Use text for “' + key.value + '”. Quote numbers and booleans.')
    const raw = value.value
    if (key.value !== 'instructions' && /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(raw))
      throw new Error('Use one line for “' + key.value + '”.')
    fields[key.value] = raw.trim().replace(/\r\n?/g, '\n')
  }
  if (!fields.name || !fields.role) throw new Error('Enter a name and role.')
  return fields
}
