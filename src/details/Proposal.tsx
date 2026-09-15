import { useState } from 'react'
import { ArrowRight, GitFork, ShieldCheck } from 'lucide-react'
import { Avatar } from '../Avatar'
import { DecisionRequirements } from '../decision-gates'
import { validWorkflow, type Step } from '../missions/plan'
import { resolveProposal, type ProposalState } from '../missions/proposal'
import { specialistStage } from '../missions/specialistStage'
import { by } from '../model'
import type { Issue, Task } from '../types'
import { usePanel } from './context'
import { date } from './format'
import './proposal.css'

function Stages({ steps }: { steps: Step[] }) {
  const { p } = usePanel()
  const numbers = new Map(steps.map((stage, i) => [stage.id, i + 1]))
  return (
    <ol className="rd-stages" aria-label="Proposed stages">
      {steps.map((stage, i) => {
        const owner = by(p, stage.worker)
        const after = stage.deps.map(
          (id) =>
            'Stage ' +
            numbers.get(id) +
            (stage.codeDeps.includes(id) ? ' (code required)' : ' (result only)'),
        )
        return (
          <li className="rd-stack rd-tight" key={stage.id}>
            <div className="rd-inline">
              <span className="rd-stage-number">{i + 1}</span>
              <span className="rd-name">{stage.title}</span>
            </div>
            <div className="rd-inline rd-wrap rd-muted">
              {owner && <Avatar skin={owner.skin} size={22} />}
              <span>
                {owner?.name || 'Owner unavailable'}
                {owner?.archived && ' · Archived'}
              </span>
              {stage.review ? (
                <span className="rd-inline rd-stage-review">
                  <ShieldCheck size={14} />
                  Review required
                </span>
              ) : (
                <span>· No review required</span>
              )}
            </div>
            <dl>
              <dt>Depends on</dt>
              <dd>{after.join(' · ') || 'None'}</dd>
              <dt>Files</dt>
              <dd className="rd-copy">{stage.files || 'Unspecified'}</dd>
              <dt>Expected</dt>
              <dd className="rd-copy">{stage.expected || 'Unspecified'}</dd>
            </dl>
            {stage.context && (
              <details>
                <summary>Stage context</summary>
                <p className="rd-copy">{stage.context}</p>
              </details>
            )}
          </li>
        )
      })}
    </ol>
  )
}

type DecisionBlock = Extract<ProposalState, { kind: 'unavailable' }>['decisionBlock']

function Review({ task, id, block }: { task: Task; id: string; block: DecisionBlock }) {
  const { p, busy, open, run, close } = usePanel()
  const [confirm, setConfirm] = useState(false)
  return (
    <div className="rd-stack rd-tight">
      <DecisionRequirements
        p={p}
        task={task}
        open={open}
        busy={busy}
        onConfirm={(ref, revision) =>
          run('confirmDecision', {
            task: task.id,
            expectedAssignmentVersion: task.assignmentVersion,
            id: ref.id,
            previousRevision: ref.revision,
            revision,
          })
        }
      />
      {block && (
        <p className="rd-box rd-callout" role="alert">
          {block === 'missing'
            ? 'A required decision is missing or withdrawn. Decline this proposal and request a new plan.'
            : 'Review and confirm the latest decisions before opening the planner.'}
        </p>
      )}
      {confirm ? (
        <>
          <p>Declining cancels this planning task. No stages will start.</p>
          <div className="rd-inline rd-wrap rd-proposal-actions">
            <button
              type="button"
              className="rd-btn rd-fill"
              disabled={busy}
              onClick={() => setConfirm(false)}
            >
              Keep proposal
            </button>
            <button
              type="button"
              className="rd-danger rd-fill"
              disabled={busy}
              onClick={() => run('declineProposal', { task: task.id, id }, close)}
            >
              Confirm decline
            </button>
          </div>
        </>
      ) : (
        <>
          {!block && (
            <p className="rd-muted">
              Edit a separate draft and set a turn limit in the planner. Work starts only after you launch.
            </p>
          )}
          <div className="rd-inline rd-wrap rd-proposal-actions">
            <button
              type="button"
              className="rd-primary rd-fill"
              disabled={busy || !!block}
              onClick={() => open({ kind: 'missions', proposal: { task: task.id, id } })}
            >
              Edit and launch… <ArrowRight size={14} />
            </button>
            <button type="button" className="rd-btn" disabled={busy} onClick={() => setConfirm(true)}>
              Decline proposal
            </button>
          </div>
        </>
      )}
    </div>
  )
}

