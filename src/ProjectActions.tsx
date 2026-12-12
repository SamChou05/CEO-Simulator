const purposes = {
  check: 'Checks',
  dev: 'Development',
  setup: 'Setup',
  cleanup: 'Cleanup',
}

export type ProjectAction = {
  source: string
  name: string
  launch: string
  steps: { name: string; command: string }[]
  fingerprint: string
  purpose?: keyof typeof purposes
  description?: string
}

function options(actions: ProjectAction[]) {
  return actions.map((a) => (
    <option key={a.fingerprint} value={a.fingerprint}>
      {a.name} · {a.source}
    </option>
  ))
}

// Only group explicitly declared actions. Do not infer trust or check
// suitability from the name of a legacy string command or npm script.
export function ActionOptions({ actions }: { actions: ProjectAction[] }) {
  if (!actions.some((a) => a.purpose)) return options(actions)
  const other = actions.filter((a) => !a.purpose)
  return (
    <>
      {Object.entries(purposes).map(([purpose, label]) => {
        const matches = actions.filter((a) => a.purpose === purpose)
        return matches.length ? (
          <optgroup key={purpose} label={label + ' · relay.json'}>
            {options(matches)}
          </optgroup>
        ) : null
      })}
      {other.length > 0 && <optgroup label="Other scripts">{options(other)}</optgroup>}
    </>
  )
}

export function ActionPurpose({ action }: { action: ProjectAction }) {
  if (!action.purpose) return null
  return (
    <small>
      <strong>{purposes[action.purpose]} · relay.json</strong>
      {action.description && (
        <>
          {' '}
          — <bdi>{action.description}</bdi>
        </>
      )}
    </small>
  )
}
