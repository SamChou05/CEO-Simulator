import { moduleIssue } from '../../server/agent-modules.mjs'
import { defaultLoginChanged, loginChange } from '../work/loginChange.mjs'
import { fixedClaudeSettings, resolveTurnSettings, roleModel } from '../../server/turn-settings.mjs'
import { accountPattern } from '../../server/accounts/routing.mjs'
import { validTitleFilter } from '../../server/completion-text.mjs'
import { ruleAccountsMatch } from '../../server/completion-address.mjs'
import * as firstRoles from '../../server/first-roles.mjs'

/**
 * @typedef {import('../types').Account} Account
 * @typedef {import('../types').Project} Project
 * @typedef {import('../types').Snapshot} Snapshot
 * @typedef {{ name: string, role: string, instructions: string, skin: number, lead: boolean,
 *   model: string, effort: string, isolated: boolean | null, modules?: import('../../server/agent-modules.mjs').AgentModules }} Role
 * @typedef {Role & { accountId?: string, provider?: Account['provider'], codexSettings?: Pick<Role, 'model' | 'effort' | 'isolated'> }} DraftRole
 * @typedef {{ from: number, to: number, note: string, titleContains?: string, includeResult: boolean, defer: boolean }} TemplateRule
 * @typedef {{ id: string, name: string, kind: 'role' | 'team', members: Role[], rules?: TemplateRule[] }} Preset
 */

/** @returns {Role} */
export function emptyRole(skin = 0) {
  return { name: '', role: '', instructions: '', skin, lead: false, model: '', effort: '', isolated: null }
}

const reviewer = { ...emptyRole(), ...firstRoles.reviewer }
const lead = { ...emptyRole(), ...firstRoles.lead }
const builder = { ...emptyRole(), ...firstRoles.builder }
const tester = {
  ...emptyRole(4),
  name: 'Echo',
  role: 'Write regression tests',
  instructions:
    'Reproduce the behavior with a focused test. Cover failure and boundary cases. Leave production code unchanged and report the commands and results.',
}

export const quickRoles = { reviewer, builder, tester }

/** @type {Preset[]} */
export const starters = [
  { id: 'reviewer', name: 'Independent reviewer', kind: 'role', members: [reviewer] },
  { id: 'tester', name: 'Test author', kind: 'role', members: [tester] },
  { id: 'lead', name: 'Delivery lead', kind: 'role', members: [lead] },
  {
    id: 'feature',
    name: 'Feature squad',
    kind: 'team',
    members: [{ ...lead }, { ...builder }, { ...tester }, { ...reviewer }],
    rules: [
      { from: 1, to: 2, note: 'Check test coverage for the change.', includeResult: false, defer: true },
      { from: 1, to: 3, note: 'Review the change for regressions.', includeResult: false, defer: true },
      { from: 3, to: 0, note: 'Include the review in the final checks.', includeResult: false, defer: true },
    ],
  },
  {
    id: 'trio',
    name: 'Build and review trio',
    kind: 'team',
    members: [{ ...lead }, { ...builder }, { ...reviewer }],
    rules: [
      {
        from: 1,
        to: 2,
        note: 'Check the change for regressions. Report any issues with file references.',
        includeResult: false,
        defer: true,
      },
    ],
  },
  {
    id: 'bug',
    name: 'Bug fix pair',
    kind: 'team',
    members: [
      { ...tester },
      {
        ...emptyRole(2),
        name: 'Finn',
        role: 'Diagnose and fix the bug',
        instructions:
          'Trace the reported failure to its cause. Make a focused fix, run the regression test and report any remaining risk.',
      },
    ],
  },
]

// Whitelist reusable settings. Never copy a worker ID, thread, checkout path or history.
/** @param {Project['workers'][number] | Role} source @param {boolean | null} isolated @returns {Role} */
export function roleFields(source, isolated) {
  const { name, role, instructions = '', skin, lead = false, model = '', effort = '' } = source
  return {
    name: name.trim(),
    role: role.trim(),
    instructions: instructions.trim(),
    ...(source.modules && { modules: structuredClone(source.modules) }),
    skin,
    lead,
    model: model.trim(),
    effort: effort.trim(),
    isolated,
  }
}

/** @param {Project} p @returns {Role[]} */
export function captureTeam(p) {
  return p.workers.filter((w) => !w.archived).map((w) => roleFields(w, p.demo ? null : !!w.cwd))
}

