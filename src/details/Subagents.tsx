import { useState, useLayoutEffect } from 'react'
import { ChevronRight, Layers, RefreshCw } from 'lucide-react'
import type { SubagentRoute, Task } from '../types'
import { usePanel } from './context'
import { providerNames as providerName } from '../providers'

function title(r: SubagentRoute) {
  return r.label + (r.effort ? ' · ' + r.effort : '')
}

export function useSubagents(owner: string | undefined, checkoutOnly: boolean, slots: number) {
  const { p, snapshot } = usePanel()
  const scope = owner && JSON.stringify([p.id, owner])
  const [draft, set] = useState<{ scope?: string; keys: string[] }>({ keys: [] })
  const keys = scope && draft.scope === scope ? draft.keys : []
  useLayoutEffect(() => {
    if (scope !== draft.scope) set({ scope, keys: [] })
  }, [scope, draft.scope])
  const accounts = snapshot?.subagentAccounts ?? []
  const choices = accounts.flatMap((a) => a.choices)
  const blocked =
    keys.length > 0 &&
    (keys.length > 256 ||
      !slots ||
      keys.some((k) => !choices.some((r) => r.key === k && (!checkoutOnly || r.provider === 'codex'))))
  function toggle(routes: SubagentRoute[]) {
    const ids = routes.map((x) => x.key)
    set({
      scope,
      keys: ids.every((id) => keys.includes(id))
        ? keys.filter((k) => !ids.includes(k))
        : [...new Set([...keys, ...ids])],
    })
  }
  return {
    accounts,
    keys,
    visible: !!scope && accounts.length > 0,
    checkoutOnly,
    toggle,
    clear: () => set({ scope, keys: [] }),
    blocked,
    slots,
  }
}

