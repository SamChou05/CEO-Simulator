// Only compare levels we can order. A missing catalog or an unfamiliar
// higher tier must never let Codex pick an unrestricted default by omission.
const ranked = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
const workerEfforts = ['medium', 'high']

/**
 * @typedef {{model?: string, effort?: string}} TurnSettings
 * @typedef {{defaultModel?: string, online?: boolean, signedIn?: boolean, models?: {id: string, efforts?: string[], defaultEffort?: string}[]}} Catalog
 * @typedef {Catalog & {accounts?: (Catalog & {id: string})[]}} Catalogs
 * @typedef {TurnSettings & {effortPolicy?:string}} Defaults
 * @typedef {TurnSettings & {accountId?: string, lead?: boolean}} Owner
 */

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
  // Only inherit a project choice across accounts when that account offers it.
  const inherited = !other || catalog?.models?.some((m) => m.id === project.model) ? project.model : undefined
  const model = worker.model || inherited || catalog?.defaultModel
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