/** @param {TemplateRule} rule @returns {TemplateRule} */
export function ruleFields({ from, to, note, includeResult, defer, titleContains }) {
  return {
    from,
    to,
    note: note.trim(),
    includeResult,
    defer,
    ...(titleContains !== undefined && { titleContains: titleContains.trim() }),
  }
}

// Member slots travel with the template. Never infer them from a name, or
// retain the original runtime IDs when copying a team into a new project.
/** @param {Project} p @returns {TemplateRule[]} */
export function captureRules(p) {
  const active = p.workers.filter((w) => !w.archived)
  const slot = (/** @type {string} */ id) =>
    p.workers.filter((w) => w.id === id).length === 1 ? active.findIndex((w) => w.id === id) : -1
  return (p.completionRules ?? []).flatMap((rule) => {
    if (rule.paused) return []
    const from = slot(rule.from)
    const to = slot(rule.to)
    if (from < 0 || to < 0 || from === to) return []
    if (!ruleAccountsMatch(rule, active[from], active[to])) return []
    return [ruleFields({ ...rule, from, to })]
  })
}

/** @param {TemplateRule[]} rules @param {number} removed */
export function removeMemberRules(rules, removed) {
  const adjust = (/** @type {number} */ index) => (index > removed ? index - 1 : index)
  return rules
    .filter((r) => r.from !== removed && r.to !== removed)
    .map((r) => ({ ...r, from: adjust(r.from), to: adjust(r.to) }))
}

// A preview can be passed back to the library programmatically. Keep the
// selected accounts local to this batch, just as captureTeam does for workers.
/** @param {Preset} preset @returns {Preset} */
export function portablePreset(preset) {
  const { id, name, kind, members } = preset
  return {
    id,
    name,
    kind,
    members: members.map((m) => roleFields(m, m.isolated)),
    ...(preset.rules?.length && { rules: preset.rules.map(ruleFields) }),
  }
}

/** @param {string} text */
const key = (text) => text.trim().toLowerCase()

/** @param {string} base @param {(candidate: string) => boolean} taken */
function availableName(base, taken) {
  let candidate = base
  for (let n = 2; base && taken(candidate); n++) candidate = base + ' ' + n
  return candidate
}

/** @param {string} name @param {string[]} used */
export function uniqueName(name, used) {
  const taken = new Set(used.map(key))
  return availableName(name.trim(), (candidate) => taken.has(key(candidate)))
}

/** @param {Project['workers']} workers */
function activeNames(workers) {
  const active = workers.filter((w) => !w.archived)
  const names = new Set(active.map((w) => key(w.name)))
  const ids = new Set(active.map((w) => w.id))
  // The coordinator compares worker IDs exactly and names case-insensitively.
  return (/** @type {string} */ name) => names.has(key(name)) || ids.has(name.trim())
}

/** @param {Role[]} members @param {Project['workers']} workers @returns {Role[]} */
export function resolveNames(members, workers) {
  const conflicts = activeNames(workers)
  const used = new Set()
  // Reserve names that can stay as-is, including those later in the template.
  const reserved = new Set(members.map((m) => key(m.name)))
  return members.map((member) => {
    const base = member.name.trim()
    const name = availableName(
      base,
      (candidate) =>
        conflicts(candidate) ||
        used.has(key(candidate)) ||
        (candidate !== base && reserved.has(key(candidate))),
    )
    used.add(key(name))
    return { ...member, name }
  })
}

/** @typedef {{message: string, field?: 'name' | 'role'}} MemberIssue */
/** @param {Role[]} members @returns {(MemberIssue | undefined)[]} */
function memberIssues(members) {
  const names = new Set()
  let hasLead = false
  return members.map((m) => {
    if (typeof m?.name !== 'string' || !m.name.trim())
      return { message: 'Enter an agent name.', field: 'name' }
    if (names.has(key(m.name))) return { message: 'Use a different name for each agent.', field: 'name' }
    names.add(key(m.name))
    if (typeof m.role !== 'string' || !m.role.trim())
      return { message: 'Enter a role or purpose.', field: 'role' }
    if (m.modules !== undefined) {
      const issue = moduleIssue(m.modules)
      if (issue) return { message: issue }
    }
    if (!Number.isInteger(m.skin) || m.skin < 0 || m.skin >= 256) return { message: 'Choose an avatar.' }
    if (typeof m.instructions !== 'string' || typeof m.model !== 'string' || typeof m.effort !== 'string')
      return { message: 'Instructions, model and effort must be text.' }
    if (m.isolated !== null && typeof m.isolated !== 'boolean') return { message: 'Choose a checkout.' }
    if (typeof m.lead !== 'boolean' || (m.lead && hasLead))
      return { message: 'Choose at most one team lead.' }
    if (m.lead) hasLead = true
    return undefined
  })
}

