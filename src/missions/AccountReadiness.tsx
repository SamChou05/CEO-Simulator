import { loginChange } from '../work/loginChange.mjs'
import { useState } from 'react'
import { agentName } from '../details/moveEndpoint'
import { unique } from '../records'
import type { DetailProps } from '../types'
import { accountMismatch, missionRestriction, type capacityPreview } from './capacityPreview.mjs'
import { AccountAdvice, type AdviceControls } from './AccountAdvice'
import { capacityEvidence } from './compareAccounts'
import './AccountReadiness.css'

type Props = AdviceControls &
  Pick<DetailProps, 'p' | 'snapshot'> & {
    info: ReturnType<typeof capacityPreview>
  }

function listed(selection: string, options?: string[]) {
  if (!options?.length) return 'Support unknown'
  return options.includes(selection) ? 'Listed' : 'Not listed'
}

export function AccountReadiness({ p, snapshot, info, ...controls }: Props) {
  const [expanded, expand] = useState(false)
  if (p.demo || !info.owners.length) return null
  const suggest = !!p.accountRecommendations?.order.length
  const accounts = snapshot?.accounts ?? []
  const stale = p.activityStale ? 'Stale snapshot' : p.storageHold ? 'Storage hold' : undefined
  const rows = info.owners.map(({ worker, stages }) => {
    const id = worker.accountId ?? 'default'
    // The host catalog describes Default only. A missing pool entry must
    // never inherit the model list or connection of a different account.
    const single = id === 'default' && !accounts.length
    const account = unique(accounts, id)
    const mismatch = accountMismatch(worker, account)
    const catalog = mismatch ? undefined : single ? snapshot : account
    const name = mismatch ? 'Saved account' : account?.name || (id === 'default' ? 'Default' : id)
    const accountHold = info.accountHolds.get(worker.id)
    const restriction = missionRestriction(worker)
    const connected = !stale && !accountHold && !restriction && catalog?.online && catalog.signedIn
    let status = 'Connection unknown'
    if (stale) status = stale
    else if (mismatch) status = mismatch
    else if (snapshot && !catalog) status = 'Unavailable'
    else if (catalog?.accountChanged === true) status = loginChange.label
    else if (catalog?.online === false) status = 'Offline'
    else if (catalog?.signedIn === false) status = 'Signed out'
    else if (restriction) status = restriction
    else if (connected) status = 'Signed in'
    // Current turns and saved preferences can differ from the projected
    // settings for a new stage. Never fill an absent setting from defaults.
    const { model, effort } = mismatch ? {} : (worker.nextSettings ?? {})
    const models = connected ? catalog.models : undefined
    const support = model
      ? listed(
          model,
          models?.map((m) => m.id),
        )
      : 'Model unknown'
    const reasoning = effort && listed(effort, unique(models ?? [], model)?.efforts)
    return {
      worker,
      stages,
      name,
      status,
      connected,
      model,
      support,
      effort,
      reasoning,
      hold: !mismatch && worker.effortHold,
    }
  })
  const unavailable = rows.filter((r) => !r.connected).length
  const held = rows.filter(({ hold }) => hold).length
  const missing = rows.filter((r) => r.support === 'Not listed' || r.reasoning === 'Not listed').length
  return (
    <details className="ms-accounts" onToggle={(event) => expand(event.currentTarget.open)}>
      <summary>
        Accounts &amp; models
        <span className={unavailable || missing || held ? 'ms-caution' : 'ms-muted'}>
          {' · '}
          {rows.length} {rows.length === 1 ? 'owner' : 'owners'}
          {stale ? ' · Status unconfirmed' : unavailable > 0 && ' · ' + unavailable + ' unconfirmed'}
          {!stale && held > 0 && ' · ' + held + ' held by effort policy'}
          {missing > 0 && ' · ' + missing + ' with unlisted settings'}
        </span>
      </summary>
      {suggest && (
        <p className="ms-muted">
          {controls.switchReview
            ? 'Switching owners changes only this draft. Agent accounts stay the same. No work starts until launch.'
            : 'Suggestions only. Launch keeps the selected agents.'}{' '}
          {controls.temporary === undefined
            ? 'Pins hide alternatives for this preview.'
            : 'Pins hide alternatives for this draft in this browser. They never switch accounts and are excluded from templates, JSON and launch requests.'}{' '}
          {controls.temporary && (
            <span role="status" className="ms-caution">
              Pin storage unavailable. Changes stay in this tab until reload. Earlier pins may return.{' '}
            </span>
          )}
          {controls.conflict && (
            <span role="status" className="ms-caution">
              A pin is for a different owner or account. Refresh before changing pins.{' '}
            </span>
          )}
          {capacityEvidence(info)}. Slots are shared across accounts.
        </p>
      )}
      <ul aria-label="Selected owners and accounts">
        {rows.map(({ worker, stages, name, status, connected, model, support, effort, reasoning, hold }) => (
          <li key={worker.id}>
            <span>
              <strong>
                <bdi>{agentName(p, worker)}</bdi>
              </strong>{' '}
              · {stages.length === 1 ? 'Stage' : 'Stages'} {stages.join(', ')}
            </span>
            <span className={connected ? undefined : 'ms-caution'}>
              <bdi>{name}</bdi> · {status}
            </span>
            <div>
              <span className={support === 'Not listed' ? 'ms-caution' : undefined}>
                {model && (
                  <>
                    <bdi>{model}</bdi> ·{' '}
                  </>
                )}
                {support}
              </span>
              {effort ? (
                <div className={reasoning === 'Not listed' ? 'ms-caution' : 'ms-muted'}>
                  <bdi>{effort}</bdi> reasoning · {reasoning}
                </div>
              ) : (
                <div className="ms-muted">Reasoning unknown</div>
              )}
              {hold && (
                <div className="ms-caution">
                  {stale ? 'Last reported effort hold' : 'Effort policy hold'} · {hold}
                </div>
              )}
            </div>
            {suggest && (
              <AccountAdvice
                {...controls}
                switchReview={expanded ? controls.switchReview : undefined}
                p={p}
                snapshot={snapshot}
                worker={worker}
                stages={stages}
                name={name}
              />
            )}
          </li>
        ))}
      </ul>
      <p className="ms-muted">
        Next-turn settings reflect the latest snapshot. A listing doesn’t guarantee access.{' '}
        {suggest
          ? 'Permissions unverified. Quota checks in this tab expire after five minutes or a reported reset. Other limits may apply.'
          : 'Quota unchecked.'}{' '}
        Check each account in Usage &amp; limits.
      </p>
    </details>
  )
}
