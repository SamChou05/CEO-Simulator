import { useMemo, useRef } from 'react'
import { ChartColumn, ChevronDown, ListChecks, MessageSquare, Target, X } from 'lucide-react'
import type { Panel } from '../types'
import type { MissionProject } from './plan'
import { allMissions, missionChoices } from './missionChoices'
import type { MissionScope } from './scope'
import './missionFilter.css'

type Props = {
  p: MissionProject
  scope?: MissionScope
  choose: (id: string) => void
  open: (panel: Panel) => void
  inspect?: (page: 'tasks' | 'messages') => void
}

function Count({
  page,
  count,
  inspect,
}: {
  page: 'tasks' | 'messages'
  count: number
  inspect: Props['inspect']
}) {
  const Icon = page === 'tasks' ? ListChecks : MessageSquare
  const noun = count === 1 ? page.slice(0, -1) : page
  const label = count + ' ' + noun
  const content = (
    <>
      <Icon size={15} aria-hidden="true" />
      <span>
        {count}
        <span className="mf-noun"> {noun}</span>
      </span>
    </>
  )
  return inspect ? (
    <button type="button" title={label} aria-label={label} onClick={() => inspect(page)}>
      {content}
    </button>
  ) : (
    <span className="mf-count" title={label}>
      {content}
    </span>
  )
}

export function MissionFilter({ p, scope, choose, open, inspect }: Props) {
  const select = useRef<HTMLSelectElement>(null)
  const options = useMemo(() => missionChoices(p.missions), [p.missions])
  if (!options.length) return null
  // missionScope returns the project's own record. A stale scope from another
  // project must not enable actions, even if both projects use the same ID.
  const selected = scope && options.find(({ mission }) => mission === scope.mission)
  const active = selected && scope
  const all = 'Show all project work, including work outside missions.'
  return (
    <div className="mission-filter" role="group" aria-label={'Missions in ' + p.name} data-active={!!active}>
      <div className="mf-picker">
        <Target size={15} aria-hidden="true" />
        <select
          key={p.id}
          ref={select}
          aria-label="Mission filter"
          aria-description={active ? undefined : all}
          title={selected ? selected.mission.goal + ' · ' + selected.timestamp : all}
          value={active?.mission.id ?? ''}
          onChange={(event) => choose(event.currentTarget.value)}
        >
          <option value="">{allMissions}</option>
          {options.map(({ mission, label }) => (
            <option key={mission.id} value={mission.id} title={mission.goal}>
              {label}
            </option>
          ))}
        </select>
        <ChevronDown size={14} aria-hidden="true" />
      </div>
      {active && (
        <>
          <button
            type="button"
            aria-label="Clear mission filter"
            title="Clear mission filter"
            onClick={() => {
              select.current?.focus({ preventScroll: true })
              choose('')
            }}
          >
            <X size={16} aria-hidden="true" />
          </button>
          <Count page="tasks" count={active.tasks.size} inspect={inspect} />
          <Count page="messages" count={active.messages.size} inspect={inspect} />
          <button
            type="button"
            className="mf-progress"
            title="Mission progress"
            aria-label="Progress"
            onClick={() => open({ kind: 'missions', id: active.mission.id })}
          >
            <ChartColumn size={16} aria-hidden="true" />
            <span>Progress</span>
          </button>
        </>
      )}
    </div>
  )
}