export function Proposal({ task, issue }: { task: Task; issue?: Issue }) {
  const { p, open } = usePanel()
  const plan = task.proposal
  if (!task.planOnly || !plan || !validWorkflow(plan) || (issue && issue.proposalId !== plan.id))
    return (
      <p className="rd-muted" role="status">
        The original proposal is unavailable.
      </p>
    )
  const state = resolveProposal(p, { task: task.id, id: plan.id })
  const block = state.kind === 'unavailable' ? state.decisionBlock : undefined
  // Only a decision conflict can be resolved in this panel. A closed Inbox
  // entry must never borrow another review's live actions.
  const review =
    !issue?.closed &&
    (state.kind === 'review' || block) &&
    p.issues.find(
      (i) => i.kind === 'review' && !i.closed && i.task === task.id && (!issue || i.id === issue.id),
    )
  const offer = review && specialistStage(plan)
  const unavailable = plan.steps.flatMap((step, index) => {
    const owner = by(p, step.worker)
    return !owner || owner.archived ? [index + 1] : []
  })
  const run = task.attempts?.findIndex((a) => a.id === plan.attempt) ?? -1
  return (
    <section aria-label="Mission proposal" className="rd-stack">
      <div className="rd-stack rd-tight">
        <div className="rd-inline rd-wrap">
          <GitFork size={16} />
          <strong className="rd-name">Mission proposal</strong>
          <span className="rd-muted">
            {plan.steps.length} {plan.steps.length === 1 ? 'stage' : 'stages'}
          </span>
        </div>
        <p className="rd-name rd-copy">{plan.goal}</p>
        <span className="rd-muted" title={plan.attempt}>
          Proposed by {by(p, plan.worker)?.name || 'an unavailable agent'} · {date(plan.at)}
          {run >= 0 && ' · Run ' + (run + 1)}
        </span>
      </div>
      {review ? (
        <>
          {!!unavailable.length && (
            <p className="rd-warn">
              Choose a new owner for {unavailable.length === 1 ? 'stage' : 'stages'} {unavailable.join(', ')}{' '}
              in the planner.
            </p>
          )}
          {offer && (
            <details className="rd-box">
              <summary>
                Optional specialist · Stage {plan.steps.indexOf(offer.stage) + 1} ·{' '}
                <bdi>{offer.suggestion.name}</bdi>
              </summary>
              <div className="rd-stack rd-tight">
                <strong>
                  {offer.suggestion.role} · {offer.stage.title}
                </strong>
                <p className="rd-copy">{offer.suggestion.reason}</p>
                {offer.suggestion.instructions && (
                  <p className="rd-copy">Instructions · {offer.suggestion.instructions}</p>
                )}
                <p className="rd-muted">
                  Review this suggestion in the planner. The proposed owner stays assigned unless you change
                  it.
                </p>
              </div>
            </details>
          )}
          <Review key={JSON.stringify([review.id, plan.id, block])} task={task} id={plan.id} block={block} />
        </>
      ) : state.kind === 'launched' ? (
        <div className="rd-inline rd-wrap rd-box rd-success">
          <span>Mission launched. These are the original proposed stages.</span>
          <button
            type="button"
            className="rd-btn"
            onClick={() => open({ kind: 'missions', id: state.mission })}
          >
            Open mission <ArrowRight size={14} />
          </button>
        </div>
      ) : (
        <p className="rd-muted" role="status">
          {plan.declinedAt
            ? 'Proposal declined · ' + date(plan.declinedAt)
            : task.status === 'cancelled'
              ? 'Planning task cancelled'
              : issue?.closed ||
                (state.kind === 'unavailable' ? state.reason : 'This proposal is no longer open for review.')}
        </p>
      )}
      <Stages steps={plan.steps} />
    </section>
  )
}
