import type { Project } from './types'
import type { ViewFilters } from './preferences'

type Selection = Pick<ViewFilters, 'agent' | 'agentProject'>

// New views remember the project as well as the worker. Restore old views
// by worker ID only when it identifies a single agent among these projects.
export function agentFilter(projects: Project[], value: Selection, change: (value: Selection) => void) {
  const choices = projects.flatMap((p) =>
    p.workers.map((w) => ({
      agent: w.id,
      agentProject: p.id,
      label: (projects.length > 1 ? p.name + ' · ' : '') + w.name + (w.archived ? ' · Archived' : ''),
    })),
  )
  const hits = choices.filter(
    (w) => w.agent === value.agent && (!value.agentProject || value.agentProject === w.agentProject),
  )
  const selected = hits.length === 1 ? hits[0] : undefined
  function matches(project: Project, ...ids: (string | undefined)[]) {
    return !value.agent || (selected?.agentProject === project.id && ids.includes(value.agent))
  }
  const key = ({ agent, agentProject }: Selection) => JSON.stringify([agentProject, agent])
  const control = (
    <select
      aria-label="Filter by agent"
      title={selected?.label}
      style={selected ? { maxWidth: 'min(100%, 18rem)' } : undefined}
      value={selected ? key(selected) : value.agent ? 'missing' : ''}
      onChange={(e) => {
        const row = choices.find((w) => key(w) === e.target.value)
        change(row ? { agent: row.agent, agentProject: row.agentProject } : { agent: '' })
      }}
    >
      <option value="">All agents</option>
      {value.agent && !selected && (
        <option disabled value="missing">
          {hits.length ? 'Choose a project for this agent' : 'Missing agent'}
        </option>
      )}
      {choices.map((w) => (
        <option key={key(w)} value={key(w)}>
          {w.label}
        </option>
      ))}
    </select>
  )
  return { matches, control }
}
