import { RoleAccountAdvice } from './RoleAccountAdvice'
import { accountProblem } from '../work/loginChange.mjs'
import { UserRound } from 'lucide-react'
import { uniqueById } from '../records'
import type { DetailProps } from '../types'
import { hasAccountPool, roleAccount, textProblem, textSettings, type DraftRole } from './presets.mjs'

type Props = Pick<DetailProps, 'p' | 'snapshot'> & {
  member: DraftRole
  disabled?: boolean
  choose?: (member: DraftRole) => void
}

// This selection belongs to the current creation attempt, never the reusable preset.
export function TeamAccount({ member, p, snapshot, disabled, choose }: Props) {
  const pooled = hasAccountPool(snapshot)
  if (p.demo || (!pooled && (!member.accountId || member.accountId === 'default'))) return null
  const selected = roleAccount(member, p, snapshot)
  if (!choose)
    return (
      <span className="rd-inline rt-assigned">
        <UserRound size={13} aria-hidden /> {selected?.name || 'Account unavailable'}
      </span>
    )

  const choices = uniqueById(snapshot?.accounts ?? []).filter(
    (a) => a.provider === 'codex' || a.provider === 'claude',
  )
  const mixed = !!member.provider || choices.some((a) => a.provider === 'claude')
  const label = mixed ? 'Provider and account' : 'Codex account'
  function select(id: string) {
    const account = choices.find((a) => a.id === id)
    const { provider, codexSettings, ...rest } = member
    if (account?.provider === 'claude') {
      const settings = textSettings(account)
      if (!settings?.model || accountProblem(account) || textProblem(account, member, p, snapshot)) return
      const { model, effort, isolated } = member
      choose?.({
        ...rest,
        model: settings.model,
        effort: settings.effort,
        isolated: false,
        provider: 'claude',
        accountId: id,
        codexSettings: codexSettings ?? { model, effort, isolated },
      })
    } else if (account?.provider === 'codex' || (!pooled && id === 'default')) {
      choose?.({ ...rest, ...codexSettings, accountId: pooled ? id : undefined })
    }
  }
  return (
    <>
      <label className="rd-field rt-account">
        {label}
        <select
          aria-label={label + ' for ' + (member.name.trim() || 'this agent')}
          value={selected?.id ?? ''}
          disabled={disabled}
          onChange={(event) => select(event.target.value)}
        >
          {!selected && (
            <option value="" disabled>
              {member.accountId ? 'Account unavailable' : 'Choose an account'}
            </option>
          )}
          {pooled ? (
            choices.map((account) => {
              const text = account.provider === 'claude'
              const problem = accountProblem(account) || (text && textProblem(account, member, p, snapshot))
              return (
                <option key={account.id} value={account.id} disabled={!!problem}>
                  {mixed && (text ? 'Claude · Text only · ' : 'Codex · ')}
                  {account.name}
                  {problem && ' · ' + problem}
                </option>
              )
            })
          ) : (
            <option value="default">Default</option>
          )}
        </select>
      </label>
      <RoleAccountAdvice p={p} snapshot={snapshot} draft={member} />
    </>
  )
}
