import { useId, useLayoutEffect, useMemo, useState } from 'react'
import { CircleDot, ExternalLink, GitPullRequest, TriangleAlert } from 'lucide-react'
import { reviewMissionSource, validateMissionSource } from '../../server/github/mission-source.mjs'
import { githubRef } from '../../server/github/ref.mjs'
import { taskOwner } from '../github/taskLinks'
import { statuses } from '../model'
import type { DetailProps, GitHubRef } from '../types'
import type { MissionProject, MissionSource, Plan } from './plan'
import './githubSource.css'

type Linked = ReturnType<typeof reviewMissionSource>
type Review = {
  github?: GitHubRef
  steps: Plan['steps']
  workers: MissionProject['workers']
  stepId?: string
  linked?: Linked
  checked: boolean
  confirm: (value: boolean) => void
}
type Props = Pick<DetailProps, 'open'> & { review?: Review; select: (stepId: string) => void }

function selection(item: GitHubRef, plan: Plan): { github?: GitHubRef; source?: MissionSource } {
  let github: GitHubRef
  try {
    github = githubRef(item)
  } catch {
    return {}
  }
  // Templates, JSON imports and removed stages can invalidate a saved ID.
  // Never silently move the reference to the currently focused stage.
  try {
    const saved = validateMissionSource(plan.source, plan.steps)
    if (
      saved &&
      saved.github.repo.toLowerCase() === github.repo.toLowerCase() &&
      saved.github.kind === github.kind &&
      saved.github.number === github.number
    )
      return { github, source: { github, stepId: saved.stepId } }
  } catch {
    // The entry item is still valid. Let the developer choose a new stage.
  }
  return { github }
}

export function useGitHubSource(p: MissionProject, github: GitHubRef | undefined, plan: Plan) {
  const selected = github && selection(github, plan)
  const source = selected?.source
  const stepId = source?.stepId
  const linked = useMemo(
    () => (github && stepId ? reviewMissionSource(p, { github, stepId }) : undefined),
    [p, github, stepId],
  )
  const conflicts =
    !!linked && !!(linked.unfinished.length || linked.activeMissions.length || linked.staleMissions.length)
  const [accepted, setAccepted] = useState<{ revision: string; scope: string }>()
  const checked = !!accepted && accepted.revision === plan.missionId && accepted.scope === linked?.scope
  // Reject a changed snapshot immediately. Returning to a previously reviewed
  // set of assignments must not revive the old acknowledgement.
  useLayoutEffect(() => {
    if (accepted && !checked) setAccepted(undefined)
  }, [accepted, checked])

  const blocked = !!github && (!source || (conflicts && !checked))
  const fields = !blocked && source && linked ? { source, expectedGitHub: linked.scope } : {}
  const review: Review | undefined = selected && {
    github: selected.github,
    steps: plan.steps,
    workers: p.workers,
    stepId,
    linked: conflicts ? linked : undefined,
    checked,
    confirm: (value) =>
      setAccepted(value && linked ? { revision: plan.missionId, scope: linked.scope } : undefined),
  }
  return { blocked, fields, review }
}

function count(n: number, label: string) {
  return n ? n + ' ' + label + (n === 1 ? '' : 's') : ''
}

function LinkedWork({ review, linked, open }: { review: Review; linked: Linked; open: Props['open'] }) {
  const summaryId = useId()
  const { unfinished, activeMissions, staleMissions } = linked
  const summary = [
    count(unfinished.length, 'unfinished task'),
    count(activeMissions.length, 'active mission'),
    count(staleMissions.length, 'stale mission'),
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="ms-gh-review">
      <strong role="status" id={summaryId} className="ms-row">
        <TriangleAlert size={14} aria-hidden="true" /> {summary}
      </strong>
      <ul aria-label="Linked work">
        {unfinished.map((task) => (
          <li key={'task:' + task.id}>
            <button type="button" className="ms-link" onClick={() => open({ kind: 'task', id: task.id })}>
              <span>Task</span> {task.title}
            </button>
            <span>
              {taskOwner(review.workers, task.worker)} · {statuses[task.status]}
            </span>
          </li>
        ))}
        {[...activeMissions, ...staleMissions].map((run) => (
          <li key={'mission:' + run.id}>
            <button type="button" className="ms-link" onClick={() => open({ kind: 'missions', id: run.id })}>
              <span>{run.unfinished ? 'Active mission' : 'Stale mission'}</span> {run.goal}
            </button>
            <span>
              {[
                run.unfinished ? run.unfinished + ' unfinished' : '',
                run.unavailable ? run.unavailable + ' unavailable' : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </li>
        ))}
      </ul>
      <label className="ms-check ms-row">
        <input
          type="checkbox"
          aria-describedby={summaryId}
          checked={review.checked}
          onChange={(e) => review.confirm(e.currentTarget.checked)}
        />
        I reviewed this work and want a separate mission.
      </label>
    </div>
  )
}

export function GitHubSource({ review, select, open }: Props) {
  const hint = useId()
  if (!review) return null
  const { github, stepId, linked, steps } = review
  if (!github)
    return (
      <p role="alert" className="ms-gh-source ms-danger">
        Invalid GitHub item. Reopen it from GitHub before launching.
      </p>
    )
  const pr = github.kind === 'pr'
  const Icon = pr ? GitPullRequest : CircleDot
  const url = 'https://github.com/' + github.repo + (pr ? '/pull/' : '/issues/') + github.number
  return (
    <section className="ms-gh-source" aria-label="GitHub source">
      <div className="ms-gh-receiver">
        <div>
          <a className="ms-link ms-row" href={url} target="_blank" rel="noopener noreferrer">
            <Icon size={15} aria-hidden="true" />
            <span>
              {github.repo} · {pr ? 'Pull request' : 'Issue'} #{github.number}
            </span>
            <ExternalLink size={13} aria-hidden="true" />
          </a>
          <p className="ms-muted" id={hint} role="status">
            {stepId
              ? 'Only this stage receives the URL as an untrusted reference.'
              : 'No matching stage. Choose a stage for this link before launch.'}
          </p>
        </div>
        <label className="ms-field">
          Receiving stage
          <select
            value={stepId ?? ''}
            required
            aria-invalid={!stepId}
            aria-describedby={hint}
            onChange={(e) => select(e.currentTarget.value)}
          >
            <option value="" disabled>
              Choose a stage
            </option>
            {steps.map((s, i) => (
              <option key={s.id} value={s.id}>
                {i + 1} · {s.title.trim() || 'Untitled stage'}
              </option>
            ))}
          </select>
        </label>
      </div>
      {linked && <LinkedWork review={review} linked={linked} open={open} />}
    </section>
  )
}
