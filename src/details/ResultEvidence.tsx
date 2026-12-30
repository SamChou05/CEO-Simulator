import { ChevronRight, FileDiff } from 'lucide-react'
import { completedAttempt, identifier, ownedAttempt, timestamp } from '../../server/attempt-evidence.mjs'
import { attemptCheck } from '../checks/attemptCheck'
import { TaskChecks } from '../checks/TaskChecks'
import type { CheckRun } from '../checks/types'
import { unique } from '../records'
import type { Attempt, Issue, Project, Revision, Task, Worker } from '../types'
import { AttemptCommands } from './AttemptCommands'
import { usePanel } from './context'
import { date } from './format'
import { GoalUsage } from './GoalUsage'

// A pending review has no attempt ID. Only its final recorded turn can
// supply evidence, even if an earlier attempt produced identical text.
function reviewEvidence(p: Project, task: Task, issue: Issue) {
  const last = task.attempts?.at(-1)
  const sources = p.issues.filter((row) => row.recoveredReview === issue.id)
  const recovery = sources.length > 0 || last?.recoveredAt != null || last?.recoveredItem != null
  const match = (recovery ? ownedAttempt : completedAttempt)(p, {
    task: issue.task,
    worker: issue.worker,
    attempt: last?.id,
    turn: last?.turn,
  })
  if (
    !match ||
    match.task !== task ||
    match.attempt !== last ||
    !last ||
    match.worker.run?.task === task.id ||
    match.worker.id !== task.worker ||
    task.status !== 'blocked' ||
    !task.assignmentVersion ||
    issue.closed ||
    issue.acceptance ||
    !timestamp(issue.at) ||
    unique(p.issues, issue.id) !== issue ||
    p.issues.some(
      (other) => other !== issue && other.kind === 'review' && !other.closed && other.task === task.id,
    ) ||
    !issue.result?.trim() ||
    issue.result !== task.result ||
    (issue.turn != null && issue.turn !== last.turn) ||
    (last.noCheckout
      ? last.cwd !== '' || match.worker.modules?.sandbox !== 'no-checkout'
      : !last.cwd || last.cwd !== (match.worker.cwd || p.cwd)) ||
    !last.endedAt ||
    last.endedAt > issue.at
  )
    return
  if (!recovery) return { attempt: last, worker: match.worker as Worker }

  // Recovery proves a reply, never a checkout or commands at completion.
  // Require the original interruption, turn binding and exact final item.
  const [source] = sources
  const worker: Worker = match.worker
  const reply = unique(worker.chat, last.recoveredItem)
  if (
    sources.length === 1 &&
    unique(p.issues, source.id) === source &&
    source.kind === 'interrupted' &&
    source.closed === 'Recovered for review' &&
    source.task === task.id &&
    source.worker === worker.id &&
    timestamp(source.at) &&
    source.at >= last.endedAt &&
    source.at <= issue.at &&
    last.status === 'completed' &&
    timestamp(last.startedAt) &&
    timestamp(last.endedAt) &&
    last.startedAt <= last.endedAt &&
    last.recoveredAt === issue.at &&
    !last.after?.revision &&
    (worker.provider ?? 'codex') === 'codex' &&
    (last.provider ?? 'codex') === 'codex' &&
    identifier(worker.codex) &&
    last.recovery?.task === task.id &&
    last.recovery.thread === worker.codex &&
    last.recovery.version === task.assignmentVersion &&
    identifier(last.recoveredItem) &&
    reply?.role === 'agent' &&
    reply.completedReply === true &&
    !reply.planningReply &&
    reply.text === issue.result
  )
    return { recovered: true }
}

function commit(value?: Revision) {
  const sha = value?.revision
  if (!value?.error && sha && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha) && !/^0+$/.test(sha)) return sha
}

function CheckoutEvidence({ task, attempt }: { task: Task; attempt: Attempt }) {
  const { open } = usePanel()
  const source = commit(attempt.before)
  const target = commit(attempt.after)
  const after = attempt.after?.error ? undefined : attempt.after
  const dirty = after?.dirty || attempt.before?.dirty
  const range = source && target && source.length === target.length
  return (
    <div className="rd-stack rd-tight">
      <details className="rd-result-run">
        <summary>
          Attempt {task.attempts?.length} · {after?.branch || 'Branch unavailable'} · {date(attempt.endedAt!)}
        </summary>
        <div>
          Checkout · <bdi>{attempt.cwd}</bdi>
        </div>
        <div>
          Attempt ID · <code>{attempt.id}</code>
        </div>
        <div>
          Turn · <code>{attempt.turn}</code>
        </div>
        <div>
          Start · <code>{source || 'Unavailable'}</code>
        </div>
        <div>
          End · <code>{target || 'Unavailable'}</code>
        </div>
      </details>
      <div>
        Final revision {target ? <code title={target}>{target.slice(0, 8)}</code> : 'unavailable'}
        {after?.dirty
          ? ' · Uncommitted changes'
          : after?.dirty === false
            ? ' · Clean at finish'
            : ' · Final file state unknown'}
      </div>
      {attempt.before?.dirty && <p>Started with local edits.</p>}
      {attempt.before?.branch && after?.branch && attempt.before.branch !== after.branch && (
        <p>
          Branch changed from <bdi>{attempt.before.branch}</bdi> during the attempt.
        </p>
      )}
      {(attempt.concurrent || attempt.shared) && (
        <p className="rd-muted">
          {attempt.concurrent ? 'Overlapping work' : 'Shared checkout'} · Changes may include other agents’
          work.
        </p>
      )}
      {!range ? (
        <p className="rd-muted">Commit diff unavailable.</p>
      ) : source === target ? (
        <p className="rd-muted">Same commit at start and finish.</p>
      ) : (
        <div className="rd-inline rd-wrap">
          <button
            type="button"
            className="rd-link"
            onClick={() => open({ kind: 'git', worker: attempt.worker, source, target })}
          >
            <FileDiff size={14} aria-hidden /> Compare commits
          </button>
          <span className="rd-muted">
            {source.slice(0, 8)} → {target.slice(0, 8)}
            {dirty && ' · Excludes local edits'}
          </span>
        </div>
      )}
    </div>
  )
}

