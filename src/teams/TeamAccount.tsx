import { accountProblem } from '../work/loginChange.mjs'
import { UserRound } from 'lucide-react'
import { uniqueById } from '../records'
import type { DetailProps } from '../types'
import { hasAccountPool, roleAccount, type DraftRole } from './presets.mjs'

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

  const choices = uniqueById(snapshot?.accounts ?? []).filter((a) => a.provider === 'codex')
  return (
    <label className="rd-field rt-account">
      Codex account
      <select
        aria-label={'Codex account for ' + (member.name.trim() || 'this agent')}
        value={selected?.id ?? ''}
        disabled={disabled}
        onChange={(event) => choose({ ...member, accountId: pooled ? event.target.value : undefined })}
      >
        {!selected && (
          <option value="" disabled>
            {member.accountId ? 'Account unavailable' : 'Choose an account'}
          </option>
        )}
        {pooled ? (
          choices.map((account) => {
            const problem = accountProblem(account)
            return (
              <option key={account.id} value={account.id} disabled={!!problem}>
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
  )
}
