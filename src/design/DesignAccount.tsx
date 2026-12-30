import { useLayoutEffect, useSyncExternalStore } from 'react'
import { useLocalText } from '../localDrafts'
import { displayId, uniqueById } from '../records'
import type { Account } from '../types'
import { accountProblem } from '../work/loginChange.mjs'

// A named profile may itself be called “Default Codex”. Use the same
// identifying label in the picker, approved job and retry confirmation.
function accountLabels(accounts: Account[]) {
  const labels = new Map([['default', 'Default Codex']])
  const key = (name: string) => name.normalize().trim().replace(/\s+/gu, ' ').toLowerCase()
  const profiles = accounts.filter(({ id }) => id !== 'default')
  const shortId = displayId(profiles.map(({ id }) => id))
  const names = new Set(['default', 'default codex', 'unavailable account', 'account unavailable'])
  const repeated = new Set<string>()
  for (const { name } of profiles) {
    if (names.has(key(name))) repeated.add(key(name))
    names.add(key(name))
  }
  for (const { id, name } of profiles) {
    let label = name
    if (repeated.has(key(name))) {
      label = name + ' · ' + shortId(id)
      while (names.has(key(label))) label += ' · ' + shortId(id)
      names.add(key(label))
    }
    labels.set(id, label)
  }
  return (id: string) => labels.get(id || 'default') ?? 'Unavailable account · ' + id
}

// The last explicit choice seeds new windows. An open window owns its
// routing, including when a request is edited, reloaded or resumed.
const routes = new Map<string, string>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function windowAccount(key: string, fallback: string) {
  const current = routes.get(key)
  if (current) return current
  try {
    return sessionStorage.getItem(key) || fallback
  } catch {
    return fallback
  }
}

function pin(key: string, id: string) {
  if (routes.get(key) === id) return
  routes.set(key, id)
  try {
    sessionStorage.setItem(key, id)
  } catch {
    // Keep routing stable even if this window cannot persist its choice.
  }
  listeners.forEach((listener) => listener())
}

// The designer and assistant in one workspace share the same explicit choice.
// A removed profile stays selected until the user elects to switch accounts.
export function useDesignAccount(space: string, accounts?: Account[]) {
  const key = 'relay:design-account:' + space
  const saved = useLocalText(key)
  const id = useSyncExternalStore(subscribe, () => windowAccount(key, saved.text || 'default'))
  useLayoutEffect(() => pin(key, id), [key, id])
  const choices = uniqueById(accounts ?? []).filter((a) => a.provider === 'codex')
  const selected = choices.find((a) => a.id === id)
  const accountLabel = accountLabels(choices)
  const single = !accounts?.length
  const primary = single && id === 'default'
  return {
    account: id === 'default' ? undefined : id,
    label: primary ? 'Default' : selected ? accountLabel(id) : 'Unavailable',
    accountLabel,
    problem: primary ? undefined : accountProblem(selected),
    multiple: id !== 'default' || choices.some((a) => a.id !== 'default'),
    choices,
    single,
    missing: !primary && !selected,
    choose: (next: string) => {
      pin(key, next)
      saved.setText(next === 'default' ? '' : next)
    },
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
      title={'Codex account in this window · ' + selection.label}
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
            {selection.accountLabel(profile.id)}
            {problem ? ' · ' + problem : ''}
          </option>
        )
      })}
    </select>
  )
}
