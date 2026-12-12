import { useMemo } from 'react'
import { downstreamLabel, downstreamSummary, rankedDecisions } from '../attention/decisions.mjs'
import { by } from '../model'
import type { Issue, Task } from '../types'
import { usePanel } from './context'
import { TaskRow } from './TaskRows'

export function DecisionImpact({ issue, task }: { issue: Issue; task?: Task }) {
  const { p } = usePanel()
  // The current snapshot cannot reconstruct a resolved request's historical dependencies.
  const decision = useMemo(
    () => (issue.closed ? undefined : rankedDecisions([{ ...p, issues: [issue] }])[0]),
    [p, issue],
  )
  const affected = decision?.affected ?? (task ? [task] : [])
  const impact = decision?.impact ?? []
  // Exchange review already lists the assignments interrupted by stopping.
  const direct = issue.kind === 'exchange' ? (task ? [task] : []) : affected
  if (!direct.length && !impact.length) return null

  const owners = new Map<string, string>()
  const leads = new Map<string, Set<string>>()
  for (const t of [...affected, ...impact]) {
    const owner = by(p, t.worker)?.name ?? 'Unknown agent'
    owners.set(t.id, owner)
    if (t.parent) {
      const team = leads.get(t.parent) ?? new Set()
      team.add(owner)
      leads.set(t.parent, team)
    }
  }
  function relationship(t: Task) {
    const team = leads.get(t.id)
    if (team) return 'Delegated to ' + [...team].join(', ')
    const names = new Set([...(t.codeDeps ?? []), ...t.deps].map((id) => owners.get(id)).filter(Boolean))
    if (names.size) return 'Depends on ' + [...names].join(', ')
  }

  const rows = impact.map((t) => <TaskRow key={t.id} task={t} person dependency={relationship(t)} />)
  return (
    <div className="rd-stack rd-tight">
      {!!direct.length && <span className="rd-name">{issue.closed ? 'Current work' : 'Affected work'}</span>}
      {direct.map((t) => (
        <TaskRow key={t.id} task={t} person />
      ))}
      {impact.length === 1 && (
        <>
          <span className="rd-name">{downstreamLabel(1)}</span>
          {rows}
        </>
      )}
      {impact.length > 1 && (
        <details className="rd-output">
          <summary>{downstreamSummary(p, impact)}</summary>
          <div className="rd-stack rd-tight" style={{ marginTop: 8 }}>
            {rows}
          </div>
        </details>
      )}
    </div>
  )
}
