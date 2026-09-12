import { useQuotaUpdates } from '../usage/quotaObservation'
import { useWakeAt } from '../attention/useAttention'
import type { DetailProps, Worker } from '../types'
import type { Step } from './plan'
import { accountAdvice } from './compareAccounts'

export type AdviceControls = {
  steps: Step[]
  pinned: string[]
  toggle: (key: string) => void
}

type Props = Pick<DetailProps, 'p' | 'snapshot'> &
  AdviceControls & {
    worker: Worker
    stages: number[]
    name: string
  }

export function AccountAdvice({ p, snapshot, worker, stages, name, steps, pinned, toggle }: Props) {
  useQuotaUpdates()
  const bound = worker.accountId ?? 'default'
  const rows = stages.map((stage) => {
    const key = JSON.stringify([p.id, steps[stage - 1].id, worker.id, bound])
    return { key, stage, pin: pinned.includes(key) }
  })
  const comparing = rows.filter((row) => !row.pin)
  const { first, checks, wait } = accountAdvice(p, worker, snapshot, Date.now())
  useWakeAt(Math.min(...(checks ?? []).map((c) => c.until ?? Infinity)))
  return (
    <div className="ms-account-advice">
      <div className="ms-account-pins">
        {rows.map(({ key, stage, pin }) => (
          <label key={key}>
            <input type="checkbox" checked={pin} onChange={() => toggle(key)} />
            Pin stage {stage} to <bdi>{name}</bdi>
          </label>
        ))}
      </div>
      {!comparing.length ? (
        <span>Pinned for this preview. No alternatives.</span>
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
                  · First approved match · {first.reason}
                  {first.id !== bound &&
                    ' · To change accounts, manually choose or add an agent with these settings.'}
                </>
              ))}
          </div>
          {!!checks?.length && !checks[0].match && (
            <div className="ms-muted">
              Skipped <bdi>{checks[0].name}</bdi> · {checks[0].reason}
            </div>
          )}
          {!!checks?.length && (
            <details>
              <summary>Review approved order</summary>
              {checks.map((c, i) => (
                <div key={c.id}>
                  {i + 1}. <bdi>{c.name}</bdi> · {c.reason}
                </div>
              ))}
            </details>
          )}
        </>
      )}
    </div>
  )
}