const statuses = {
  failed: 'Failed',
  timedOut: 'Timed out',
  stale: 'Stale',
  cancelled: 'Cancelled',
  interrupted: 'Interrupted',
  running: 'Running',
  passed: 'Unverified for this attempt',
}

export function ResultEvidence({ task, issue }: { task: Task; issue: Issue }) {
  const { p, open, act, run, busy } = usePanel()
  const evidence = reviewEvidence(p, task, issue)
  const attempt = evidence?.attempt
  if (attempt?.noCheckout)
    return (
      <p className="rd-muted">
        Attempt {task.attempts?.length} · No checkout · {date(attempt.endedAt!)}
      </p>
    )
  const final =
    attempt &&
    issue.kind === 'review' &&
    !issue.proposalId &&
    !task.planOnly &&
    !task.proposal &&
    !evidence.worker.archived &&
    (evidence.worker.provider ?? 'codex') === 'codex' &&
    (attempt.provider ?? 'codex') === 'codex' &&
    attempt.after?.dirty === false &&
    attempt.after.branch &&
    commit(attempt.after)
  const runs = task.checkRuns ?? []
  const linked = unique(runs, attempt?.checkRunId)
  const latest = runs.at(-1)
  const passed = attempt && attemptCheck(task, attempt)
  const reused = passed && task.attempts?.some((row) => row !== attempt && row.checkRunId === passed.id)
  const separate = latest && latest !== linked && unique(runs, latest.id) === latest
  function inspect(run: CheckRun) {
    return (
      <button
        type="button"
        className="rd-link"
        onClick={() => open({ kind: 'task', id: task.id, tab: 'checks', source: run.id })}
      >
        Inspect {run.name}
        <ChevronRight size={13} />
      </button>
    )
  }
  return (
    <div className="rd-stack rd-tight">
      {attempt ? (
        <CheckoutEvidence task={task} attempt={attempt} />
      ) : evidence?.recovered ? (
        <p className="rd-muted">
          Reply recovered from the original Codex turn for attempt {task.attempts?.length}. No final checkout
          was observed. Commit diff unavailable.
        </p>
      ) : (
        <p className="rd-muted">
          This review could not be matched to a completed attempt. Commit diff unavailable.
        </p>
      )}
      {(attempt || task.requireCheck) && (
        <div className="rd-inline rd-wrap">
          {passed ? (
            <span>
              {reused ? 'Earlier starting check reused' : 'Passed before work began'} ·{' '}
              <code title={passed.revision}>{passed.revision.slice(0, 8)}</code>
            </span>
          ) : linked && linked.status !== 'passed' ? (
            <span className="rd-warn">Linked check · {statuses[linked.status]}</span>
          ) : attempt?.checkRunId || task.requireCheck ? (
            <span className="rd-warn">Starting check stale or unavailable</span>
          ) : (
            <span className="rd-muted">No project check linked before work began.</span>
          )}
          {linked && inspect(linked)}
        </div>
      )}
      {separate && (
        <div className="rd-inline rd-wrap">
          <span className={latest.status === 'passed' ? 'rd-muted' : 'rd-warn'}>
            Separate task check · {statuses[latest.status]}
          </span>
          {commit(latest) && <code title={latest.revision}>{latest.revision.slice(0, 8)}</code>}
          {inspect(latest)}
        </div>
      )}
      {latest && latest !== linked && !separate && <p className="rd-warn">Latest check unavailable.</p>}
      {(linked || separate || task.requireCheck) && (
        <p className="rd-muted">Starting checks do not verify the finished result.</p>
      )}
      {task.ciRepair && (
        <p className="rd-muted">
          CI repair · Acceptance requires {task.ciRepair.name} to pass on a new commit on{' '}
          {task.ciRepair.branch}.
        </p>
      )}
      {final && (
        <TaskChecks
          p={p}
          task={task}
          final={{ issue, attempt, busy: busy || !!p.activityStale || !!p.storageHold }}
          act={async (type, data) => {
            if (type === 'checkPreview') return act(type, data)
            // A start or stop shares the panel lock with Accept and Send back.
            if (!(await run(type, data))) throw new Error('Check request unconfirmed. Review the latest run.')
          }}
        />
      )}
      {!final && !!issue.checkRuns?.length && (
        <p className="rd-warn">Final check unavailable. Review the assignment and its checkout.</p>
      )}
      {!final && !issue.checkRuns?.length && attempt?.after?.dirty && (
        <p className="rd-muted">
          Verify these edits manually. A final check needs a clean commit recorded when the attempt ends.
        </p>
      )}
      {attempt && <AttemptCommands task={task.id} attempt={attempt} />}
      <GoalUsage taskId={task.id} />
    </div>
  )
}
