import { useState } from 'react'
import type { accountUsage } from '../../server/accounts/usage.mjs'
import { uniqueById } from '../records'
import type { DetailProps } from '../types'
import { codexQuotaProfile, observeQuota } from './quotaObservation'
import Quota from './Quota'
import './AccountUsage.css'

type Props = Pick<DetailProps, 'act' | 'snapshot' | 'p'> & {
  data: ReturnType<typeof accountUsage>
}

function AccountQuota({ data, snapshot, act, p }: Props) {
  // Keep the choice by ID even if the account disappears. Pool-level
  // connection flags can be true when only a different account is online.
  const [selected, select] = useState('default')
  const accounts = snapshot?.accounts
    ? uniqueById(snapshot.accounts).filter(codexQuotaProfile)
    : [{ id: 'default', name: 'Default', online: snapshot?.online ?? false, signedIn: snapshot?.signedIn }]
  // An event-stream disconnect can leave the last online catalog in the UI.
  // Unmount its report while preserving the user's account selection.
  if (p.activityStale) return <p role="status">Reconnect to Relay before checking quota.</p>
  if (!accounts.length) return <p>No Codex accounts are available to check quota.</p>
  const account = accounts.find((a) => a.id === selected)
  // Remount on any identity or connection change. An outstanding read can
  // only update its original report, even if the user switches back.
  const quota = account ? (
    <Quota
      key={JSON.stringify([account.id, account.name, account.online, account.signedIn])}
      snapshot={snapshot?.accounts ? account : snapshot}
      act={
        snapshot?.accounts || data
          ? (type) => observeQuota(account, () => act(type, { accountId: account.id }))
          : act
      }
    />
  ) : (
    <p role="status">This account is unavailable. Select a configured account to check quota.</p>
  )
  if (!data && selected === 'default') return quota
  return (
    <div className="usage-account-quota">
      <label>
        Quota for
        <select value={selected} onChange={(event) => select(event.target.value)}>
          {!account && (
            <option disabled value={selected}>
              Unavailable · {selected}
            </option>
          )}
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
              {!a.online ? ' · Offline' : a.signedIn === false ? ' · Signed out' : ''}
            </option>
          ))}
        </select>
      </label>
      {quota}
    </div>
  )
}

export default function AccountUsage(props: Props) {
  const { data } = props
  return (
    <>
      {data && (
        <div className="usage-accounts">
          <table aria-label="Usage by account">
            <thead>
              <tr>
                <th>Account</th>
                <th>Active</th>
                <th>Turns</th>
                <th>Tokens</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map(({ id, historical, label, active, turns, tokens, partial }) => (
                <tr key={JSON.stringify([id, historical && label])}>
                  <th scope="row">{label}</th>
                  <td>{active.toLocaleString()}</td>
                  <td>{turns.toLocaleString()}</td>
                  <td>
                    {tokens?.toLocaleString() ?? (turns ? 'Unknown' : '—')}
                    {partial && tokens != null && <small>Partial</small>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            Project totals grouped by agent account.{' '}
            {data.legacy && 'Agents without a saved account use Default. '}
            Past sign-ins can’t be verified. Partial token counts may be low.
          </p>
        </div>
      )}
      <AccountQuota {...props} />
    </>
  )
}
