import { useWakeAt } from '../attention/useAttention'
import { capacityPreview } from '../missions/capacityPreview.mjs'
import { capacityEvidence, draftAccountAdvice, type AccountDraft } from '../missions/compareAccounts'
import { unique } from '../records'
import type { DetailProps } from '../types'
import { useQuotaUpdates } from '../usage/quotaObservation'
import './role-account-advice.css'

type Props = Pick<DetailProps, 'p' | 'snapshot'> & { draft: AccountDraft; preview?: boolean }

const load = (count: number) => count + (count === 1 ? ' active turn' : ' active turns')

// The existing picker remains the only way to change a binding. Expiring
// quota evidence and refreshed rosters change this comparison independently.
export function RoleAccountAdvice({ p, snapshot, draft, preview }: Props) {
  useQuotaUpdates()
  const advice = draftAccountAdvice(p, draft, snapshot, Date.now())
  useWakeAt(Math.min(...(advice?.checks ?? []).map((c) => c.until ?? Infinity)))
  if (!advice || !snapshot) return null
  if (advice.wait) return <span className="rd-muted">{advice.wait}</span>
  const { first, lighter, checks, preferred } = advice
  if (!checks) return null
  const original = unique(snapshot.projects, p.id)!
  const capacity = capacityEvidence(capacityPreview(original, [], snapshot))
  const selected = (draft.accountId ?? 'default') === first?.id
  const role = draft.lead ? 'Lead' : 'Worker'
  return (
    <details className="rd-account-advice">
      <summary>
        {first ? (
          <>
            {selected ? 'Selected match' : 'Suggested account'} · <bdi>{first.name}</bdi>
          </>
        ) : (
          'No matching approved account'
        )}
      </summary>
      {first && (
        <div>
          {first.id === preferred ? role + ' preference' : 'First eligible in approved order'} ·{' '}
          {first.reason} · {load(first.active)}
        </div>
      )}
      {lighter && (
        <div>
          Less active · <bdi>{lighter.name}</bdi> · {load(lighter.active)}
        </div>
      )}
      <div>{capacity}</div>
      {checks
        .filter((c) => c !== first)
        .map((c, index) => (
          <div key={index}>
            <bdi>{c.name}</bdi> · {c.id === preferred && role + ' preference · '}
            {c.reason}
            {c.match && ' · ' + load(c.active)}
          </div>
        ))}
      <div>
        {preview ? 'Choose the account in Add agent.' : 'Use the account list to change the selection.'}{' '}
        Suggestions do not reserve capacity.
      </div>
    </details>
  )
}
