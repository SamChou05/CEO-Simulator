import { useId } from 'react'
import { resolveTurnPlan } from '../server/turn-settings.mjs'
import type { Project, Snapshot } from './types'
import './role-effort-policy.css'

type Policy = NonNullable<Project['effortPolicy']>
type Props = {
  project: Project
  snapshot: Snapshot
  disabling: boolean
  change: (policy: Policy) => void
}

// Use the form's model and policy, never the last published nextSettings.
function NextTurns({ project, snapshot }: Pick<Props, 'project' | 'snapshot'>) {
  const rows = project.workers
    .filter((w) => !w.archived)
    .map((worker) => {
      const id = worker.accountId ?? 'default'
      const matches = snapshot.accounts?.filter((a) => a.id === id)
      const account =
        matches?.length === 1
          ? matches[0].name
          : id === 'default' && !snapshot.accounts?.length
            ? 'Default'
            : 'Unavailable account'
      return { worker, account, ...resolveTurnPlan(project, worker, snapshot) }
    })
  if (!rows.length) return null
  const held = rows.filter((row) => row.hold).length
  return (
    <details className="pref-effort-preview" open={!!held || rows.length <= 5}>
      <summary>
        Next turns ({rows.length})<span role="status">{held > 0 && ' · ' + held + ' would wait'}</span>
      </summary>
      <ul aria-label="Next turn settings">
        {rows.map(({ worker, account, settings, hold }) => (
          <li key={worker.id}>
            <div>
              <strong>
                <bdi>{worker.name}</bdi>
              </strong>
              {worker.lead && ' · Lead'}
              <small>
                <bdi>{account}</bdi> · <bdi>{settings.model || 'Model unknown'}</bdi>
              </small>
            </div>
            <span>{hold ? 'Would wait' : settings.effort}</span>
            {hold && <small className="pref-effort-hold">{hold}</small>}
          </li>
        ))}
      </ul>
    </details>
  )
}

export function RoleEffortPolicy({ project, snapshot, disabling, change }: Props) {
  const description = useId()
  const value = project.effortPolicy ?? 'off'
  return (
    <div className="pref-effort-policy">
      <label className="pref-row">
        <div>
          Role effort policy<small>Worker default</small>
        </div>
        <select
          aria-label="Role effort policy"
          aria-describedby={description}
          value={value}
          onChange={(event) => change(event.target.value as Policy)}
        >
          <option value="off">Off</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
        </select>
      </label>
      <p id={description}>
        {disabling
          ? 'Saving restores project and agent effort settings. Work waiting on this policy may start.'
          : value === 'off'
            ? 'Turn on to give the lead the highest supported effort and limit workers to Medium or High.'
            : 'The lead uses the highest effort their account and model support. Workers keep a supported Medium or High choice. Otherwise they use the worker default, then the other level if needed. This replaces project effort for future turns only. Agents wait if Relay cannot confirm a supported level.'}
      </p>
      {value !== 'off' && <NextTurns project={project} snapshot={snapshot} />}
    </div>
  )
}
