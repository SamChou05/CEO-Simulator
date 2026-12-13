import { defaultLoginChanged, loginChange } from '../work/loginChange.mjs'
import { resolveTurnSettings, roleModel } from '../../server/turn-settings.mjs'

/**
 * @typedef {import('../types').Account} Account
 * @typedef {import('../types').Project} Project
 * @typedef {import('../types').Snapshot} Snapshot
 * @typedef {{ name: string, role: string, instructions: string, skin: number, lead: boolean,
 *   model: string, effort: string, isolated: boolean | null }} Role
 * @typedef {Role & { accountId?: string }} DraftRole
 * @typedef {{ id: string, name: string, kind: 'role' | 'team', members: Role[] }} Preset
 */

/** @returns {Role} */
export function emptyRole(skin = 0) {
  return { name: '', role: '', instructions: '', skin, lead: false, model: '', effort: '', isolated: null }
}

const reviewer = {
  ...emptyRole(3),
  name: 'Scout',
  role: 'Review changes for regressions',
  instructions:
    'Inspect the diff and related tests without editing files. Report findings in order of impact with file references, reproduction steps and missing coverage.',
}
const tester = {
  ...emptyRole(4),
  name: 'Echo',
  role: 'Write regression tests',
  instructions:
    'Reproduce the behavior with a focused test. Cover failure and boundary cases. Leave production code unchanged and report the commands and results.',
}
const lead = {
  ...emptyRole(0),
  name: 'Luna',
  role: 'Plan and coordinate delivery',
  lead: true,
  instructions:
    'Agree on acceptance criteria, divide ownership by file and flag dependencies. Coordinate existing teammates and verify their results before reporting completion.',
}

/** @type {Preset[]} */
export const starters = [
  { id: 'reviewer', name: 'Independent reviewer', kind: 'role', members: [reviewer] },
  { id: 'tester', name: 'Test author', kind: 'role', members: [tester] },
  { id: 'lead', name: 'Delivery lead', kind: 'role', members: [lead] },
  {
    id: 'feature',
    name: 'Feature squad',
    kind: 'team',
    members: [
      { ...lead },
      {
        ...emptyRole(1),
        name: 'Rio',
        role: 'Implement the feature',
        instructions:
          'Follow project conventions and stay within the agreed scope. Share changed files, interface changes and verification steps with the team.',
      },
      { ...tester },
      { ...reviewer },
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

// A preview can be passed back to the library programmatically. Keep the
// selected accounts local to this batch, just as captureTeam does for workers.
/** @param {Preset} preset @returns {Preset} */
export function portablePreset(preset) {
  const { id, name, kind, members } = preset
  return { id, name, kind, members: members.map((m) => roleFields(m, m.isolated)) }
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

/** @param {Role[]} members */
function memberIssues(members) {
  const names = new Set()
  let hasLead = false
  return members.map((m) => {
    if (typeof m?.name !== 'string' || !m.name.trim()) return 'Enter an agent name.'
    if (names.has(key(m.name))) return 'Use a different name for each agent.'
    names.add(key(m.name))
    if (typeof m.role !== 'string' || !m.role.trim()) return 'Enter a role or purpose.'
    if (!Number.isInteger(m.skin) || m.skin < 0 || m.skin >= 256) return 'Choose an avatar.'
    if (typeof m.instructions !== 'string' || typeof m.model !== 'string' || typeof m.effort !== 'string')
      return 'Instructions, model and effort must be text.'
    if (m.isolated !== null && typeof m.isolated !== 'boolean') return 'Choose a checkout.'
    if (typeof m.lead !== 'boolean' || (m.lead && hasLead)) return 'Choose at most one team lead.'
    if (m.lead) hasLead = true
    return ''
  })
}

/** @param {Preset} preset @param {Preset[]} library @returns {string} */
export function validatePreset(preset, library) {
  if (typeof preset?.id !== 'string' || !preset.id.trim()) return 'Missing preset ID.'
  if (typeof preset.name !== 'string' || !preset.name.trim()) return 'Enter a preset name.'
  if (library.some((other) => other.id !== preset.id && key(other.name) === key(preset.name)))
    return 'This preset name is already in use.'
  if (preset.kind !== 'team' && preset.kind !== 'role') return 'Choose a role or team.'
  if (!Array.isArray(preset.members) || !preset.members.length) return 'Add at least one agent.'
  if (preset.kind === 'role' && preset.members.length !== 1) return 'A role preset needs exactly one agent.'
  const issues = memberIssues(preset.members)
  const index = issues.findIndex(Boolean)
  if (index < 0) return ''
  return (preset.kind === 'team' ? 'Agent ' + (index + 1) + ' · ' : '') + issues[index]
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
  if (!accounts.length && id === 'default')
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
  if (matches.length === 1 && matches[0].provider === 'codex') return matches[0]
}

/** @param {DraftRole} member @param {Project} p @param {Snapshot} [snapshot] */
export function roleSettings(member, p, snapshot) {
  const account = roleAccount(member, p, snapshot)
  if (p.demo || (!account && (member.accountId !== undefined || hasAccountPool(snapshot)))) return {}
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
    if (issue) return issue
    const member = members[index]
    if (conflicts(member.name)) return 'This agent name is already in use in this project.'
    if (p.demo) return ''
    const account = roleAccount(member, p, snapshot)
    if (member.accountId === undefined && !hasAccountPool(snapshot) && defaultLoginChanged(snapshot))
      return loginChange.label + '. ' + loginChange.help
    if (member.accountId !== undefined || hasAccountPool(snapshot)) {
      if (!account) return 'Choose an available Codex account.'
      if (account.accountChanged) return account.name + ' · ' + loginChange.label + '. ' + loginChange.help
      if (!account.online) return 'Connect ' + account.name + ' before creating this agent.'
      if (!account.signedIn) return 'Sign in to ' + account.name + ' before creating this agent.'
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

/** @param {string} raw @returns {Preset[]} */
export function readPresets(raw) {
  let rows
  try {
    rows = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(rows)) return []
  const ids = new Set(starters.map((s) => s.id))
  const names = new Set(starters.map((s) => key(s.name)))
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
