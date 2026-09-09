import { UserRound } from 'lucide-react'
import { resolveTurnSettings } from '../../server/turn-settings.mjs'
import { uniqueById } from '../records'
import type { Account } from '../types'
import type { Scope } from './context'

function unavailable(account?: Account) {
  if (!account) return 'Unavailable'
  if (!account.online) return 'Offline'
  if (!account.signedIn) return 'Signed out'
}

// Keep the model picker, role previews and fork checks on the same account.
// The actual project settings and default connection stay untouched.
export function workerAccount(scope: Scope, id: string) {
  const { p, snapshot } = scope
  const records = snapshot?.accounts ?? []
  if (p.demo || (id === 'default' && !records.some((a) => a.id !== 'default'))) return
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
      models: snapshot.models,
      defaultModel: snapshot.defaultModel,
    })
  const selected = choices.find((a) => a.id === id)
  const models = selected?.models ?? []
  const inherited = resolveTurnSettings(p, { accountId: id }, snapshot).model
  const useAccountDefault = id !== 'default' && (!p.model || inherited !== p.model)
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
  return { context, id, choices, selected, problem: unavailable(selected), useAccountDefault }
}

type Props = {
  account: NonNullable<ReturnType<typeof workerAccount>>
  mode: 'create' | 'edit' | 'fork' | 'import' | 'discover'
  choose: (id: string) => void
}

export function AccountSelect({ account, mode, choose }: Props) {
  const { id, selected, choices, problem } = account
  if (mode === 'edit' || mode === 'fork')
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
          const reason = unavailable(option)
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
          Account {problem.toLowerCase()}. Reconnect or choose another account.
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
