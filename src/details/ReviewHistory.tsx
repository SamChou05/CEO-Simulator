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

function attemptLabel(match: ReturnType<typeof revisionAttempt>) {
  if (!match) return null
  return (
    <>
      <strong className="rd-name">Attempt {match.number}</strong> ·{' '}
    </>
  )
}

export function ReviewHistory({ task }: { task: Task }) {
  const { p, open } = usePanel()
  if (task.planOnly || task.proposal || unique(p.tasks, task.id) !== task) return null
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
              <span className="rd-ellipsis">
                {attemptLabel(revisionAttempt(p, i))}
                <bdi>{feedback(i)}</bdi>
              </span>
              <span className="rd-muted">
                <bdi>{unique(p.workers, i.worker)?.name || 'Agent unavailable'}</bdi> ·{' '}
                {i.revisionReceipt ? 'Sent back ' + date(i.revisionReceipt.at) : 'Opened ' + date(i.at)}
              </span>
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
  if (!receipt?.attempt || !receipt.turn || !issue.task) return
  const match = completedAttempt(p, {
    task: issue.task,
    worker: issue.worker,
    attempt: receipt.attempt,
    turn: receipt.turn,
  })
  if (!match) return
  const { task, attempt: run } = match
  if (
    (issue.turn != null && issue.turn !== run.turn) ||
    !timestamp(issue.at) ||
    !timestamp(receipt.at) ||
    !(run.endedAt <= issue.at && issue.at <= receipt.at) ||
    p.issues.some(
      (other) =>
        other !== issue &&
        other.task === issue.task &&
        other.kind === 'review' &&
        (other.revisionReceipt?.attempt === run.id ||
          other.revisionReceipt?.turn === run.turn ||
          other.acceptance?.attempt === run.id),
    )
  )
    return
  // Use the stored run itself, counting failed and unreviewed attempts too.
  return { run, number: task.attempts.indexOf(run) + 1 }
}

export function RevisionRequest({ issue }: { issue: Issue }) {
  const { p, open } = usePanel()
  if (unique(p.issues, issue.id) !== issue)
    return <p className="rd-muted">This revision request is ambiguous.</p>
  const receipt = issue.revisionReceipt
  const match = revisionAttempt(p, issue)
  const expected = receipt?.expected
  const reason = reviewReason(issue.reason, expected)
  return (
    <section className="rd-stack" aria-label="Revision request">
      <div className="rd-box">
        <Block label="Changes requested" text={feedback(issue)} />
        {receipt && (
          <span className="rd-muted">
            {attemptLabel(match)}
            Sent back {date(receipt.at)}
          </span>
        )}
      </div>
      {reason && <Block label="Original request" text={reason} />}
      {typeof expected === 'string' && (
        <Block label="Expected outcome" text={expected || 'No expected outcome specified.'} />
      )}
      <div className="rd-stack rd-tight">
        <span className="rd-name">Worker report</span>
        {issue.result ? <Rich text={issue.result} /> : <span className="rd-muted">No result reported.</span>}
      </div>
      {match ? (
        <AttemptHistory p={p} open={open} attempts={[match.run]} commandTask={issue.task} />
      ) : (
        <p className="rd-muted">The original run could not be confirmed.</p>
      )}
    </section>
  )
}
