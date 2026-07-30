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

export function ActionCommands({ action, className }: { action: ProjectAction; className: string }) {
  const { name, source, launch, steps } = action
  const direct = steps.length === 1 && steps[0].name === name && steps[0].command === launch
  return (
    <div className={className}>
      <div>
        <span>
          Launch {name} · {source}
        </span>
        <code>{launch}</code>
        {!direct ? (
          <small>Declared npm scripts follow. npm settings can change which hooks run.</small>
        ) : /\bnpm\b/.test(launch) ? (
          <small>Only the launch command is shown. Review npm scripts and hooks in this checkout.</small>
        ) : null}
      </div>
      {!direct &&
        steps.map((step, index) => (
          <div key={index}>
            <span>{step.name} · package.json</span>
            <code>{step.command}</code>
          </div>
        ))}
    </div>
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
