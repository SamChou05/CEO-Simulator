import { isAlias, isMap, isScalar, parseDocument, stringify, visit } from 'yaml'
import { defaultModules, moduleIssue } from '../../server/agent-modules.mjs'
import { MAX_TRANSFER_BYTES } from './transfer.mjs'

/** @typedef {Pick<import('./presets.mjs').Role, 'name' | 'role' | 'instructions' | 'model' | 'effort' | 'modules'>} Definition */

// Do not export account, checkout, team grants, chat or provider identifiers.
/** @param {Definition} draft */
export function agentYaml({ name, role, instructions, model, effort, modules }) {
  return stringify(
    {
      schema: 1,
      harness: 'codex',
      name: name.trim(),
      role: role.trim(),
      model: model.trim(),
      effort: effort.trim(),
      instructions: instructions.trim().replace(/\r\n?/g, '\n'),
      ...(modules && { sandbox: modules.sandbox, tools: modules.tools, skills: modules.skills }),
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
  if (!isMap(doc.contents)) throw new Error('Use a single YAML mapping with a name and role.')
  visit(doc, (_, node, path) => {
    if (path.length > 7 || isAlias(node) || node?.tag || node?.anchor)
      throw new Error('Use plain values without tags, anchors or aliases.')
    if (isMap(node) && node.items.some(({ key }) => !isScalar(key) || typeof key.value !== 'string'))
      throw new Error('Use text field names.')
  })
  const source = doc.toJS({ maxAliasCount: 0 })
  const fields = { name: '', role: '', model: '', effort: '', instructions: '' }
  const parts = ['skills', 'tools', 'sandbox']
  for (const [key, raw] of Object.entries(source)) {
    if ((key === 'schema' && raw === 1) || (key === 'harness' && raw === 'codex') || parts.includes(key))
      continue
    if (!Object.hasOwn(fields, key))
      throw new Error('Unknown agent field, schema or harness. Use Relay schema 1 and Codex.')
    if (typeof raw !== 'string') throw new Error('Use text for “' + key + '”. Quote numbers and booleans.')
    if (key !== 'instructions' && /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(raw))
      throw new Error('Use one line for “' + key + '”.')
    fields[key] = raw.trim().replace(/\r\n?/g, '\n')
  }
  if (!fields.name || !fields.role) throw new Error('Enter a name and role.')
  // Old flat files still work. Pin the actual skill bodies, so another
  // browser never needs to search its library by a potentially ambiguous name.
  if (!parts.some((key) => Object.hasOwn(source, key))) return fields
  const modules = defaultModules()
  for (const key of parts) if (Object.hasOwn(source, key)) modules[key] = source[key]
  const error = moduleIssue(modules)
  if (error) throw new Error(error)
  return { ...fields, modules }
}
