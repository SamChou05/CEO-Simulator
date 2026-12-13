import { useQuotaUpdates } from '../usage/quotaObservation'
import { useWakeAt } from '../attention/useAttention'
import type { DetailProps, Worker, Project, Snapshot } from '../types'
import { accountPinKey } from './useDraftAccountPins'
import type { Step } from './plan'
import { accountAdvice } from './compareAccounts'
import { ownerSuggestion, type OwnerSuggestion } from './ownerSuggestion'
import { ReviewSuggestion } from './ReviewSuggestion'
import { agentAvailability, agentRoster } from './agentAvailability'

// All preview owners share one immutable project snapshot. Index its
// queues once, even when many stages are open or the draft changes.
const rosters = new WeakMap<Project, { snapshot: Snapshot; roster: ReturnType<typeof agentRoster> }>()
function roster(p: Project, snapshot: Snapshot) {
  let entry = rosters.get(p)
  if (entry?.snapshot !== snapshot) {
    entry = { snapshot, roster: agentRoster(p, snapshot) }
    rosters.set(p, entry)
  }
  return entry.roster
}

export type AdviceControls = {
  steps: Step[]
  turnLimit?: number | string
  temporary?: boolean
  conflict?: boolean
  disabled?: boolean
  pinned: string[]
  toggle: (key: string) => void
  switchReview?: {
    revision: string
    active?: string
    review: (id?: string) => void
    apply: (suggestion: OwnerSuggestion) => boolean
  }
}

type Props = Pick<DetailProps, 'p' | 'snapshot'> &
  AdviceControls & {
    worker: Worker
    stages: number[]
    name: string
  }

export function AccountAdvice({
  p,
  snapshot,
  worker,
  stages,
  name,
  steps,
  turnLimit,
  pinned,
  toggle,
  disabled,
  switchReview,
}: Props) {
  useQuotaUpdates()
  const bound = worker.accountId ?? 'default'
  const rows = stages.map((stage) => {
    const key = accountPinKey(p.id, steps[stage - 1].id, worker)
    return { key, stage, pin: pinned.includes(key) }
  })
  const comparing = rows.filter((row) => !row.pin)
  const now = Date.now()
  const { first, checks, wait, preferred } = accountAdvice(p, worker, snapshot, now)
  const preference = worker.lead === true ? 'Lead preference' : 'Worker preference'
  const skipped = preferred ?? checks?.[0]
  const availability =
    first && checks && snapshot && comparing.length
      ? agentAvailability(p, snapshot, worker, checks, roster(p, snapshot), {
          steps,
          turnLimit,
          stages: comparing.map((row) => row.stage),
        })
      : undefined
  const { primary, alternative, conflict } = availability ?? {}
  const suggestion =
    switchReview &&
    (!switchReview.active || switchReview.active === worker.id) &&
    !disabled &&
    snapshot &&
    checks &&
    availability
      ? ownerSuggestion(p, snapshot, worker, steps, stages, pinned, now, {
          comparison: { checks, availability },
          turnLimit,
        })
      : undefined
  useWakeAt(Math.min(...(checks ?? []).map((c) => c.until ?? Infinity)))
  return (
    <div className="ms-account-advice">
      <div className="ms-account-pins">
        {rows.map(({ key, stage, pin }) => (
          <label key={key}>
            <input type="checkbox" disabled={disabled} checked={pin} onChange={() => toggle(key)} />
            Pin stage {stage} to <bdi>{name}</bdi>
          </label>
        ))}
      </div>
      {!comparing.length ? (
        <span>Pinned for this preview. Alternatives hidden.</span>
      ) : (
        <>
          <div role="status">
            {comparing.length !== rows.length && 'Unpinned stages only · '}
            {wait ||
              (!first ? (
                'No confirmed match among approved accounts.'
              ) : (
                <>
                  <strong>
                    {first.id === bound ? 'Keep ' : 'Consider '}
                    <bdi>{first.name}</bdi>
                  </strong>{' '}
                  · {first === preferred ? preference : 'First approved match'} · {first.reason}
                  <div className="ms-muted">
                    {primary ? (
                      <>
                        <bdi>{primary.name}</bdi> · {primary.reason || 'Idle queue'}
                      </>
                    ) : worker.lead ? (
                      'No matching lead here. Review lead assignment.'
                    ) : (
                      'No matching worker here. Choose or add one with these settings.'
                    )}
                    {alternative && (
                      <>
                        {' '}
                        · Idle alternative · <bdi>{alternative.agent}</bdi> on{' '}
                        <bdi>{alternative.account}</bdi>
                      </>
                    )}
                    {availability?.separateFrom && (
                      <> · Keeps stage {availability.separateFrom} on a separate queue</>
                    )}
                    {conflict && (
                      <>
                        {' '}
                        · <bdi>{conflict.name}</bdi> · {conflict.reason}
                      </>
                    )}
                  </div>
                </>
              ))}
          </div>
          {skipped && !skipped.match && (
            <div className="ms-muted">
              Skipped <bdi>{skipped.name}</bdi> · {preferred && preference + ' · '}
              {skipped.reason}
            </div>
          )}
          {suggestion && switchReview && (
            <ReviewSuggestion
              key={switchReview.revision}
              p={p}
              steps={steps}
              suggestion={suggestion}
              apply={switchReview.apply}
              snapshot={snapshot}
              onReviewing={(open) => switchReview.review(open ? worker.id : undefined)}
            />
          )}
          {!!checks?.length && (
            <details>
              <summary>{preferred ? 'Review comparison order' : 'Review approved order'}</summary>
              <div className="ms-muted">
                Matches use lead or worker status, model and effort. An idle queue doesn’t guarantee a start.
              </div>
              {checks.map((c, i) => (
                <div key={c.id}>
                  {i + 1}. <bdi>{c.name}</bdi> · {c === preferred && preference + ' · '}
                  {c.reason}
                  {availability?.matches.get(c.id)?.map((agent, index) => (
                    <div key={index} className="ms-muted">
                      <bdi>{agent.name}</bdi> · {agent.reason || 'Idle queue'}
                    </div>
                  ))}
                </div>
              ))}
            </details>
          )}
        </>
      )}
    </div>
  )
}
