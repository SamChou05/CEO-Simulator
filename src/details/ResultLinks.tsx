import { ChevronRight, FolderOutput } from 'lucide-react'
import { resultIdentity } from './resultIdentity'
import { isMoveBrief } from '../attention/workGate.mjs'
import { turnAccounts } from '../TurnSettings'
import type { Project, Task } from '../types'
import { usePanel } from './context'
import { eligibleResult } from './resultHandoff'
import { useResultSource } from './useResultSource'
import './result-links.css'

type Target = { project: Project; task: Task }
const empty: Project[] = []

function TaskLink({ project, task, inbound = false }: Target & { inbound?: boolean }) {
  const { snapshot, openProjectTask } = usePanel()
  const { agent, owner, profile, profileWarning } = resultIdentity(project, turnAccounts(snapshot))(
    task,
    inbound,
  )
  if (!agent) return null
  const duplicates = snapshot?.projects.filter((p) => p.id !== project.id && p.name === project.name)
  const identity = project.name + ' · ' + owner
  const path = duplicates?.length
    ? (!duplicates.some((p) => p.cwd === project.cwd) && project.cwd) || project.id
    : undefined
  const last = task.attempts?.at(-1)
  // Relay marks work as working while binding the thread. Only a confirmed
  // turn on this attempt establishes that the agent actually started it.
  const confirmed = last?.turn && last.status === 'working' && last.worker === agent.id && !last.endedAt
  const starting = task.status === 'working' && !confirmed
  const status = inbound ? undefined : starting ? 'starting' : task.status
  const guidance =
    (status === 'queued' || status === 'waiting') &&
    !project.activityStale &&
    project.issues.some(
      (issue) => !issue.closed && issue.task === task.id && issue.worker === agent.id && isMoveBrief(issue),
    ) &&
    'Shared guidance changed'
  const action = inbound ? 'Open original task' : 'Open destination task'
  const content = (
    <>
      <span className="rd-fill">
        <span className="rd-name">
          <bdi>{identity}</bdi>
        </span>
        {profile && (
          <>
            <br />
            <bdi className="rd-muted">{profile}</bdi>
          </>
        )}
        {profileWarning && <span className="rd-result-guidance rd-warn">{profileWarning}</span>}
        {guidance && <span className="rd-result-guidance rd-warn">{guidance}</span>}
        <span className="rd-result-title" title={task.title}>
          {task.title}
        </span>
        {path && (
          <span className="rd-muted">
            <bdi>{path}</bdi>
          </span>
        )}
      </span>
      {status && (
        <span className="rd-pill" data-status={status}>
          {status}
        </span>
      )}
    </>
  )
  if (!openProjectTask) return <div className="rd-row">{content}</div>
  return (
    <button
      type="button"
      className="rd-row"
      aria-label={[action, identity, profile, profileWarning, task.title, status, path, guidance]
        .filter(Boolean)
        .join(' · ')}
      onClick={() => openProjectTask(project.id, task.id)}
    >
      {content}
      <ChevronRight size={14} aria-hidden />
    </button>
  )
}

function Incoming({ projects, task }: { projects: Project[]; task: Task }) {
  const original = useResultSource(projects, task)
  const excerpt = task.evidence?.kind === 'result' && task.evidence.text
  return (
    <section className="rd-stack rd-tight rd-results" aria-label="Result from another project">
      {typeof excerpt === 'string' && excerpt.trim() ? (
        <details className="rd-output">
          <summary>
            <span className="rd-name">Result excerpt</span> · Untrusted
          </summary>
          <code className="rd-copy" tabIndex={0}>
            {excerpt}
          </code>
        </details>
      ) : (
        <span className="rd-muted">Result excerpt unavailable</span>
      )}
      {original && original !== 'checking' ? (
        <>
          <span className="rd-muted">Original task</span>
          <TaskLink {...original} inbound />
        </>
      ) : (
        <span className="rd-muted" role="status">
          {original === 'checking' ? 'Checking original…' : 'Original unavailable or changed'}
        </span>
      )}
    </section>
  )
}

function Destination({ projects, source, target }: { projects: Project[]; source: Task; target: Target }) {
  const original = useResultSource(projects, target.task)
  return original && original !== 'checking' && original.task === source ? <TaskLink {...target} /> : null
}

export function ResultLinks({ task }: { task: Task }) {
  const { p, snapshot, open, busy } = usePanel()
  if (p.demo) return null
  const projects = snapshot?.projects ?? empty
  const current = projects.filter((project) => project.id === p.id)
  const exact = current.length === 1 && !current[0].demo && current[0].tasks.includes(task)
  const attempt = exact && eligibleResult(current[0], task)
  const others = attempt
    ? projects.filter(
        (project) =>
          !project.demo && project.id !== p.id && projects.filter((x) => x.id === project.id).length === 1,
      )
    : []
  const incoming = task.handoff || task.evidence?.kind === 'result'
  if (!incoming && !others.length) return null
  const destinations = others.flatMap((project) =>
    project.tasks
      .filter((t) => {
        const ref = t.handoff?.source
        return ref?.project === p.id && ref.task === task.id && attempt && ref.attempt === attempt.id
      })
      .map((task) => ({ project, task })),
  )
  return (
    <>
      {incoming && <Incoming projects={exact ? projects : empty} task={task} />}
      {!!others.length && (
        <section className="rd-stack rd-tight rd-results" aria-label="Assignments in other projects">
          <button
            type="button"
            className="rd-btn"
            disabled={busy}
            onClick={() => open({ kind: 'sendResult', id: task.id })}
          >
            <FolderOutput size={15} aria-hidden />
            Send to another project
          </button>
          {destinations.map((target) => (
            <Destination
              key={JSON.stringify([target.project.id, target.task.id])}
              projects={projects}
              source={task}
              target={target}
            />
          ))}
        </section>
      )}
    </>
  )
}
