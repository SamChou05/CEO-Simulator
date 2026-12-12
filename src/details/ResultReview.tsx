import { ChevronRight } from 'lucide-react'
import { attemptCheck } from '../checks/attemptCheck'
import type { CheckRun } from '../checks/types'
import { LinkedChecks } from '../preview/LinkedChecks'
import { unique } from '../records'
import type { Issue, Project, Task } from '../types'
import { usePanel } from './context'
import { AttemptCommands } from './AttemptCommands'
import { Block, Rich } from './Panel'

// Reviews do not carry an attempt ID. Only the final recorded turn can
// supply evidence, even if a previous attempt produced identical text.
function reviewedAttempt(p: Project, task: Task, issue: Issue) {
  const owner = unique(p.workers, issue.worker)
  const attempts = task.attempts ?? []
  const last = attempts.at(-1)
  if (
    !owner ||
    owner.run?.task === task.id ||
    owner.id !== task.worker ||
    task.status !== 'blocked' ||
    !task.assignmentVersion ||
    unique(p.issues, issue.id) !== issue ||
    p.issues.some(
      (other) => other !== issue && other.kind === 'review' && !other.closed && other.task === task.id,
    ) ||
    !issue.result?.trim() ||
    issue.result !== task.result ||
    !last?.turn ||
    unique(attempts, last.id) !== last ||
    last.status !== 'completed' ||
    last.worker !== owner.id ||
    (issue.turn != null && issue.turn !== last.turn) ||
    !last.cwd ||
    last.cwd !== (owner.cwd || p.cwd) ||
    !last.endedAt ||
    !(last.startedAt > 0 && last.startedAt <= last.endedAt && last.endedAt <= issue.at)
  )
    return
  return last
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

function Verification({ task, issue }: { task: Task; issue: Issue }) {
  const { p, open } = usePanel()
  const attempt = reviewedAttempt(p, task, issue)
  const runs = task.checkRuns ?? []
  const linked = unique(runs, attempt?.checkRunId)
  const latest = runs.at(-1)
  const after = attempt?.recoveredAt || attempt?.after?.error ? undefined : attempt?.after
  const passed = attempt && attemptCheck(task, attempt)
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
      <div className="rd-muted">
        {!attempt ? (
          'This review could not be matched to a completed attempt.'
        ) : (
          <>
            Attempt {task.attempts?.length} ·{' '}
            {after?.revision ? (
              <>
                Final revision <code>{after.revision.slice(0, 8)}</code>
              </>
            ) : (
              'Final revision unavailable'
            )}
            {after?.dirty && ' · Uncommitted changes'}
            {attempt.concurrent ? ' · Overlapping work' : attempt.shared && ' · Shared checkout'}
          </>
        )}
      </div>
      {(attempt || task.requireCheck) && (
        <div className="rd-inline rd-wrap">
          {passed ? (
            <span>
              Passed before work began · <code>{passed.revision.slice(0, 8)}</code>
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
          {inspect(latest)}
        </div>
      )}
      {(linked || separate || task.requireCheck) && (
        <p className="rd-muted">
          Project checks run before work starts. They do not verify the finished result.
        </p>
      )}
      {attempt && <AttemptCommands task={task.id} attempt={attempt} />}
    </div>
  )
}

export function ResultReview({ issue }: { issue: Issue }) {
  const { p, open, foreground } = usePanel()
  const task = unique(p.tasks, issue.task)
  // The coordinator appends the expected outcome to any decision warning.
  const expected = task?.expected
  const warning =
    expected && (issue.reason === expected || issue.reason?.endsWith(' ' + expected))
      ? issue.reason.slice(0, -expected.length).trimEnd()
      : issue.reason
  return (
    <>
      {warning && <p className="rd-copy">{warning}</p>}
      <section className="rd-box" aria-label="Result comparison">
        <Block
          label="Expected outcome"
          text={task?.expected?.trim() || (task ? 'No expected outcome specified.' : 'Task unavailable.')}
        />
        <div className="rd-stack rd-tight">
          <span className="rd-name">Worker report</span>
          {issue.result ? (
            <Rich text={issue.result} />
          ) : (
            <span className="rd-muted">No result reported.</span>
          )}
        </div>
      </section>
      <section className="rd-stack rd-tight" aria-label="Verification">
        <strong className="rd-name">Verification</strong>
        {p.demo ? (
          <p className="rd-muted">Demo only. No real checkout was checked.</p>
        ) : task ? (
          <Verification task={task} issue={issue} />
        ) : (
          <p className="rd-muted" role="status">
            Check evidence unavailable.{' '}
            {p.tasks.some((t) => t.id === issue.task)
              ? 'The task link is ambiguous.'
              : 'The task is missing.'}
          </p>
        )}
        {task && <LinkedChecks p={p} task={task} open={open} review={issue} foreground={foreground} />}
      </section>
    </>
  )
}
