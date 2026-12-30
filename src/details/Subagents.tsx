import { useState, useLayoutEffect } from 'react'
import { ChevronRight, Layers, RefreshCw } from 'lucide-react'
import type { SubagentRoute, Task } from '../types'
import { useLocalText } from '../localDrafts'
import { usePanel } from './context'
import { providerNames as providerName } from '../providers'

function title(r: SubagentRoute) {
  return r.label + (r.effort ? ' · ' + r.effort : '')
}

export function useSubagents(
  owner: string | undefined,
  checkoutOnly: boolean,
  slots: number,
  manualHandoff = false,
) {
  const { p, snapshot } = usePanel()
  const lead = owner && p.workers.find((w) => w.id === owner)
  const scope =
    lead && lead.lead && !lead.imported && !lead.archived && !p.demo && lead.provider !== 'claude'
      ? JSON.stringify([p.id, lead.id])
      : undefined
  const preference = useLocalText('relay:subagent-mode:' + scope)
  const model = lead && (lead.nextSettings?.model || lead.model || p.model)
  const [draft, set] = useState<{ scope?: string; keys: string[]; modelLeadKey?: string; all?: boolean }>({
    keys: [],
  })
  useLayoutEffect(() => {
    if (scope !== draft.scope) set({ scope, keys: [] })
  }, [scope, draft.scope])
  const selected = scope && draft.scope === scope ? draft : undefined
  const modelLeadKey = selected?.modelLeadKey
  const catalog = snapshot?.subagentAccounts ?? []
  const subscriptions = catalog.filter(
    (a) =>
      a.choices.length &&
      a.state === 'Ready' &&
      (a.provider === 'codex' ||
        a.provider === 'gemini' ||
        (a.provider === 'claude' && a.personal) ||
        (a.managedLabel && (a.provider === 'copilot' || a.provider === 'grok'))),
  )
  const accounts = modelLeadKey
    ? subscriptions.flatMap((a) => {
        const choices = a.choices.filter((r) => r.key !== modelLeadKey)
        return choices.length ? [{ ...a, choices }] : []
      })
    : catalog
  const eligible = modelLeadKey
    ? accounts
    : subscriptions.filter((a) => !checkoutOnly || a.provider === 'codex')
  const automatic = modelLeadKey
    ? !!selected?.all
    : !!scope &&
      !manualHandoff &&
      eligible.length > 0 &&
      (preference.text
        ? preference.text === 'all'
        : !!model && !!snapshot?.automaticLeadModels?.includes(model))
  const allKeys = eligible.flatMap((a) => a.choices.map((r) => r.key))
  // An explicit team approves a fixed list on this task only. Never expand
  // it on a refresh or change the native worker's chat preference.
  const keys = automatic && !modelLeadKey ? (slots > 0 ? allKeys : []) : (selected?.keys ?? [])
  const available = new Set(
    accounts.flatMap((a) =>
      !modelLeadKey && checkoutOnly && a.provider !== 'codex' ? [] : a.choices.map((r) => r.key),
    ),
  )
  const missingLead =
    !!modelLeadKey && !subscriptions.some((a) => a.choices.some((r) => r.key === modelLeadKey))
  const stale =
    keys.some((k) => !available.has(k)) || (!!modelLeadKey && automatic && keys.length !== available.size)
  const blocked = missingLead || stale || (!!modelLeadKey && !keys.length) || (!!keys.length && !slots)
  function chooseLead(key: string) {
    if (!key) return set({ scope, keys: [] })
    const options = subscriptions.flatMap((a) => a.choices.map((r) => r.key)).filter((k) => k !== key)
    set({
      scope,
      modelLeadKey: key,
      all: automatic,
      keys: automatic ? options : keys.filter((k) => options.includes(k)),
    })
  }
  function changeMode(enabled: boolean) {
    if (modelLeadKey) return set({ scope, modelLeadKey, keys: enabled ? allKeys : [], all: enabled })
    set({ scope, keys: [] })
    preference.setText(enabled ? 'all' : 'manual')
  }
  function toggle(routes: SubagentRoute[]) {
    const ids = routes.map((x) => x.key)
    set({
      scope,
      modelLeadKey,
      keys: ids.every((id) => keys.includes(id))
        ? keys.filter((k) => !ids.includes(k))
        : [...new Set([...keys, ...ids])],
    })
  }
  return {
    accounts,
    keys,
    modelLeadKey,
    chooseLead,
    missingLead,
    subscriptions,
    stale,
    ownerName: lead && lead.name,
    automatic,
    changeMode,
    eligible,
    manualHandoff,
    visible: !!scope && (catalog.length > 0 || !!modelLeadKey || !!keys.length),
    checkoutOnly,
    toggle,
    clear: () => set({ scope, modelLeadKey, keys: [] }),
    blocked,
    slots,
  }
}

