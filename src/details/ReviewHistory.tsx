import { ChevronRight, MessageSquareReply } from 'lucide-react'
import { completedAttempt, timestamp } from '../../server/attempt-evidence.mjs'
import { unique, uniqueById } from '../records'
import { AttemptHistory } from '../TaskEvidence'
import type { Issue, Project, Task } from '../types'
import { usePanel } from './context'
import { date, reviewReason } from './format'
import { Block, Rich } from './Panel'

const prefix = 'Changes requested · '

export function isRevision(issue: Issue) {
  return (
    issue.kind === 'review' &&
    !issue.proposalId &&
    !issue.acceptance &&
    typeof issue.closed === 'string' &&
    issue.closed.startsWith(prefix)
  )
}

function feedback(issue: Issue) {
  return issue.closed!.slice(prefix.length)
}

export function ReviewHistory({ task }: { task: Task }) {
  const { p, open } = usePanel()
  if (unique(p.tasks, task.id) !== task) return null
  // The project already lists newest issues first. Keep that order when
  // two requests have the same timestamp or identical reports.
  const previous = uniqueById(p.issues).filter((i) => i.task === task.id && isRevision(i))
  if (!previous.length) return null
  return (
    <details className="rd-deps rd-evidence">
      <summary>
        <MessageSquareReply size={15} />
        <span>Review history ({previous.length})</span>
        <span className="rd-muted rd-fill rd-ellipsis">{feedback(previous[0])}</span>
        <ChevronRight size={15} />
      </summary>
      <div className="rd-stack rd-tight">
        {previous.map((i) => (
          <button
            type="button"
            className="rd-row"
            key={i.id}
            onClick={() => open({ kind: 'issue', id: i.id })}
          >
            <span className="rd-fill">
              <span className="rd-muted">
                {unique(p.workers, i.worker)?.name || 'Agent unavailable'} ·{' '}
                {i.revisionReceipt ? 'Sent back ' + date(i.revisionReceipt.at) : 'Opened ' + date(i.at)}
              </span>
              <span className="rd-ellipsis">{feedback(i)}</span>
            </span>
            <ChevronRight size={15} />
          </button>
        ))}
      </div>
    </details>
  )
}

// Never use today's task owner, latest attempt or a matching answer to
// reconstruct an earlier review. A reassigned task retains its original run.
function revisionAttempt(p: Project, issue: Issue) {
  const receipt = issue.revisionReceipt
  if (!receipt?.attempt || !receipt.turn || !issue.task || unique(p.issues, issue.id) !== issue) return
  const run = completedAttempt(p, {
    task: issue.task,
    worker: issue.worker,
    attempt: receipt.attempt,
    turn: receipt.turn,
  })?.attempt
  if (
    !run ||
    (issue.turn != null && issue.turn !== run.turn) ||
    !timestamp(issue.at) ||
    !timestamp(receipt.at) ||
    !(run.endedAt <= issue.at && issue.at <= receipt.at) ||
    p.issues.some(
      (other) =>
        other !== issue &&
        other.task === issue.task &&
        isRevision(other) &&
        other.revisionReceipt?.attempt === run.id,
    )
  )
    return
  return run
}

export function RevisionRequest({ issue }: { issue: Issue }) {
  const { p, open } = usePanel()
  const receipt = issue.revisionReceipt
  const run = revisionAttempt(p, issue)
  const expected = receipt?.expected
  const reason = reviewReason(issue.reason, expected)
  return (
    <section className="rd-stack" aria-label="Revision request">
      <div className="rd-box">
        <Block label="Changes requested" text={feedback(issue)} />
        {receipt && <span className="rd-muted">Sent back {date(receipt.at)}</span>}
      </div>
      {reason && <Block label="Original request" text={reason} />}
      {typeof expected === 'string' && (
        <Block label="Expected outcome" text={expected || 'No expected outcome specified.'} />
      )}
      <div className="rd-stack rd-tight">
        <span className="rd-name">Worker report</span>
        {issue.result ? <Rich text={issue.result} /> : <span className="rd-muted">No result reported.</span>}
      </div>
      {run ? (
        <AttemptHistory p={p} open={open} attempts={[run]} commandTask={issue.task} />
      ) : (
        <p className="rd-muted">The original run could not be confirmed.</p>
      )}
    </section>
  )
}
