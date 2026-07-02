/**
 * Resolve only the overrides Relay can send. Omitted fields stay under
 * Codex's control and must not be backfilled from later preferences.
 * @typedef {{model?: string, effort?: string}} TurnSettings
 * @param {TurnSettings} project
 * @param {TurnSettings} worker
 * @param {{defaultModel?: string, models?: {id: string, efforts?: string[], defaultEffort?: string}[]}} [snapshot]
 * @returns {TurnSettings}
 */
export function resolveTurnSettings(project, worker, snapshot) {
  const model = worker.model || project.model || snapshot?.defaultModel
  const selected = snapshot?.models?.find((m) => m.id === model)
  const desired = worker.effort || project.effort
  const supported = !selected?.efforts?.length || selected.efforts.includes(desired || '')
  const effort = (supported && desired) || selected?.defaultEffort
  return { ...(model && { model }), ...(effort && { effort }) }
}
