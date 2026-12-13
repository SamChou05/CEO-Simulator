import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { identifier } from '../../server/attempt-evidence.mjs'
import { assignmentInput } from '../../server/revision-input.mjs'
import { turnAccounts } from '../TurnSettings'
import { turnAccount } from '../work/threadAccount'
import { agentLabel } from '../agentLabel'
import { unique } from '../records'
import type { Task } from '../types'
import { usePanel } from './context'
import { SharedContext, taskBrief } from './MoveBrief'
import { TaskDeferred } from './MoveDeferred'
import { MoveReports } from './MoveReports'

// Compute only while inspecting, from the current project snapshot. Unlike a
// reassignment review this never sets a guard or changes the saved selection.
function CurrentInputs({ task }: { task: Task }) {
  const { p, snapshot } = usePanel()
  const owner = unique(p.workers, task.worker)
  const account = owner && turnAccount(owner, turnAccounts(snapshot))
  const receipt = taskBrief(p, task, task.worker)
  const omitted = task.moveNote?.omitResults
  if (
    !owner ||
    owner.archived ||
    !account ||
    account.mismatch ||
    account.ambiguous ||
    !receipt ||
    (task.moveNote && task.moveNote.worker !== task.worker) ||
    (omitted !== undefined && (!Array.isArray(omitted) || !omitted.every(identifier)))
  )
    return (
      <p role="status" className="rd-warn">
        Task inputs unavailable. Check the assignment and wait for a current snapshot.
      </p>
    )

  // A peer answer can resume its own assignment outside the ordinary task
  // path. Resume also retries failed answers and unfinished questions.
  const peerPending = p.messages.some(
    (m) =>
      !m.dismissed &&
      ((m.resume === task.id && m.to === task.worker && m.state === 'sent') ||
        (m.kind === 'question' && m.from === task.worker && m.task === task.id && m.state !== 'acted')),
  )
  const name = agentLabel(p.workers, owner) ?? owner.name
  return (
    <>
      <p className="rd-muted">
        Current inputs for <bdi>{name}</bdi> if this assignment starts next. They can change before dispatch.
        Earlier messages may still be in the thread’s history.
      </p>
      {peerPending ? (
        <p className="rd-muted">New message and queued findings hidden while a peer reply is pending.</p>
      ) : (
        account.provider === 'codex' &&
        (account.profile && !account.profile.accountChanged && !account.profile.loginReview ? (
          <AssignmentMessage task={task} />
        ) : (
          <p className="rd-muted">Check the receiving account to preview the new message.</p>
        ))
      )}
      {!!task.deps?.length && <MoveReports task={task} deps={task.deps} readOnlyOmitted={omitted ?? []} />}
      {!peerPending && <TaskDeferred task={task} to={owner} name={name} />}
      <div className="rd-move-brief">
        <section className="rd-stack rd-tight" tabIndex={0} aria-label="Shared project guidance">
          <SharedContext required={task.decisionRefs ?? []} receipt={receipt} />
        </section>
      </div>
    </>
  )
}

// Use the same user input as Coordinator.start. The chat rendering can also
// include a resume instruction that is sent separately in the turn context.
function AssignmentMessage({ task }: { task: Task }) {
  const [expanded, setExpanded] = useState(false)
  return (
    <details className="rd-move-contents" onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>New message to Codex</summary>
      {expanded && (
        <div role="region" aria-label="New message to Codex" tabIndex={0}>
          <p dir="auto">{assignmentInput(task).text}</p>
          <span className="rd-muted">
            Instructions and shared context travel separately. Relay won’t resend earlier continuation notes.
          </span>
        </div>
      )}
    </details>
  )
}

export function TaskInputs({ task }: { task: Task }) {
  const { p } = usePanel()
  const [expanded, setExpanded] = useState(false)
  if (p.demo || task.planOnly || !['queued', 'waiting', 'failed', 'interrupted'].includes(task.status))
    return null
  return (
    <details className="rd-deps" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>
        Preview task inputs <ChevronRight size={14} aria-hidden />
      </summary>
      {expanded && (
        <div className="rd-stack rd-tight" role="region" aria-label="Task inputs">
          <CurrentInputs task={task} />
        </div>
      )}
    </details>
  )
}
