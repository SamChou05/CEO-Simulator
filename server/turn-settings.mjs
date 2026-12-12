/**
 * Resolve only the overrides Relay can send. Omitted fields stay under
 * Codex's control and must not be backfilled from later preferences.
 * @typedef {{model?: string, effort?: string}} TurnSettings
 * @typedef {{defaultModel?: string, models?: {id: string, efforts?: string[], defaultEffort?: string}[]}} Catalog
 * @param {TurnSettings} project
 * @param {TurnSettings & {accountId?: string}} worker
 * @param {Catalog & {accounts?: (Catalog & {id: string})[]}} [snapshot]
 * @returns {TurnSettings}
 */
export function resolveTurnSettings(project, worker, snapshot) {
  // Only inherit a project choice across accounts when that account offers it.
  // Preserve an explicit worker selection, even if a later refresh hides it.
  const other = worker.accountId && worker.accountId !== 'default'
  const catalog = other ? snapshot?.accounts?.find((a) => a.id === worker.accountId) : snapshot
  const inherited = !other || catalog?.models?.some((m) => m.id === project.model) ? project.model : undefined
  const model = worker.model || inherited || catalog?.defaultModel
  const selected = catalog?.models?.find((m) => m.id === model)
  const desired = worker.effort || project.effort
  const supported = !selected?.efforts?.length || selected.efforts.includes(desired || '')
  const effort = (supported && desired) || selected?.defaultEffort
  return { ...(model && { model }), ...(effort && { effort }) }
}