export function SubagentPicker({ picker }: { picker: ReturnType<typeof useSubagents> }) {
  const { run, busy, open } = usePanel()
  const { keys, accounts, visible, toggle, blocked, checkoutOnly, slots } = picker
  const [query, search] = useState('')
  if (!visible) return null
  const term = query.trim().toLowerCase()
  const filtered = term
    ? accounts.flatMap((a) => {
        const choices = a.choices.filter((r) =>
          [providerName[a.provider], a.account, title(r), r.model].join(' ').toLowerCase().includes(term),
        )
        return choices.length ? [{ ...a, choices }] : []
      })
    : accounts
  return (
    <>
      <details className="rd-deps">
        <summary>
          <Layers size={15} />
          <span className="rd-fill">
            Subagent models · {keys.length ? keys.length + ' approved' : 'Same account by default'}
          </span>
          <ChevronRight size={14} />
        </summary>
        <div className="rd-stack rd-tight">
          <span className="rd-muted">
            For this task, the lead can choose among the checked models for new helpers. Existing teammates
            keep their own settings. Unspecified workers use the lead’s account. To request a specific helper,
            name it in the goal.
          </span>
          {accounts.some((a) => a.provider !== 'codex') && (
            <span className="rd-warn">
              Text helpers receive the brief the lead writes, which may include code. They answer in a fresh
              text session without checkout access. Each call uses quota and may incur charges.
            </span>
          )}
          {checkoutOnly && (
            <span className="rd-muted">
              Check before review requires checkout workers. Text helpers are unavailable.
            </span>
          )}
          {!slots && (
            <span className="rd-warn">
              Leave at least one free slot for a helper.{' '}
              <button
                type="button"
                className="rd-link"
                onClick={() => open({ kind: 'settings', tab: 'project' })}
              >
                Adjust team size limit
              </button>
            </span>
          )}
          <input
            type="search"
            aria-label="Filter subagent models"
            className="rd-input"
            value={query}
            placeholder="Find a provider, account or model"
            onChange={(e) => search(e.target.value)}
          />
          {!filtered.length && <span className="rd-muted">No available models match this search.</span>}
          {filtered.map((a) => {
            const disabled = !slots || (checkoutOnly && a.provider !== 'codex')
            const label = providerName[a.provider] + ' · ' + a.account
            const all = a.choices.every((r) => keys.includes(r.key))
            return (
              <div key={label} className="rd-box rd-stack rd-tight" role="group" aria-label={label}>
                <div className="rd-inline rd-wrap">
                  <strong className="rd-fill">{label}</strong>
                  <span className="rd-muted">
                    {a.provider === 'codex' ? 'Checkout worker' : 'Text helper'}
                  </span>
                  {a.choices.length > 1 && (
                    <button
                      type="button"
                      className="rd-link"
                      disabled={disabled}
                      onClick={() => toggle(a.choices)}
                    >
                      {term ? (all ? 'Clear matches' : 'Select matches') : all ? 'Clear group' : 'Select all'}
                    </button>
                  )}
                </div>
                {a.personal && (
                  <span className="rd-muted">
                    Checked models can answer automatically using this Claude subscription.
                  </span>
                )}
                {!a.choices.length && <span className="rd-muted">{a.state}</span>}
                {a.choices.map((r) => (
                  <label className="rd-check" key={r.key}>
                    <input
                      type="checkbox"
                      checked={keys.includes(r.key)}
                      disabled={disabled && !keys.includes(r.key)}
                      onChange={() => toggle([r])}
                    />
                    <span>{title(r)}</span>
                  </label>
                ))}
              </div>
            )
          })}
          <div className="rd-inline rd-wrap">
            {accounts.some((a) => a.provider === 'gemini' || a.managedLabel || a.personal) && (
              <button
                type="button"
                disabled={busy}
                className="rd-link"
                onClick={() => run('refreshSubagents')}
              >
                <RefreshCw size={13} />{' '}
                {accounts.some((a) => a.managedLabel || a.personal) ? 'Refresh models' : 'Refresh Gemini'}
              </button>
            )}
            <button
              type="button"
              className="rd-link"
              onClick={() => open({ kind: 'settings', tab: 'account' })}
            >
              Connection settings
            </button>
          </div>
        </div>
      </details>
      {blocked && (
        <div role="alert" className="rd-warn">
          Review unavailable subagent choices before assigning.{' '}
          <button type="button" className="rd-link" onClick={picker.clear}>
            Clear selection
          </button>
        </div>
      )}
    </>
  )
}

export function SubagentReceipt({ task }: { task: Task }) {
  const { snapshot } = usePanel()
  const grant = task.subagentGrant
  if (!grant) return null
  const current = snapshot?.subagentAccounts?.flatMap((a) => a.choices)
  return (
    <div className="rd-stack rd-tight">
      <details className="rd-deps">
        <summary>Approved subagent models · {grant.routes.length}</summary>
        {grant.routes.map((r) => (
          <div className="rd-muted" key={r.key}>
            {providerName[r.provider]} · {r.account} · {title(r)}
            {(task.assignmentVersion !== grant.version ||
              (current && !current.some((x) => x.key === r.key))) &&
              ' · Expired'}
          </div>
        ))}
      </details>
      {task.subagents?.map((row) => (
        <details className="rd-deps" key={row.id}>
          <summary>
            {row.name} · {title(row)} · {row.status}
          </summary>
          <div className="rd-stack rd-tight" style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
            <span className="rd-muted">
              {providerName[row.provider]} · {row.account} · {row.role}
            </span>
            <strong>Sent brief</strong>
            {[row.goal, row.context, row.expected].filter(Boolean).join('\n')}
            {row.result && (
              <>
                <strong>Answer</strong>
                {row.result}
              </>
            )}
            {['failed', 'interrupted'].includes(row.status) && (
              <span className="rd-warn">
                Check the provider before retrying. Remote completion is unknown.
              </span>
            )}
          </div>
        </details>
      ))}
    </div>
  )
}
