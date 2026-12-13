import { accountProblem, defaultLoginChanged, loginChange } from '../work/loginChange.mjs'
import { UserRound } from 'lucide-react'
import { unique, uniqueById } from '../records'
import { accountLabels } from '../work/threadAccount'
import { confirmedNext, turnAccounts } from '../TurnSettings'
import type { Account, Worker } from '../types'
import type { Scope } from './context'

// Existing threads can belong to a provider that the creation picker
// deliberately does not offer. Never infer identity from a display name.
export function threadAccount({ p, snapshot }: Scope, worker: Worker) {
  const accounts = turnAccounts(snapshot)
  const labels = accountLabels(p, accounts)
  const account = labels.get(worker)
  const next = confirmedNext(p, worker, accounts)
  const textOnly = !p.demo && account.provider === 'claude'
  return {
    ...account,
    textOnly,
    next,
    visible: labels.visible || (!p.demo && !!snapshot?.accounts && !account.profile),
    mismatch: account.mismatch || account.ambiguous,
    problem: account.problem ?? (textOnly && !next ? 'Settings unverified' : undefined),
    label: textOnly ? 'Claude Code' : account.label,
  }
}

// Keep the model picker, role previews and fork checks on the same account.
// The actual project settings and default connection stay untouched.
export function workerAccount(scope: Scope, id: string) {
  const { p, snapshot } = scope
  const records = snapshot?.accounts ?? []
  if (
    p.demo ||
    (id === 'default' && !records.some((a) => a.id !== 'default') && !defaultLoginChanged(snapshot))
  )
    return
  const choices = uniqueById(records).filter((a) => a.provider === 'codex')
  // A removed account must not silently fall back to the default. Still let
  // the user explicitly choose the default after the last extra account goes away.
  if (!records.length && snapshot)
    choices.push({
      id: 'default',
      name: 'Default',
      provider: 'codex',
      online: snapshot.online,
      signedIn: !!snapshot.signedIn,
      accountChanged: snapshot.accountChanged,
      models: snapshot.models,
      defaultModel: snapshot.defaultModel,
    })
  const selected = choices.find((a) => a.id === id)
  const models = selected?.models ?? []
  const useAccountDefault = id !== 'default' && (!p.model || !models.some((m) => m.id === p.model))
  const context: Scope = {
    ...scope,
    p: useAccountDefault ? { ...p, model: undefined } : p,
    snapshot: snapshot && {
      ...snapshot,
      online: !!selected?.online,
      signedIn: !!selected?.signedIn,
      models,
      defaultModel: selected?.defaultModel,
    },
  }
  return { context, id, choices, selected, problem: accountProblem(selected), useAccountDefault }
}

type Props = {
  account: NonNullable<ReturnType<typeof workerAccount>>
  mode: 'create' | 'edit' | 'fork' | 'import' | 'discover'
  choose: (id: string) => void
}

export function AccountSelect({ account, mode, choose }: Props) {
  const { id, selected, choices, problem } = account
  if (mode === 'edit' || mode === 'fork') {
    const { p, panel } = account.context
    const worker = unique(p.workers, mode === 'edit' ? panel.id : panel.worker)
    const saved = worker && threadAccount(account.context, worker)
    if (saved?.textOnly || saved?.mismatch)
      return (
        <div className="rd-stack rd-tight">
          <span>
            {saved.label}
            {saved.name && (
              <>
                {' '}
                · <bdi>{saved.name}</bdi>
              </>
            )}
          </span>
          <span role="status" className="rd-warn">
            {saved.problem && saved.problem + '. '}Editing and forking are unavailable for this agent.
          </span>
        </div>
      )
    return (
      <div className="rd-stack rd-tight">
        <span className="rd-name rd-inline">
          <UserRound size={14} aria-hidden />
          Codex account · {selected?.name || 'Unavailable'}
        </span>
        <span className="rd-muted">
          {mode === 'fork'
            ? 'Forks keep the original thread’s account.'
            : 'This account is fixed for the life of the agent.'}
        </span>
        {problem && (
          <span role="status" className="rd-warn">
            Account {problem.toLowerCase()}.
          </span>
        )}
      </div>
    )
  }
  const field = (
    <label className="rd-field">
      Codex account
      <select
        aria-label="Codex account"
        name="accountId"
        value={selected ? id : ''}
        required
        onChange={(event) => choose(event.target.value)}
      >
        {!selected && (
          <option value="" disabled>
            Account unavailable
          </option>
        )}
        {choices.map((option) => {
          const reason = accountProblem(option)
          return (
            <option key={option.id} value={option.id} disabled={!!reason}>
              {option.name}
              {reason && ' · ' + reason}
            </option>
          )
        })}
      </select>
    </label>
  )
  if (mode === 'discover') return field
  return (
    <div className="rd-stack rd-tight">
      {field}
      {problem ? (
        <span className="rd-warn" role="alert">
          {selected?.accountChanged
            ? loginChange.label + '. ' + loginChange.help
            : 'Account ' + problem.toLowerCase() + '. Reconnect or choose another account.'}
        </span>
      ) : (
        <span className="rd-muted">
          {mode === 'import'
            ? 'Changing accounts clears the selected thread, model and reasoning choices.'
            : 'This agent and its forks will use this account. Changing it here resets model and reasoning choices.'}
        </span>
      )}
    </div>
  )
}
