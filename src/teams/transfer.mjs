import { ruleFields, uniqueName, validatePreset } from './presets.mjs'

/** @typedef {import('./presets.mjs').Preset} Preset */

export const MAX_TRANSFER_BYTES = 512 * 1024
const format = 'relay.team-preset'
// Roles and teams with pinned modules use v3. Preserve legacy v1 and v2 files.
const ruleKeys = ['from', 'to', 'note', 'includeResult', 'defer']
// Older readers reject unknown fields instead of silently losing a restriction.
const filterKeys = [...ruleKeys, 'titleContains']
const envelopeFields = ['format', 'version', 'preset']
const presetFields = ['kind', 'name', 'members']
const roleFields = ['name', 'role', 'instructions', 'skin', 'lead', 'model', 'effort', 'isolated']

/** @param {string} raw */
function tooLarge(raw) {
  return raw.length > MAX_TRANSFER_BYTES || new TextEncoder().encode(raw).length > MAX_TRANSFER_BYTES
}

/** @param {string} value @param {string} label */
function singleLine(value, label) {
  if (/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(value))
    throw new Error(label + ' must be a single line without control characters.')
  return value.trim()
}

/** @param {unknown} value @param {string[]} keys @param {string} label */
function exactFields(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(label + ' must be an object.')
  if (Object.keys(value).some((key) => !keys.includes(key)))
    throw new Error(label + ' contains an unknown field. Extra settings and permissions are not supported.')
  const missing = keys.find((key) => !Object.hasOwn(value, key))
  if (missing) throw new Error(label + ' is missing the “' + missing + '” field.')
}

// JSON.parse keeps only the last value for a repeated key. Once the exact schema
// is known, every extra colon outside strings reveals a shadowed key.
/** @param {string} raw @param {number} members @param {import('./presets.mjs').TemplateRule[]} rules */
function checkDuplicates(raw, members, rules, nested) {
  let quoted = false
  let keys = 0
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '"') quoted = !quoted
    else if (quoted && raw[i] === '\\') i++
    else if (!quoted && raw[i] === ':') keys++
  }
  const added = rules.length
    ? 1 + rules.length * ruleKeys.length + rules.filter((r) => r.titleContains !== undefined).length
    : 0
  if (keys !== envelopeFields.length + presetFields.length + members * roleFields.length + added + nested)
    throw new Error('Duplicate JSON fields are not allowed.')
}

// Build a fresh document from portable settings only. Keep the same normalization
// as browser storage so the reviewed values match what will be saved.
/** @param {Preset} preset @param {boolean} incoming */
function portable(preset, incoming, modular = false) {
  if (!Array.isArray(preset?.members) || !preset.members.length || preset.members.length > 100)
    throw new Error('A preset must contain between 1 and 100 agents.')
  for (const [index, member] of preset.members.entries()) {
    const label = 'Agent ' + (index + 1)
    if (incoming)
      exactFields(member, modular && member?.modules ? [...roleFields, 'modules'] : roleFields, label)
    if (typeof member?.lead !== 'boolean') throw new Error(label + ' needs a true or false lead setting.')
    if (member.isolated !== null && typeof member.isolated !== 'boolean')
      throw new Error(label + ' needs a true, false or null isolated setting.')
  }
  const issue = validatePreset(preset, [])
  if (issue) throw new Error(issue)
  if (incoming)
    preset.rules?.forEach((r, i) =>
      exactFields(r, r.titleContains !== undefined ? filterKeys : ruleKeys, 'Completion rule ' + (i + 1)),
    )
  return {
    kind: preset.kind,
    name: singleLine(preset.name, 'The preset name'),
    members: preset.members.map((member) => ({
      name: singleLine(member.name, 'The agent name'),
      role: singleLine(member.role, 'The role'),
      instructions: member.instructions.trim(),
      ...(member.modules && { modules: structuredClone(member.modules) }),
      skin: member.skin,
      lead: member.lead,
      model: singleLine(member.model, 'The model'),
      effort: singleLine(member.effort, 'The reasoning effort'),
      isolated: member.isolated,
    })),
    ...(preset.rules?.length && { rules: preset.rules.map(ruleFields) }),
  }
}

/** @param {Preset} preset */
export function exportPreset(preset) {
  const copy = portable(preset, false)
  const document = {
    format,
    version: copy.members.some((member) => member.modules) ? 3 : preset.rules?.length ? 2 : 1,
    preset: copy,
  }
  const pretty = JSON.stringify(document, null, 2) + '\n'
  if (!tooLarge(pretty)) return pretty
  // A compact file at the byte limit still needs to round-trip.
  const compact = JSON.stringify(document)
  if (tooLarge(compact)) throw new Error('A preset file cannot exceed 512 KiB.')
  return compact
}

/**
 * Prepare an unsaved copy with a fresh caller-provided ID. Pass the entire
 * destination library, including starters, for collision-free naming.
 * @param {string} raw
 * @param {Preset[]} library
 * @param {string} id
 * @returns {{preset: Preset, originalName: string}}
 */
export function importPreset(raw, library, id) {
  if (typeof raw !== 'string' || !raw) throw new Error('Choose a nonempty preset JSON file.')
  if (tooLarge(raw)) throw new Error('A preset file cannot exceed 512 KiB.')
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    throw new Error('Invalid JSON. Choose a file exported from Roles & teams.')
  }
  exactFields(data, envelopeFields, 'The file')
  if (data.format !== format) throw new Error('This file is not a Relay team preset.')
  if (![1, 2, 3].includes(data.version))
    throw new Error('Unsupported preset version. Choose a version 1, 2 or 3 file.')
  const source = data.preset
  const modular = data.version === 3
  const withRules = data.version === 2 || (modular && source?.rules !== undefined)
  exactFields(source, withRules ? [...presetFields, 'rules'] : presetFields, 'The preset')
  if (withRules && (!Array.isArray(source.rules) || !source.rules.length))
    throw new Error('A version 2 team needs completion rules.')
  const copy = portable({ ...source, id }, true, modular)
  // One modules key, three fields and three keys for each embedded skill.
  const nested = copy.members.reduce(
    (count, member) => count + (member.modules ? 4 + 3 * member.modules.skills.length : 0),
    0,
  )
  if (modular && !nested) throw new Error('A version 3 preset needs modules.')
  checkDuplicates(raw, copy.members.length, copy.rules ?? [], nested)
  if (library.some((item) => item.id === id)) throw new Error('The new preset ID is already in use.')
  const name = uniqueName(
    copy.name,
    library.map((item) => item.name),
  )
  return { preset: { ...copy, id, name }, originalName: copy.name }
}
