import { useState } from 'react'
import { ChartNoAxesColumn, ChevronDown, ChevronRight } from 'lucide-react'
import type { Go } from '../Work'
import type { Project } from '../types'
import { budgetOverview } from './budgets'
import './turn-budgets.css'

type Entry = ReturnType<typeof budgetOverview>[number]

// Reaching only the peer cap still permits ordinary task turns.
function threshold({ counters, atLimit }: Entry['rows'][number]) {
  const first = counters.find((c) => c.used >= c.cap) ?? counters[0]
  return (atLimit ? 'At ' : 'Near ') + (first.label === 'peer turns' ? 'peer limit' : 'limit')
}

function occupancy({ project, active, limit, connecting, unreserved, waiting }: Entry) {
  const use =
    active === undefined
      ? 'Slot use unknown'
      : limit
        ? active + ' / ' + limit + ' slots in use'
        : active + (active === 1 ? ' slot in use' : ' slots in use') + (limit === 0 ? ' · No slot cap' : '')
  // When slots remain, a capacity wait is for a shared allowance
  // temporarily reserved by another connecting turn.
  const hasRoom = limit === 0 || (active !== undefined && limit !== undefined && active < limit)
  return [
    use,
    connecting && connecting + ' connecting',
    unreserved &&
      unreserved + (unreserved === 1 ? ' connection without a slot' : ' connections without a slot'),
    waiting && waiting + (hasRoom ? ' waiting for a connection' : ' waiting for capacity'),
    project.paused && 'Queue paused',
  ]
    .filter(Boolean)
    .join(' · ')
}

export function TurnBudgets({ projects, go }: { projects: Project[]; go: Go }) {
  const [open, setOpen] = useState(false)
  const entries = budgetOverview(projects)
  if (!entries.length) return null
  const watched = entries.flatMap(({ rows }) => rows)
  const at = watched.filter((row) => row.atLimit).length
  const near = watched.length - at
  const total = entries.reduce((n, entry) => n + (entry.active ?? 0), 0)
  const status =
    [at && at + ' at limit', near && near + ' near limit'].filter(Boolean).join(' · ') ||
    (entries.some(({ active }) => active === undefined)
      ? 'Partial slot data'
      : total + (total === 1 ? ' slot in use' : ' slots in use'))
  return (
    <section className="ov-card ov-budgets" aria-label="Turn budgets">
      <h2>
        <button
          type="button"
          className="ov-budget-toggle"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <ChartNoAxesColumn size={16} aria-hidden />
          Turn budgets
          <small data-alert={!!watched.length}>{status}</small>
          <ChevronDown size={15} aria-hidden />
        </button>
      </h2>
      {open && (
        <>
          {entries.map((entry) => {
            const { project, rows } = entry
            const others = entries.filter((e) => e !== entry && e.project.name === project.name)
            const path =
              project.cwd && !others.some((e) => e.project.cwd === project.cwd) ? project.cwd : project.id
            const label = project.name + (others.length ? ' · ' + path : '')
            const slots = occupancy(entry)
            return (
              <div className="ov-budget-project" key={project.id}>
                <button
                  type="button"
                  aria-label={'Open Usage for ' + label + ' · ' + slots}
                  title={'Usage & limits · ' + label}
                  onClick={() => go({ kind: 'usage' }, project)}
                >
                  <strong className="ov-clamp">{label}</strong>
                  <span>{slots}</span>
                  <b>
                    Usage <ChevronRight size={14} aria-hidden />
                  </b>
                </button>
                {rows.map((row) => (
                  <div className="ov-budget-row" key={row.key}>
                    <div>
                      <span className="ov-clamp" title={row.source}>
                        {row.source}
                      </span>
                      <strong className="ov-clamp" title={row.title}>
                        {row.title}
                      </strong>
                    </div>
                    <span>
                      {row.counters.map(({ label, used, cap }) => (
                        <span key={label}>
                          {used.toLocaleString()} / {cap.toLocaleString()} {label}
                        </span>
                      ))}
                    </span>
                    <b>{threshold(row)}</b>
                  </div>
                ))}
              </div>
            )
          })}
          <p>
            Slots include reservations.{' '}
            {watched.length > 0 &&
              'Near limit means at least 80% used or one turn left. Peer turns count toward the total. Mission totals carry across renewals.'}
          </p>
        </>
      )}
    </section>
  )
}
