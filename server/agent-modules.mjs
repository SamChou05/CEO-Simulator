// Shared by the builder, portable files and the coordinator. Modules are
// declarative data. Nothing in a file resolves a path, command or credential.
/**
 * @typedef {{ name: string, version: number, instructions: string }} AgentSkill
 * @typedef {{ skills: AgentSkill[], tools: string[], sandbox: 'workspace-write' | 'read-only' | 'no-checkout' }} AgentModules
 */
export const optionalTools = {
  relay_lookup: 'Search project decisions and findings',
  relay_note: 'Publish findings to the project',
  relay_receipt: 'Look up message receipts',
}

/** @returns {AgentModules} */
export function defaultModules(detached = false) {
  return {
    skills: [],
    tools: Object.keys(optionalTools),
    sandbox: detached ? 'no-checkout' : 'workspace-write',
  }
}

/** @param {unknown} row @param {string[]} keys */
const exact = (row, keys) =>
  !!row &&
  typeof row === 'object' &&
  !Array.isArray(row) &&
  Object.keys(row).length === keys.length &&
  keys.every((key) => Object.hasOwn(row, key))

/** @param {AgentSkill} skill */
export function validSkill(skill) {
  return (
    exact(skill, ['name', 'version', 'instructions']) &&
    typeof skill.name === 'string' &&
    skill.name.trim() === skill.name &&
    skill.name.length > 0 &&
    skill.name.length <= 64 &&
    !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(skill.name) &&
    Number.isSafeInteger(skill.version) &&
    skill.version > 0 &&
    typeof skill.instructions === 'string' &&
    !!skill.instructions.trim() &&
    skill.instructions.length <= 8000 &&
    !skill.instructions.includes('\0')
  )
}

/** @param {AgentModules} value */
export function moduleIssue(value) {
  if (
    !exact(value, ['sandbox', 'skills', 'tools']) ||
    !['workspace-write', 'read-only', 'no-checkout'].includes(value.sandbox)
  )
    return 'Choose a valid Codex workspace.'
  if (
    !Array.isArray(value.tools) ||
    value.tools.some(
      (tool) =>
        typeof tool !== 'string' ||
        (!Object.hasOwn(optionalTools, tool) && !(value.sandbox === 'no-checkout' && tool === 'web_search')),
    ) ||
    new Set(value.tools).size !== value.tools.length
  )
    return 'Choose each optional Relay tool at most once. Unknown tools cannot be loaded.'
  if (!Array.isArray(value.skills) || value.skills.length > 12 || !value.skills.every(validSkill))
    return 'Choose up to 12 skills. Each needs a name, positive version and up to 8,000 characters of instructions.'
  if (new Set(value.skills.map((skill) => skill.name.toLowerCase())).size !== value.skills.length)
    return 'Choose only one version of each skill.'
  return ''
}

/** @param {{modules?:AgentModules}} worker @param {string} tool */
export function toolEnabled(worker, tool) {
  return !worker.modules || !Object.hasOwn(optionalTools, tool) || worker.modules.tools.includes(tool)
}

/** @param {{modules?:AgentModules, instructions?:string}} worker */
export function agentInstructions(worker) {
  if (!worker.modules) return worker.instructions
  return [
    worker.instructions,
    ...worker.modules.skills.map(
      (skill) => 'Skill · ' + skill.name + ' v' + skill.version + '\n' + skill.instructions,
    ),
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** @param {{modules?:AgentModules} | undefined} worker */
export function noCheckout(worker) {
  return worker?.modules?.sandbox === 'no-checkout'
}

/** @param {{modules?:AgentModules} | undefined} worker */
export function webSearch(worker) {
  return noCheckout(worker) && !!worker?.modules?.tools.includes('web_search')
}

export const readOnlyOptions = { sandbox: 'read-only', approvalPolicy: 'never' }

/** @param {{modules?:AgentModules}} worker */
export function sandboxOptions(worker) {
  return worker.modules?.sandbox === 'read-only' || noCheckout(worker) ? readOnlyOptions : {}
}

export function confirmSandbox(worker, response) {
  if (
    (worker.modules?.sandbox === 'read-only' || noCheckout(worker)) &&
    (response.sandbox?.type !== 'readOnly' ||
      response.sandbox.networkAccess !== false ||
      response.approvalPolicy !== 'never')
  )
    throw new Error('Codex did not confirm the pinned read-only sandbox. No turn was started.')
}

/** @param {AgentModules} [modules] @returns {AgentModules} */
export function withoutCheckout(modules = defaultModules()) {
  return { ...modules, sandbox: 'no-checkout' }
}