/** @param {Preset} preset @param {Preset[]} library @returns {string} */
function presetHeaderIssue(preset, library) {
  if (typeof preset?.id !== 'string' || !preset.id.trim()) return 'Missing preset ID.'
  if (typeof preset.name !== 'string' || !preset.name.trim()) return 'Enter a preset name.'
  if (library.some((other) => other.id !== preset.id && key(other.name) === key(preset.name)))
    return 'This preset name is already in use.'
  if (preset.kind !== 'team' && preset.kind !== 'role') return 'Choose a role or team.'
  if (!Array.isArray(preset.members) || !preset.members.length) return 'Add at least one agent.'
  if (preset.kind === 'role' && preset.members.length !== 1) return 'A role preset needs exactly one agent.'
  if (preset.rules !== undefined) {
    if (!Array.isArray(preset.rules) || preset.kind !== 'team')
      return 'Only a team can include completion rules.'
    const used = new Set()
    for (const rule of preset.rules) {
      if (
        !rule ||
        ![rule.from, rule.to].every((n) => Number.isInteger(n) && n >= 0 && n < preset.members.length) ||
        rule.from === rule.to
      )
        return 'Choose two different agents in this team.'
      const route = rule.from + '/' + rule.to
      if (used.has(route)) return 'Use one rule per direction between two agents.'
      used.add(route)
      if (rule.titleContains !== undefined && !validTitleFilter(rule.titleContains))
        return 'Enter a phrase for each task title filter, up to 100 characters.'
      if (
        typeof rule.defer !== 'boolean' ||
        typeof rule.includeResult !== 'boolean' ||
        typeof rule.note !== 'string' ||
        !rule.note.isWellFormed() ||
        rule.note.length > 500
      )
        return 'Check each rule’s delivery settings and note.'
    }
  }
  return ''
}

/** @param {Preset} preset @param {Preset[]} library */
export function presetGuidance(preset, library) {
  const message = presetHeaderIssue(preset, library)
  if (message) return { message }
  const issues = memberIssues(preset.members)
  const index = issues.findIndex(Boolean)
  const issue = issues[index]
  if (!issue) return { message: '' }
  return {
    message: (preset.kind === 'team' ? 'Agent ' + (index + 1) + ' · ' : '') + issue.message,
    target: issue.field && { index, field: issue.field },
  }
}

/** @param {Preset} preset @param {Preset[]} library */
export function validatePreset(preset, library) {
  return presetGuidance(preset, library).message
}

/** @param {Snapshot} [snapshot] */
export function hasAccountPool(snapshot) {
  return !!snapshot?.accounts?.some((a) => a.id !== 'default')
}

// A removed account must stay unresolved across reconnects and retries.
// Only an explicit Default selection can map back to a single connection.
/** @param {DraftRole} member @param {Project} p @param {Snapshot} [snapshot] @returns {Account | undefined} */
export function roleAccount(member, p, snapshot) {
  const id = member.accountId
  if (p.demo || !snapshot || typeof id !== 'string' || !id.trim() || id !== id.trim()) return
  const accounts = snapshot.accounts ?? []
  if (!accounts.length && id === 'default' && !member.provider)
    return {
      id,
      name: 'Default',
      provider: 'codex',
      online: snapshot.online,
      signedIn: !!snapshot.signedIn,
      ...(snapshot.accountChanged && { accountChanged: true }),
      models: snapshot.models,
      defaultModel: snapshot.defaultModel,
    }
  const matches = accounts.filter((a) => a.id === id)
  if (matches.length === 1 && matches[0].provider === (member.provider ?? 'codex')) return matches[0]
}

// Offer one dedicated text connection to at most one new agent. Confirm
// its fixed request again on every snapshot and before creation.
/** @param {Account} account */
export function textSettings(account) {
  const first = account.models?.[0]
  if (!first?.id) return
  return fixedClaudeSettings({ model: first.id, effort: first.efforts?.[0] }, account)
}

