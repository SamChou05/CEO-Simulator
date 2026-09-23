import { useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react'
import { agentName } from '../details/moveEndpoint'
import type { Project, Snapshot, Worker } from '../types'
import { OwnerSettings } from './OwnerReview'
import type { OwnerSuggestion } from './ownerSuggestion'
import type { Step } from './plan'
import './ReviewSuggestion.css'

type Props = {
  p: Project
  steps: Step[]
  suggestion: OwnerSuggestion
  snapshot?: Snapshot
  apply: (suggestion: OwnerSuggestion) => boolean
  disabled?: boolean
  onReviewing?: (open: boolean) => void
}

function Owner({
  p,
  worker,
  account,
  label,
}: {
  p: Project
  worker: Worker
  account: string
  label: 'From' | 'To'
}) {
  const branch = worker.cwd ? worker.branch : p.branch
  const { model, effort } = worker.nextSettings ?? {}
  return (
    <div>
      <strong>
        {label} · <bdi>{agentName(p, worker)}</bdi>
      </strong>
      {' · '}
      <bdi>{worker.role}</bdi>
      {worker.lead && ' · Team lead'}
      <div>
        Account <bdi>{account}</bdi> · <bdi>{model || 'Model unknown'}</bdi> ·{' '}
        {effort ? effort + ' reasoning' : 'Reasoning unknown'}
      </div>
      <div className="ms-muted" dir="ltr">
        <bdi>{branch || 'Branch unknown'}</bdi> · <bdi>{worker.cwd || p.cwd || 'Checkout unknown'}</bdi>
      </div>
      {worker.effortHold && <div className="ms-caution">On hold · {worker.effortHold}</div>}
    </div>
  )
}

export function ReviewSuggestion({ p, steps, suggestion, apply, disabled, onReviewing, snapshot }: Props) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const [review, setReview] = useState<OwnerSuggestion>()
  const [notice, setNotice] = useState('')
  const notify = useEffectEvent((open: boolean) => onReviewing?.(open))
  useLayoutEffect(() => {
    if (!review) return
    notify(true)
    trigger.current?.scrollIntoView({ block: 'start' })
    // The native accounts disclosure can close without unmounting its children.
    const accounts = trigger.current?.closest('details')
    const collapse = () => {
      if (!accounts?.open) setReview(undefined)
    }
    accounts?.addEventListener('toggle', collapse)
    return () => {
      accounts?.removeEventListener('toggle', collapse)
      notify(false)
    }
  }, [review])
  const { from, to, stages, stamp } = suggestion
  const available =
    !p.demo &&
    !p.activityStale &&
    !p.storageHold &&
    stamp &&
    from.missionVersion &&
    to.missionVersion &&
    from.id !== to.id &&
    stages.length > 0 &&
    stages.every((n) => steps[n - 1]?.worker === from.id)
  // Discard the confirmation even if an earlier stamp later reappears.
  if (review && (!available || disabled || review.stamp !== stamp)) {
    setReview(undefined)
    setNotice('Suggestion changed. Review again before applying.')
  }
  if (!available) return null
  const pinned = steps.flatMap((step, i) =>
    step.worker === from.id && !stages.includes(i + 1) ? [i + 1] : [],
  )
  function close(message = '') {
    setReview(undefined)
    setNotice(message)
    trigger.current?.focus()
  }
  return (
    <div
      className="ms-review-switch"
      onKeyDown={(e) => {
        if (review && e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          close()
        }
      }}
    >
      <button
        type="button"
        className="ms-link"
        ref={trigger}
        disabled={disabled}
        aria-expanded={!!review}
        aria-controls={review ? id : undefined}
        onClick={() => {
          if (review) return close()
          setNotice('')
          setReview(suggestion)
        }}
      >
        Review switch
      </button>
      {notice && (
        <div role="status" className="ms-caution">
          {notice}
        </div>
      )}
      {review && (
        <section id={id} aria-label="Draft owner switch">
          <div>Draft only · Permissions unverified</div>
          <div className="ms-switch-owners">
            <Owner p={p} label="From" worker={from} account={suggestion.fromAccount} />
            <Owner p={p} label="To" worker={to} account={suggestion.toAccount} />
          </div>
          <div>
            {stages.map((n) => (
              <div key={n}>
                <strong>Stage {n}</strong> · <bdi>{steps[n - 1].title || 'Untitled'}</bdi>
              </div>
            ))}
          </div>
          {!!pinned.length && (
            <div className="ms-muted">
              Pinned {pinned.length === 1 ? 'stage' : 'stages'} {pinned.join(', ')}{' '}
              {pinned.length === 1 ? 'stays' : 'stay'} with the current owner.
            </div>
          )}
          {snapshot && (to.lead || to.instructions || to.goal?.text) && (
            <details>
              <summary>Review the new owner’s settings{to.lead && ' and delegation'}</summary>
              <OwnerSettings p={p} worker={to} snapshot={snapshot} />
            </details>
          )}
          <div className="ms-switch-actions">
            <button type="button" className="ms-link" onClick={() => close()}>
              Keep owner
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={disabled}
              onClick={() =>
                close(apply(review) ? '' : 'Switch not applied. Review the latest draft and try again.')
              }
            >
              Apply to draft
            </button>
          </div>
        </section>
      )}
    </div>
  )
}
