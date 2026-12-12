import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { unique, uniqueById } from './records'
import type { Account, DetailProps } from './types'
import './AccountOrder.css'

type Props = Pick<DetailProps, 'p' | 'act'> & { accounts: Account[]; back: () => void }

export function AccountOrder({ p, act, accounts, back }: Props) {
  const title = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => title.current?.focus(), [])
  const current = p.accountRecommendations ?? { revision: 0, order: [] }
  const [draft, set] = useState(current)
  const focus = useRef<string>(undefined)
  const rows = useRef<HTMLFieldSetElement>(null)
  useLayoutEffect(() => {
    if (!focus.current) return
    const row = rows.current?.querySelector<HTMLElement>('[data-account="' + CSS.escape(focus.current) + '"]')
    if (!row?.contains(document.activeElement) || document.activeElement?.matches(':disabled')) {
      ;(row?.querySelector<HTMLButtonElement>('button:enabled') ?? title.current)?.focus()
    }
    focus.current = undefined
  }, [draft])
  function update(id: string, order: typeof draft.order) {
    focus.current = id
    set({ ...draft, order })
  }
  const [saving, save] = useState(false)
  const [error, fail] = useState('')
  const stale = draft.revision !== current.revision
  const approved = draft.order
  const options = uniqueById(accounts).filter((a) => !approved.some((item) => item.id === a.id))
  const match = (entry: (typeof approved)[number]) => {
    const a = unique(accounts, entry.id)
    return a?.name === entry.name ? a : undefined
  }
  const missing = approved.some((a) => !match(a))
  const dirty =
    approved.length !== current.order.length ||
    approved.some((a, i) => a.id !== current.order[i].id || a.name !== current.order[i].name)
  function status(account?: Account) {
    if (!account) return 'Missing or renamed · remove to review again'
    if (p.activityStale) return 'Status unknown'
    if (account.online === false) return 'Offline'
    if (account.signedIn === false) return 'Signed out'
    return account.online && account.signedIn ? 'Signed in' : 'Status unknown'
  }
  function move(i: number, offset: number) {
    const order = approved.slice()
    const [item] = order.splice(i, 1)
    order.splice(i + offset, 0, item)
    update(item.id, order)
  }
  return (
    <div className="pref-content account-order">
      <h2 ref={title} tabIndex={-1}>
        Account recommendations
      </h2>
      <p>
        Approve accounts for {p.name} in preference order. Mission previews suggest the first match. This
        never changes an agent’s account or starts work. Remove all approvals to turn suggestions off.
      </p>
      <fieldset ref={rows} disabled={saving}>
        <legend>{approved.length ? 'Approved in order' : 'No accounts approved'}</legend>
        {approved.map((item, i) => {
          const account = match(item)
          return (
            <div data-account={item.id} key={item.id} className="pref-row">
              <div>
                {i + 1}. <bdi>{item.name}</bdi>
                <small>{status(account)}</small>
              </div>
              <div className="account-order-buttons">
                <button
                  className="btn"
                  disabled={!i}
                  aria-label={'Move ' + item.name + ' up'}
                  onClick={() => move(i, -1)}
                >
                  <ArrowUp size={14} />
                </button>
                <button
                  className="btn"
                  disabled={i === approved.length - 1}
                  aria-label={'Move ' + item.name + ' down'}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDown size={14} />
                </button>
                <button
                  className="btn"
                  aria-label={'Remove ' + item.name}
                  onClick={() =>
                    update(
                      item.id,
                      approved.filter((a) => a !== item),
                    )
                  }
                >
                  Remove
                </button>
              </div>
            </div>
          )
        })}
        {options.length > 0 && <h4>Available to approve</h4>}
        {options.map((account) => {
          const { id, name } = account
          return (
            <div data-account={id} className="pref-row" key={id}>
              <div>
                <bdi>{name}</bdi>
                <small>{status(account)}</small>
              </div>
              <button
                className="btn"
                aria-label={'Approve ' + name}
                onClick={() => update(id, [...approved, { id, name }])}
              >
                Approve
              </button>
            </div>
          )
        })}
        {stale && (
          <p role="status">
            The saved order changed.{' '}
            <button
              className="btn"
              onClick={() => {
                set(current)
                fail('')
              }}
            >
              Reload order
            </button>
          </p>
        )}
        {(p.storageHold || p.activityStale) && (
          <p role="status">Wait for a current, writable project snapshot before saving.</p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="account-order-buttons">
          <button className="btn" onClick={back}>
            {dirty ? 'Discard changes' : 'Back to project'}
          </button>
          <button
            className="btn primary"
            disabled={!dirty || stale || missing || !!p.storageHold || p.activityStale}
            onClick={async () => {
              save(true)
              try {
                await act('accountRecommendations', { expectedRevision: draft.revision, order: approved })
                back()
              } catch {
                fail('Could not confirm the order. Review the latest settings and retry.')
                save(false)
              }
            }}
          >
            Save order
          </button>
        </div>
      </fieldset>
    </div>
  )
}
