import { useState } from 'react'
import { ChevronDown, ChevronRight, CornerDownRight, FolderOutput } from 'lucide-react'
import type { Go } from '../Work'
import { resultIdentity } from '../details/resultIdentity'
import { turnAccounts } from '../TurnSettings'
import { useResultSource } from '../details/useResultSource'
import { live, statuses } from '../model'
import { uniqueById } from '../records'
import type { Project, Task } from '../types'
import type { Row } from './summary.mjs'
import './result-handoffs.css'

type Props = {
  projects: Project[]
  go: Go
  priorities: Row[]
  snapshot?: import('./accountWaits.mjs').Connections
}
type Assignment = { project: Project; task: Task }
const key = (p: Project, id: string) => JSON.stringify([p.id, id])

function handoffs({ projects, priorities }: Props) {
  // Reuse Overview's existing decisions and alerts, including shared
  // budget holds that leave their affected assignments queued.
  const actions = new Map<string, string>()
  for (const { project, affected, panel, label } of [...priorities].reverse()) {
    for (const task of affected ?? []) actions.set(key(project, task.id), label)
    if (panel.kind === 'task' && panel.id) actions.set(key(project, panel.id), label)
  }
  return uniqueById(projects)
    .flatMap((project) => {
      if (project.demo || !project.tasks.some((t) => t.handoff)) return []
      return uniqueById(project.tasks)
        .filter((t) => t.handoff && t.handoff.source?.project !== project.id)
        .map((task) => {
          const id = key(project, task.id)
          const action = live(task) ? actions.get(id) : undefined
          const rank =
            action || ['failed', 'interrupted', 'blocked'].includes(task.status) ? 0 : live(task) ? 1 : 2
          return { project, task, id, rank, action }
        })
    })
    .sort((a, b) => a.rank - b.rank || b.task.at - a.task.at)
}

function identities({ projects, snapshot }: Props) {
  const accounts = turnAccounts(snapshot)
  function roster(project: Project) {
    const duplicates = projects.filter((p) => p.id !== project.id && p.name === project.name)
    const sameCheckout = duplicates.some((other) => other.cwd === project.cwd)
    return {
      location: !!duplicates.length && ((!sameCheckout && project.cwd) || project.id),
      identify: resultIdentity(project, accounts),
    }
  }
  const cache = new Map<Project, ReturnType<typeof roster>>()
  return ({ project, task }: Assignment, inbound = false) => {
    const labels = cache.get(project) ?? roster(project)
    cache.set(project, labels)
    const { owner, profile, profileWarning } = labels.identify(task, inbound)
    return [project.name, labels.location, owner, profile, profileWarning].filter(Boolean).join(' · ')
  }
}

function Origin({
  projects,
  task,
  go,
  identity,
}: Pick<Props, 'projects' | 'go'> & { task: Task; identity: ReturnType<typeof identities> }) {
  const source = useResultSource(projects, task)
  if (source === 'checking') return <span className="ov-handoff-origin">Checking original…</span>
  if (!source) return <span className="ov-handoff-origin">Original unavailable or changed</span>
  const from = identity(source, true)
  const label = from + ' · ' + source.task.title
  return (
    <button
      type="button"
      className="ov-handoff-origin"
      aria-label={'Open original task · ' + label}
      title={label}
      onClick={() => go({ kind: 'task', id: source.task.id }, source.project)}
    >
      <CornerDownRight size={13} aria-hidden />
      <span className="ov-handoff-identity">
        From {from}
        <span className="ov-clamp">{source.task.title}</span>
      </span>
    </button>
  )
}

function status(task: Task) {
  const last = task.attempts?.at(-1)
  if (
    task.status === 'working' &&
    !(last?.turn && last.status === 'working' && last.worker === task.worker && !last.endedAt)
  )
    return 'Starting'
  return task.status === 'blocked' ? 'Blocked' : statuses[task.status]
}

export function ResultHandoffs(props: Props) {
  const { projects, go } = props
  const [open, setOpen] = useState(false)
  const [more, setMore] = useState(false)
  const rows = handoffs(props)
  if (!rows.length) return null
  const identity = open && identities(props)
  const attention = rows.filter((r) => r.rank === 0).length
  const active = rows.filter((r) => r.rank === 1).length
  const summary = attention ? attention + ' to check' : active ? active + ' open' : 'All closed'
  return (
    <section className="ov-card ov-handoffs" aria-label="Cross-project handoffs">
      <h2>
        <button
          type="button"
          className="ov-handoff-toggle"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <FolderOutput size={16} aria-hidden />
          <span>
            Cross-project handoffs <b>{rows.length}</b>
          </span>
          <small data-alert={!!attention}>{summary}</small>
          <ChevronDown size={15} aria-hidden />
        </button>
      </h2>
      {identity &&
        rows.slice(0, more ? undefined : 3).map((row) => {
          const { project, task, action, rank, id } = row
          const recipient = identity(row)
          const state = status(task)
          const hint = action !== state && action !== 'Blocked' ? action : undefined
          return (
            <div className="ov-handoff-row" key={id}>
              <button
                type="button"
                className="ov-handoff-destination"
                aria-label={['Open destination task', recipient, task.title, state, hint]
                  .filter(Boolean)
                  .join(' · ')}
                onClick={() => go({ kind: 'task', id: task.id }, project)}
              >
                <span className="ov-meta">
                  <b data-status={task.status} data-alert={rank === 0}>
                    {state}
                    {hint && ' · ' + hint}
                  </b>
                  <span className="ov-handoff-identity" title={recipient}>
                    {recipient}
                  </span>
                </span>
                <strong className="ov-clamp" title={task.title}>
                  {task.title}
                </strong>
                <ChevronRight size={15} aria-hidden />
              </button>
              <Origin identity={identity} task={task} projects={projects} go={go} />
            </div>
          )
        })}
      {open && rows.length > 3 && (
        <button type="button" className="ov-more" aria-expanded={more} onClick={() => setMore(!more)}>
          <ChevronDown size={14} aria-hidden />{' '}
          {more
            ? 'Show fewer handoffs'
            : 'Show ' + (rows.length - 3) + (rows.length === 4 ? ' more handoff' : ' more handoffs')}
        </button>
      )}
    </section>
  )
}
