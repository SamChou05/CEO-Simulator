import { useLocalText } from '../localDrafts'
import { uniqueById } from '../records'
import type { Account } from '../types'
import { accountProblem } from '../work/loginChange.mjs'

// The designer and assistant in one workspace share the same explicit choice.
// A removed profile stays selected until the user elects to switch accounts.
export function useDesignAccount(space: string, accounts?: Account[]) {
  const saved = useLocalText('relay:design-account:' + space)
  const id = saved.text || 'default'
  const choices = uniqueById(accounts ?? []).filter((a) => a.provider === 'codex')
  const selected = choices.find((a) => a.id === id)
  const single = !accounts?.length
  const primary = single && id === 'default'
  return {
    account: id === 'default' ? undefined : id,
    label: primary ? 'Default' : (selected?.name ?? 'Unavailable'),
    problem: primary ? undefined : accountProblem(selected),
    multiple: id !== 'default' || choices.some((a) => a.id !== 'default'),
    choices,
    single,
    missing: !primary && !selected,
    choose: (next: string) => saved.setText(next === 'default' ? '' : next),
  }
}

type Props = {
  selection: ReturnType<typeof useDesignAccount>
  disabled?: boolean
}
export function DesignAccount({ selection, disabled }: Props) {
  if (!selection.multiple) return null
  const id = selection.account ?? 'default'
  return (
    <select
      aria-label="Codex account"
      title={'Codex account · ' + selection.label}
      value={id}
      disabled={disabled}
      onChange={(e) => selection.choose(e.target.value)}
    >
      {selection.missing && (
        <option value={id} disabled>
          Account unavailable
        </option>
      )}
      {selection.single && <option value="default">Default</option>}
      {selection.choices.map((profile) => {
        const problem = accountProblem(profile)
        return (
          <option key={profile.id} value={profile.id} disabled={!!problem}>
            {profile.name}
            {problem ? ' · ' + problem : ''}
          </option>
        )
      })}
    </select>
  )
}