export function LeadModel({ picker }: { picker: ReturnType<typeof useSubagents> }) {
  const { visible, subscriptions, modelLeadKey, missingLead, chooseLead, ownerName } = picker
  if (!visible || (!subscriptions.length && !modelLeadKey)) return null
  const selected = subscriptions.find((a) => a.choices.some((r) => r.key === modelLeadKey))
  return (
    <label className="rd-field">
      Lead model
      <select aria-label="Lead model" value={modelLeadKey ?? ''} onChange={(e) => chooseLead(e.target.value)}>
        <option value="">{ownerName} · Current agent settings</option>
        {missingLead && (
          <option value={modelLeadKey} disabled>
            Lead unavailable · Choose again
          </option>
        )}
        {subscriptions.map((a) => {
          const label = providerName[a.provider] + ' · ' + a.account
          return (
            <optgroup key={label} label={label}>
              {a.choices.map((r) => (
                <option key={r.key} value={r.key}>
                  {title(r)}
                </option>
              ))}
            </optgroup>
          )
        })}
      </select>
      {selected && (
        <small className="rd-muted">
          <strong>
            {providerName[selected.provider]} · {selected.account}
          </strong>{' '}
          receives your goal, context, expected result and approved model and account labels. This lead can
          brief up to three helpers and use their reports to write the final answer. Text only, including
          Codex. No checkout or tools. Each call uses account quota.
        </small>
      )}
    </label>
  )
}

export function AutomaticModels({ picker }: { picker: ReturnType<typeof useSubagents> }) {
  const { eligible, automatic, changeMode, visible, slots, checkoutOnly, manualHandoff } = picker
  if (!visible || manualHandoff || !eligible.length) return null
  if (!slots)
    return (
      <small className="rd-muted">
        No open helper slots. Raise the team size limit to use signed-in models.
      </small>
    )
  const providers = [...new Set(eligible.map((a) => providerName[a.provider]))].join(', ')
  return (
    <label className="rd-check">
      <input type="checkbox" checked={automatic} onChange={(event) => changeMode(event.target.checked)} />
      <span>
        {checkoutOnly ? 'All signed-in Codex models' : 'All signed-in models'} · {eligible.length}{' '}
        {eligible.length === 1 ? 'account' : 'accounts'}
        {automatic && (
          <small className="rd-muted" style={{ display: 'block' }}>
            {picker.modelLeadKey
              ? 'Approved for this task only · ' + providers
              : 'This lead can send work to ' + providers + ' on new tasks'}
            . Uses account quota.
          </small>
        )}
      </span>
    </label>
  )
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
      <AutomaticModels picker={picker} />
      <details className="rd-deps">
        <summary>
          <Layers size={15} />
          <span className="rd-fill">
            Subagent models ·{' '}
            {keys.length
              ? keys.length + ' approved'
              : picker.modelLeadKey
                ? 'Choose helpers'
                : 'Same account by default'}
          </span>
          <ChevronRight size={14} />
        </summary>
        <div className="rd-stack rd-tight">
          <span className="rd-muted">
            {picker.automatic &&
              slots > 0 &&
              'Turn off automatic selection above to pick individual models. '}
            {picker.modelLeadKey
              ? 'Choose which models can receive a brief from this lead.'
              : 'For this task, the lead can choose among the checked models for new helpers. Existing teammates keep their own settings. Unspecified workers use the lead’s account. To request a specific helper, name it in the goal.'}
          </span>
          {!picker.modelLeadKey && accounts.some((a) => a.provider !== 'codex') && (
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
            const disabled = !slots || picker.automatic || (checkoutOnly && a.provider !== 'codex')
            const label = providerName[a.provider] + ' · ' + a.account
            const all = a.choices.every((r) => keys.includes(r.key))
            return (
              <div key={label} className="rd-box rd-stack rd-tight" role="group" aria-label={label}>
                <div className="rd-inline rd-wrap">
                  <strong className="rd-fill">{label}</strong>
                  <span className="rd-muted">
                    {a.provider === 'codex' && !picker.modelLeadKey ? 'Checkout worker' : 'Text helper'}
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
                      disabled={disabled && (picker.automatic || !keys.includes(r.key))}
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
          {picker.missingLead
            ? 'The lead model is unavailable. Choose another lead.'
            : picker.stale
              ? 'Review unavailable subagent choices before assigning.'
              : !slots
                ? 'Free a helper slot or increase the team size limit.'
                : 'Approve at least one other model in Subagent models.'}{' '}
          {(picker.stale || keys.length > 0) && !picker.missingLead && (
            <button type="button" className="rd-link" onClick={picker.clear}>
              Clear selection
            </button>
          )}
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
      {grant.lead && (
        <strong>
          Text lead · {providerName[grant.lead.provider]} · {grant.lead.account} · {title(grant.lead)}
          {(task.assignmentVersion !== grant.version ||
            (current && !current.some((x) => x.key === grant.lead?.key))) &&
            ' · Expired'}
        </strong>
      )}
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
