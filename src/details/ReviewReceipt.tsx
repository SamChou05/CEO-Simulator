import { useId } from 'react'
import { CheckCircle2, ExternalLink, GitCommitHorizontal } from 'lucide-react'
import { PullDelivery } from '../github/PullDelivery'
import { finalCheck } from '../checks/attemptCheck'
import { RunHistory } from '../checks/RunHistory'
import { AttemptHistory } from '../TaskEvidence'
import type { Issue } from '../types'
import { decisionById, textAt, validRevision as valid } from './decisionHistory'
import { DelegatedEvidence } from './DelegatedEvidence'
import { usePanel } from './context'
import { Block, Rich } from './Panel'
import { AntigravityReview } from './AntigravityReview'
import { ReviewedText } from './ReviewedText'
import { CodeBranch } from './ClaudeCode'
import { ReviewHistory } from './ReviewHistory'

type RecordedDecision = NonNullable<Issue['acceptance']>['decisions'][number]
function Decision({ entry }: { entry: RecordedDecision }) {
  const { p, open } = usePanel()
  const description = useId()
  const { id, pinnedRevision, currentRevision, reason } = entry
  const note = reason === 'missing' ? undefined : decisionById(p.notes, id)
  const pin = textAt(note, pinnedRevision)
  const atReview = reason === 'revised' && textAt(note, currentRevision)
  const status =
    reason === 'missing'
      ? 'Missing'
      : reason === 'withdrawn'
        ? 'Withdrawn' + (valid(currentRevision) ? ' v' + currentRevision : '')
        : valid(currentRevision)
          ? 'v' + currentRevision + (reason === 'revised' ? ' · Revised' : '')
          : 'Version unknown'
  return (
    <article className="rd-box">
      <div className="rd-inline rd-wrap">
        <strong>{valid(pinnedRevision) ? 'Pinned v' + pinnedRevision : 'Pin unknown'}</strong>
        {note && (
          <button
            type="button"
            className="rd-link"
            aria-describedby={description}
            onClick={() => open({ kind: 'brief', id })}
          >
            Open decision <ExternalLink size={12} />
          </button>
        )}
      </div>
      <p id={description} className="rd-copy">
        {pin || 'Decision ' + id + ' · Pinned text unavailable'}
      </p>
      <div className={reason === 'current' ? 'rd-muted' : 'dg-previous'}>
        <strong>At acceptance · {status}</strong>
        {reason === 'revised' && (
          <p className="rd-copy">{atReview || 'Text unavailable for this version.'}</p>
        )}
      </div>
    </article>
  )
}

export function ReviewReceipt({ issue }: { issue: Issue }) {
  const { p, open } = usePanel()
  const receipt = issue.acceptance
  if (!receipt)
    return (
      <section className="rd-box" aria-label="Review receipt">
        <Block label="Recorded response" text={issue.closed || ''} />
        <p className="rd-muted">
          No acceptance record was saved. The time, run, revision and decision versions are unknown.
        </p>
      </section>
    )

  const { at, attempt, revision, decisions } = receipt
  const accepted = new Date(at)
  // A later retry, reassignment or unrelated checkout cannot supply the
  // accepted run. An incomplete receipt stays incomplete.
  const tasks = p.tasks.filter((task) => task.id === issue.task)
  const runs = tasks.length === 1 && attempt ? tasks[0].attempts?.filter((a) => a.id === attempt) : undefined
  const run =
    runs?.length === 1 &&
    runs[0].worker === issue.worker &&
    runs[0].status === 'completed' &&
    (!revision || !runs[0].after?.revision || runs[0].after.revision === revision)
      ? runs[0]
      : undefined
  const checked = receipt.finalCheck && finalCheck(p, issue, run)
  return (
    <section className="rd-stack" aria-label="Review receipt">
      <div className="rd-box rd-success rd-tight">
        <strong className="rd-inline">
          <CheckCircle2 size={15} />
          Result accepted
        </strong>
        {Number.isFinite(at) && Number.isFinite(accepted.getTime()) ? (
          <time
            dateTime={accepted.toISOString()}
            title={accepted.toISOString()}
            style={{ margin: 0, color: 'inherit', whiteSpace: 'normal', fontSize: 12 }}
          >
            {accepted.toLocaleString([], { dateStyle: 'medium', timeStyle: 'long' })}
          </time>
        ) : (
          'Acceptance time unavailable'
        )}
      </div>
      {checked ? (
        <section className="rd-box rd-outline tc-checks" aria-label="Accepted final check">
          <strong className="rd-name">Final check passed at acceptance</strong>
          <RunHistory p={p} runs={[checked]} />
        </section>
      ) : (
        !p.demo && (
          <p className="rd-muted">
            {receipt.finalCheck
              ? 'Final check evidence unavailable.'
              : 'No final check recorded at acceptance.'}
          </p>
        )
      )}
      {issue.claudeChange ? (
        <CodeBranch issue={issue} />
      ) : (
        checked && <PullDelivery key={issue.id + ':' + checked.id} issue={issue} />
      )}
      <div className="rd-stack rd-tight">
        <span>Attempt {attempt ? <code>{attempt}</code> : 'not recorded'}</span>
        <span>
          <GitCommitHorizontal size={14} aria-hidden="true" /> Observed revision{' '}
          {revision ? <code>{revision}</code> : 'not recorded'}
        </span>
        {run ? (
          <AttemptHistory p={p} open={open} attempts={[run]} commandTask={issue.task} />
        ) : (
          attempt && <span className="rd-muted">Run details unavailable.</span>
        )}
      </div>
      {issue.result ? (
        <details className="rd-output">
          <summary>Reviewed result</summary>
          <Rich text={issue.result} />
        </details>
      ) : (
        <p className="rd-muted">Reviewed result unavailable.</p>
      )}
      {run && issue.result && (
        <ReviewedText key={JSON.stringify([p.id, issue.id, run.id, issue.result])} issue={issue} />
      )}
      {run && issue.result && (
        <AntigravityReview key={JSON.stringify([issue.id, run.id, issue.result])} issue={issue} />
      )}
      {run && <DelegatedEvidence issue={issue} run={run} />}
      {tasks.length === 1 && <ReviewHistory task={tasks[0]} />}
      <div className="rd-stack rd-tight dg-required">
        <h4 className="rd-name">Decisions at acceptance</h4>
        {!Array.isArray(decisions) ? (
          <span className="rd-muted">Decision versions unknown.</span>
        ) : decisions.length ? (
          decisions.map((entry, index) => <Decision key={index} entry={entry} />)
        ) : (
          <span className="rd-muted">No decisions were pinned.</span>
        )}
      </div>
    </section>
  )
}
