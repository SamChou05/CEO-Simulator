import { accountPattern } from './accounts/routing.mjs'
import { isClaudeModel } from './providers/claude/stream.mjs'

// Only compare levels we can order. A missing catalog or an unfamiliar
// higher tier must never let Codex pick an unrestricted default by omission.
const ranked = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
const workerEfforts = ['medium', 'high']

/**
 * @typedef {{model?: string, effort?: string}} TurnSettings
 * @typedef {{provider?: string, accountId?: string, defaultModel?: string, online?: boolean, signedIn?: boolean, models?: {id: string, efforts?: string[], defaultEffort?: string}[]}} Catalog
 * @typedef {Catalog & {accounts?: (Catalog & {id: string})[]}} Catalogs
 * @typedef {TurnSettings & {effortPolicy?:string, leadModel?:string, workerModel?:string}} Defaults
 * @typedef {TurnSettings & {provider?: string, accountId?: string, lead?: boolean, receiveDelegation?: boolean}} Owner
 */

/** @param {Defaults} project @param {{lead?:boolean,provider?:string}} worker */
export function roleModel(project, worker) {
  if (worker.provider === 'claude') return
  if (project.effortPolicy && project.effortPolicy !== 'off')
    return worker.lead === true ? project.leadModel : project.workerModel
}

// The catalog here already belongs to this agent. Only the generic project
// model can fall back to a secondary account's default.
/** @param {Defaults} project @param {Owner} worker @param {Catalog} [catalog] */
export function modelForAccount(project, worker, catalog) {
  if (worker.provider === 'claude' || catalog?.provider === 'claude') return worker.model
  const selected = worker.model || roleModel(project, worker)
  if (selected) return selected
  const other = worker.accountId && worker.accountId !== 'default'
  if (project.model && (!other || catalog?.models?.some((m) => m.id === project.model))) return project.model
  return catalog?.defaultModel
}

// Offer models from any connected account. A choice never changes the
// account used to validate or dispatch a particular agent.
/** @param {Catalogs} snapshot */
export function roleModelChoices(snapshot) {
  const catalogs = snapshot.accounts?.length ? snapshot.accounts : [snapshot]
  return [
    ...new Set(
      catalogs
        .filter((c) => c.provider !== 'claude' && c.online !== false && c.signedIn !== false)
        .flatMap((c) => c.models?.map((m) => m.id) ?? []),
    ),
  ]
}

// A text-only connection advertises its single fixed request, never
// alternative models or a default that can fill in omitted worker fields.
/** @param {Owner} worker @param {Catalog} catalog */
export function fixedClaudeSettings(worker, catalog) {
  const { model, effort } = worker
  const models = catalog.models
  const only = Array.isArray(models) && models.length === 1 ? models[0] : undefined
  if (
    isClaudeModel(model) &&
    effort &&
    workerEfforts.includes(effort) &&
    only?.id === model &&
    Array.isArray(only?.efforts) &&
    only.efforts.length === 1 &&
    only.efforts[0] === effort
  )
    return { model, effort }
}

/**
 * Resolve both the next-turn projection and the final dispatch. An enabled
 * policy requires an explicit supported level, even on a resumed thread.
 * @param {Defaults} project
 * @param {Owner} worker
 * @param {Catalogs} [snapshot]
 * @returns {{settings:TurnSettings, hold?:string}}
 */
export function resolveTurnPlan(project, worker, snapshot) {
  const policy = project.effortPolicy
  const managed = !!policy && policy !== 'off'
  if (
    managed &&
    worker.accountId !== undefined &&
    (typeof worker.accountId !== 'string' || !worker.accountId.trim())
  )
    return { settings: {}, hold: 'Choose an available account to confirm its reasoning levels.' }
  const other = worker.accountId && worker.accountId !== 'default'
  const scoped = other || (managed && snapshot?.accounts?.length)
  const profiles = scoped
    ? snapshot?.accounts?.filter((a) => a.id === (worker.accountId || 'default'))
    : undefined
  const catalog = scoped ? profiles?.[0] : snapshot
  if (worker.provider === 'claude' || catalog?.provider === 'claude' || snapshot?.provider === 'claude') {
    if (managed) return { settings: {}, hold: 'Claude requires the project effort policy to be off.' }
    const selected = profiles ? catalog : snapshot?.accountId === worker.accountId ? snapshot : undefined
    if (
      worker.provider === 'claude' &&
      other &&
      typeof worker.accountId === 'string' &&
      accountPattern.test(worker.accountId) &&
      worker.lead === false &&
      worker.receiveDelegation === false &&
      selected?.provider === 'claude' &&
      (!profiles || profiles.length === 1) &&
      selected.online !== false &&
      selected.signedIn !== false
    ) {
      const fixed = fixedClaudeSettings(worker, selected)
      if (fixed) return { settings: fixed }
    }
    return { settings: {}, hold: 'Verify this agent’s Claude account and fixed model and effort.' }
  }
  const model = modelForAccount(project, worker, catalog)
  const settings = model ? { model } : {}
  const selected = catalog?.models?.find((m) => m.id === model)
  if (!managed) {
    // Legacy projects preserve explicit overrides when the catalog disappears.
    const desired = worker.effort || project.effort
    const supported = !selected?.efforts?.length || selected.efforts.includes(desired || '')
    const effort = (supported && desired) || selected?.defaultEffort
    return { settings: effort ? { ...settings, effort } : settings }
  }

  if (!workerEfforts.includes(policy))
    return { settings, hold: 'Review the reasoning policy in project settings.' }
  if (
    !catalog ||
    (scoped && profiles?.length !== 1) ||
    catalog.online === false ||
    catalog.signedIn === false
  )
    return { settings, hold: 'Reconnect this account to confirm its reasoning levels.' }
  if (!selected && !worker.model && roleModel(project, worker))
    return {
      settings,
      hold: 'This account can’t confirm the role model. Refresh the account, change the role default or set an agent model.',
    }
  const levels = selected?.efforts
  if (
    !model ||
    catalog.models?.filter((m) => m.id === model).length !== 1 ||
    !Array.isArray(levels) ||
    !levels.length
  )
    return { settings, hold: 'Choose a model with known reasoning levels or refresh the account.' }

  const effort =
    worker.lead === true
      ? ranked.findLast((level) => levels.includes(level))
      : [worker.effort, policy, ...workerEfforts].find(
          (level) => level && workerEfforts.includes(level) && levels.includes(level),
        )
  if (!effort)
    return {
      settings,
      hold:
        worker.lead === true
          ? 'Choose a model with a supported reasoning level for the lead.'
          : 'Choose a model supporting Medium or High, or change the project reasoning policy.',
    }
  return { settings: { model, effort } }
}

/** @param {Defaults} project @param {Owner} worker @param {Catalogs} [snapshot] */
export function resolveTurnSettings(project, worker, snapshot) {
  return resolveTurnPlan(project, worker, snapshot).settings
}

// Keep historical fingerprints for projects that have no policy. Changing
// a ceiling can affect future delegation even if today's model stays put.
export function turnAuthority(project, worker, snapshot) {
  const plan = resolveTurnPlan(project, worker, snapshot)
  return project.effortPolicy && project.effortPolicy !== 'off'
    ? [project.effortPolicy, plan.settings, plan.hold]
    : plan.settings
}