/** @param {Account} account @param {DraftRole} member @param {Project} p @param {Snapshot} [snapshot] */
export function textProblem(account, member, p, snapshot) {
  if (member.modules) return 'This definition needs a Codex connection for its skills and tools.'
  if (member.lead) return 'Team leads need Codex.'
  if (p.effortPolicy && p.effortPolicy !== 'off') return 'Turn off the project effort policy to use Claude.'
  if (
    !accountPattern.test(account.id) ||
    account.id === 'default' ||
    account.id.startsWith('codex_') ||
    !textSettings(account)
  )
    return 'Verify the fixed Claude model and effort.'
  if (
    [p, ...(snapshot?.projects ?? [])].some((project) =>
      project.workers.some((w) => w.accountId === account.id),
    )
  )
    return 'This Claude connection already has an agent.'
}

/** @param {DraftRole} member @param {Project} p @param {Snapshot} [snapshot] */
export function roleSettings(member, p, snapshot) {
  const account = roleAccount(member, p, snapshot)
  if (p.demo || (!account && (member.accountId !== undefined || hasAccountPool(snapshot)))) return {}
  if (member.provider === 'claude') return (account && fixedClaudeSettings(member, account)) || {}
  return resolveTurnSettings(
    p,
    { ...member, model: member.model.trim(), effort: member.effort.trim() },
    account?.id === 'default' ? account : snapshot,
  )
}

// Model availability is specific to the destination account. A saved preset can
// outlive a model or be used offline, so apply these checks only at creation.
/** @param {DraftRole[]} members @param {Project} p @param {Snapshot} [snapshot] @returns {string[]} */
export function validateMembers(members, p, snapshot) {
  const conflicts = activeNames(p.workers)
  return memberIssues(members).map((issue, index) => {
    if (issue) return issue.message
    const member = members[index]
    if (conflicts(member.name)) return 'This agent name is already in use in this project.'
    if (p.demo) return ''
    const account = roleAccount(member, p, snapshot)
    if (member.accountId === undefined && !hasAccountPool(snapshot) && defaultLoginChanged(snapshot))
      return loginChange.label + '. ' + loginChange.help
    if (member.provider === 'claude' && !account) return 'Choose an available Claude connection.'
    if (member.accountId !== undefined || hasAccountPool(snapshot)) {
      if (!account) return 'Choose an available Codex account.'
      if (account.accountChanged) return account.name + ' · ' + loginChange.label + '. ' + loginChange.help
      if (!account.online) return 'Connect ' + account.name + ' before creating this agent.'
      if (!account.signedIn) return 'Sign in to ' + account.name + ' before creating this agent.'
    }
    if (account?.provider === 'claude') {
      const issue = textProblem(account, member, p, snapshot)
      if (issue) return issue
      if (members.some((other, i) => i !== index && other.accountId === account.id))
        return 'Choose a different Claude connection for each agent.'
      if (member.isolated !== false || !fixedClaudeSettings(member, account))
        return 'Select the Claude connection again to confirm its fixed settings.'
      return ''
    }
    const model = member.model.trim()
    const effort = member.effort.trim()
    const settings = roleSettings(member, p, snapshot)
    const selected = (account || snapshot)?.models?.find((m) => m.id === settings.model)
    if (model && !selected) {
      if (roleModel(p, member)) return 'Choose an available model or review the role default.'
      const accountDefault =
        account && account.id !== 'default' && !account.models?.some((m) => m.id === p.model)
      return accountDefault
        ? 'Choose an available model or use the account default.'
        : 'Choose an available model or use the project default.'
    }
    if (effort && !selected?.efforts?.includes(effort)) return 'Choose a supported effort or use the default.'
    return ''
  })
}

/**
 * @param {string} raw
 * @param {boolean} [unambiguous]
 * @returns {Preset[]}
 */
export function readPresets(raw, unambiguous = false) {
  let rows
  try {
    rows = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(rows)) return []
  const ids = new Set(starters.map((s) => s.id))
  const names = new Set(starters.map((s) => key(s.name)))
  // The library can still show the first recoverable copy. A direct jump
  // must never resolve an ambiguous name or ID by array order.
  if (unambiguous) {
    const seenIds = new Set()
    const seenNames = new Set()
    for (const item of rows) {
      const name = typeof item?.name === 'string' && key(item.name)
      if (name && seenNames.has(name)) names.add(name)
      if (seenIds.has(item?.id)) ids.add(item?.id)
      seenIds.add(item?.id)
      seenNames.add(name)
    }
  }
  /** @type {Preset[]} */
  const saved = []
  for (const row of rows) {
    if (validatePreset(row, []) || ids.has(row.id) || names.has(key(row.name))) continue
    const { id, name } = /** @type {Preset} */ (row)
    saved.push(portablePreset({ ...row, name: name.trim() }))
    ids.add(id)
    names.add(key(name))
  }
  return saved
}
