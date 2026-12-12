import { useMemo, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { useWakeAt } from '../attention/useAttention'
import type { Go } from '../Work'
import type { Project } from '../types'
import { modelHistory, summarizeRuns, type RunFilter } from '../usage/modelHistory'
import './project-usage.css'

type Entries = { project: Project }[]
type Props = { entries: Entries; go: Go }
type Days = RunFilter['days']

export function projectLabel(entries: Entries, project: Project) {
  const others = entries.filter(({ project: p }) => p !== project && p.name === project.name)
  if (!others.length) return project.name
  const distinctPath = project.cwd && !others.some(({ project: p }) => p.cwd === project.cwd)
  return project.name + ' · ' + (distinctPath ? project.cwd : project.id)
}

function Comparison({ entries, go, days }: Props & { days: Days }) {
  // A project's budget may include starts that have not received a turn ID.
  // Validate each project's complete history independently before filtering.
  const histories = useMemo(
    () =>
      entries.map(({ project }) => {
        const { runs, ambiguous, unconfirmed } = modelHistory(project, true)
        return { project, runs, ambiguous, unconfirmed }
      }),
    [entries],
  )
  const now = Date.now()
  let wakeAt = Infinity
  const rows = histories.map(({ project, runs, ambiguous, unconfirmed }) => {
    const summary = summarizeRuns(runs, days, now)
    wakeAt = Math.min(wakeAt, summary.wakeAt)
    const excluded = [
      unconfirmed && unconfirmed.toLocaleString() + '\u00a0unconfirmed',
      ambiguous && ambiguous.toLocaleString() + '\u00a0ambiguous',
      summary.undated && summary.undated.toLocaleString() + '\u00a0undated',
    ]
      .filter(Boolean)
      .join(' · ')
    const starts = runs.length || unconfirmed || ambiguous ? summary.runs.toLocaleString() : 'No records'
    return { project, label: projectLabel(entries, project), starts, excluded, summary }
  })
  useWakeAt(wakeAt)
  return (
    <>
      <table aria-label="Project usage">
        <thead>
          <tr>
            <th scope="col">Project</th>
            <th scope="col">Confirmed starts</th>
            <th scope="col">Reported tokens</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ project, label, starts, excluded, summary }) => (
            <tr key={project.id}>
              <th scope="row">
                <button
                  type="button"
                  aria-label={'View Usage for ' + label}
                  title={'Usage & limits · ' + label}
                  onClick={() => go({ kind: 'usage' }, project)}
                >
                  {label}
                </button>
                {excluded && <small>Excluded (all dates) · {excluded}</small>}
              </th>
              <td>{starts}</td>
              <td>
                {summary.runs ? (summary.tokens?.toLocaleString() ?? 'Unknown') : '—'}
                {summary.tokens != null && summary.partial && <small>Partial</small>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Each confirmed task or message run counts once, including retries. Tokens cover whole runs. Partial
        totals may be low.
      </p>
    </>
  )
}

export function ProjectUsage(props: Props) {
  const [open, setOpen] = useState(false)
  const [days, setDays] = useState<Days>(1)
  return (
    <div className="ov-project-usage">
      <div>
        <button className="ov-more" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          Compare project usage <ChevronDown size={14} aria-hidden />
        </button>
        {open && (
          <label>
            Started
            <select value={days} onChange={(e) => setDays(Number(e.target.value) as Days)}>
              <option value="1">Last 24 hours</option>
              <option value="7">Last 7 days</option>
              <option value="0">All time</option>
            </select>
          </label>
        )}
      </div>
      {open && <Comparison {...props} days={days} />}
    </div>
  )
}
