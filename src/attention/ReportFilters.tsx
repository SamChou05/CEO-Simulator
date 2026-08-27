import { useRef } from 'react'
import { BellRing, BookOpen, CircleCheck, MessageSquare, Search, TriangleAlert } from 'lucide-react'
import { stamp } from './Review'
import { allUpdates, type reportDirectory } from './catchupFilter'
import './catchup-filters.css'

export const categories = {
  decision: ['Decision', BellRing],
  risk: ['Risk', TriangleAlert],
  result: ['Result', CircleCheck],
  message: ['Message', MessageSquare],
  finding: ['Finding', BookOpen],
} as const

export function ReportFilters({
  directory,
  filters,
  change,
  since,
  recent,
  toggle,
  count,
}: {
  directory: ReturnType<typeof reportDirectory>
  filters: typeof allUpdates
  change: (next: Partial<typeof allUpdates>) => void
  since: number
  recent: boolean
  toggle: () => void
  count?: number
}) {
  const search = useRef<HTMLInputElement>(null)
  const { project, agent, query, kind } = filters
  const { labels, agents } = directory
  const selected = agents.get(agent)
  const showProjects = !!project || labels.size > 1
  const multiple = !project && labels.size > 1
  return (
    <div className="ac-toolbar ac-catchup">
      <div className="ac-line ac-window">
        <strong title="Opening Catch up records a visit in this browser. Project reviews are separate.">
          {!since || recent ? 'Recent activity' : 'Since ' + stamp(since)}
        </strong>
        {!!since && (
          <button type="button" className="ac-text" onClick={toggle}>
            {recent ? 'Since last visit' : 'All recent'}
          </button>
        )}
      </div>
      <div className="ac-filter-fields" data-single={!showProjects}>
        <label className="search">
          <Search size={15} />
          <input
            ref={search}
            type="search"
            autoComplete="off"
            spellCheck={false}
            aria-label="Search updates"
            placeholder="Search updates"
            value={query}
            onChange={(event) => change({ query: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query && !event.nativeEvent.isComposing) {
                event.preventDefault()
                change({ query: '' })
              }
            }}
          />
        </label>
        <select
          aria-label="Filter updates"
          value={kind}
          onChange={(event) => change({ kind: event.target.value })}
        >
          <option value="">All updates</option>
          {Object.entries(categories).map(([key, [label]]) => (
            <option key={key} value={key}>
              {label}s
            </option>
          ))}
        </select>
        {showProjects && (
          <select
            aria-label="Filter by project"
            value={project}
            title={labels.get(project)}
            onChange={(event) => {
              const next = event.target.value
              change({
                project: next,
                agent: selected && !selected.archived && (!next || selected.project === next) ? agent : '',
              })
            }}
          >
            <option value="">All projects</option>
            {project && !labels.has(project) && (
              <option disabled value={project}>
                Project unavailable
              </option>
            )}
            {Array.from(labels, ([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        )}
        <select
          aria-label="Filter by agent"
          title="The agent on the update, including the recipient of a peer message"
          value={agent}
          disabled={!!project && !labels.has(project)}
          onChange={(event) => change({ agent: event.target.value })}
        >
          <option value="">All agents</option>
          {agent && (!selected || selected.archived) && (
            <option disabled value={agent}>
              {selected?.archived ? 'Agent archived' : 'Agent unavailable'}
            </option>
          )}
          {Array.from(
            agents,
            ([key, item]) =>
              !item.archived &&
              (!project || item.project === project) && (
                <option key={key} value={key}>
                  {item.label}
                  {multiple && ' · ' + labels.get(item.project)}
                </option>
              ),
          )}
        </select>
      </div>
      {count !== undefined && (
        <div className="ac-line ac-match">
          <small role="status" className="ac-grow">
            {count} {count === 1 ? 'match' : 'matches'} · Project reviews and snoozes unchanged
          </small>
          <button
            type="button"
            className="ac-text"
            onClick={() => {
              change(allUpdates)
              search.current?.focus()
            }}
          >
            Clear filters
          </button>
        </div>
      )}
    </div>
  )
}
