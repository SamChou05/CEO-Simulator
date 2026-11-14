import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight, GitPullRequestArrow, ShieldCheck } from 'lucide-react'
import { agentLabels } from '../agentLabel'
import { pairPlan } from '../pairPlan'
import { uniqueById } from '../records'
import type { Project } from '../types'
import { reviewPlan, type ReviewSetup } from './buildReview'
import type { Plan } from './plan'
import './ReviewStarter.css'

type Props = {
  p: Project
  plan: Plan
  update: (next: Plan) => boolean
  current: () => boolean
  applied?: () => void
}

// Reuse the same draft-only action from Templates and the visual editor.
export function ReviewStarter(props: Props) {
  const [open, show] = useState(false)
  return (
    <>
      <button
        type="button"
        className="btn"
        aria-haspopup="dialog"
        disabled={!!props.plan.decisionRefs?.length}
        onClick={() => show(true)}
      >
        <GitPullRequestArrow size={15} aria-hidden="true" /> Review and revise
      </button>
      {open && <Setup {...props} close={() => show(false)} />}
    </>
  )
}

function Setup({ p, plan, current, update, applied, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const agents = uniqueById(p.workers).filter(
    (w) => !w.archived && w.provider !== 'claude' && !w.threadAccountMismatch,
  )
  const labels = agentLabels(p.workers)
  const [original] = useState(plan)
  const [choices, choose] = useState<ReviewSetup>(() => {
    const builder = agents.find((w) => w.id === plan.steps[0].worker)?.id ?? agents[0]?.id ?? ''
    const others = agents.filter((w) => w.id !== builder)
    const reviewer = others.find((w) => w.id === plan.steps[1]?.worker)?.id ?? others[0]?.id ?? ''
    return { builder, reviewer, rounds: 1 }
  })
  const { builder, reviewer, rounds } = choices
  const pair = pairPlan(p, builder, reviewer)?.pairPlan
  const [warning, warn] = useState('')
  const stale = original !== plan
  const first = plan.steps[0]
  const replace = plan.steps.length > 1
  const approveBuild = first.deps.length ? p.defaultReview : first.review
  const approval = approveBuild
    ? p.defaultReview
      ? 'You approve every stage.'
      : 'You approve the build and each review.'
    : p.defaultReview
      ? 'You approve each review and revision.'
      : 'You approve each review, including the final one.'
  const problem =
    warning ||
    (stale
      ? 'The draft changed. Close and reopen this preview to check the latest plan.'
      : agents.length < 2
        ? 'An independent review needs two active agents who can work on missions.'
        : !pair
          ? 'Check the project and select two available agents.'
          : '')

  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])

  function pick(role: 'builder' | 'reviewer', id: string) {
    // With two agents selecting the other one swaps their roles.
    const other = role === 'builder' ? 'reviewer' : 'builder'
    choose({ ...choices, [role]: id, [other]: id === choices[other] ? choices[role] : choices[other] })
  }
  function apply() {
    if (problem) return
    const next = reviewPlan(p, plan, choices)
    if (!next || !current() || !update(next)) {
      warn('Could not update this draft. Close and check the plan before trying again.')
      return
    }
    close()
    applied?.()
  }
  return (
    <dialog
      ref={dialog}
      className="ms-review-starter"
      aria-labelledby={heading}
      onCancel={close}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          close()
        }
      }}
    >
      <h3 className="ms-row" id={heading}>
        <GitPullRequestArrow size={18} aria-hidden="true" /> Review and revise
      </h3>
      {problem ? (
        <p className="ms-danger" role="alert">
          {problem}
        </p>
      ) : (
        <p className="ms-muted">
          {first.deps.length
            ? 'Replaces all stages and their account pins.'
            : replace
              ? 'Uses stage 1 as the build and replaces all later stages and their account pins.'
              : 'Uses stage 1 as the build.'}{' '}
          Keeps the goal and turn limit. Nothing runs until launch.
          {plan.source && (first.deps.length || plan.source.stepId !== first.id)
            ? ' Choose the GitHub recipient again.'
            : ''}
        </p>
      )}
      <div className="ms-row ms-review-owners">
        {(['builder', 'reviewer'] as const).map((role) => (
          <label className="ms-field" key={role}>
            {role === 'builder' ? 'Builder' : 'Independent reviewer'}
            <select
              value={agents.some((w) => w.id === choices[role]) ? choices[role] : ''}
              onChange={(e) => pick(role, e.target.value)}
            >
              <option value="" disabled>
                Choose an agent
              </option>
              {agents.map((w) => (
                <option key={w.id} value={w.id}>
                  {labels.get(w.id) ?? w.name} · {w.role}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <div className="ms-row ms-wrap ms-review-rounds">
        <strong>Review rounds</strong>
        <div role="group" aria-label="Review rounds" className="ms-switch">
          {([1, 2] as const).map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={n === rounds}
              onClick={() => choose({ ...choices, rounds: n })}
            >
              {n === 1 ? '1 round' : '2 rounds'}
            </button>
          ))}
        </div>
      </div>
      <div className="ms-review-path" aria-live="polite">
        <ol className="ms-row ms-wrap" aria-label="Stage order">
          {['Build', 'Review', 'Revise', ...(rounds === 2 ? ['Review', 'Revise'] : []), 'Final review'].map(
            (label, i) => (
              <li className="ms-row" key={i}>
                {!!i && <ArrowRight size={14} aria-hidden="true" />} {label}
              </li>
            ),
          )}
        </ol>
        <p className="ms-row ms-muted">
          <ShieldCheck size={15} aria-hidden="true" />
          {approval}
        </p>
      </div>
      <p>Even with no findings, the builder reports why no edits were needed.</p>
      {pair?.separate && (
        <p className="ms-caution">
          Each review needs a verified commit in the reviewer’s separate checkout. Without a new commit, the
          next review waits. Relay won’t merge changes.
        </p>
      )}
      <div className="ms-row ms-wrap ms-review-actions">
        <button className="btn" type="button" onClick={close}>
          Cancel
        </button>
        <button
          key={JSON.stringify([plan.missionId, choices, pair?.address, p.defaultReview])}
          className="btn primary"
          type="button"
          disabled={!!problem}
          onClick={apply}
        >
          {replace ? 'Replace stages' : 'Use ' + (2 + rounds * 2) + ' stages'}
        </button>
      </div>
    </dialog>
  )
}
