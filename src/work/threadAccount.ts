import { loginChange } from './loginChange.mjs'
import { accountPattern, profileConflict } from '../../server/accounts/routing.mjs'
import type { Account, Project, Worker } from '../types'

// A legacy thread belongs to Codex. An ID recycled by a different provider
// never supplies its connection status, model catalog or nickname.
export function turnAccount(worker: Worker, accounts: Account[]) {
  const { accountId: id = 'default', provider = 'codex' } = worker
  const matches = accounts.filter((a) => a?.id === id)
  const found = matches.length === 1 ? matches[0] : undefined
  const mismatch = !!worker.threadAccountMismatch || profileConflict(worker, found)
  return { provider, mismatch, ambiguous: matches.length > 1, profile: mismatch ? undefined : found }
}

function nickname(name: string) {
  // Keep obvious paths, control characters and credentials out of badges and search.
  if (
    typeof name !== 'string' ||
    /[\x00-\x1f\x7f/\\@:=\u202a-\u202e\u2066-\u2069]|\b(?:www\.|sk-|gh[pousr]_|bearer\s)/i.test(name)
  )
    return 'Unnamed profile'
  return name.trim().replace(/\s+/gu, ' ') || 'Unnamed profile'
}

// Number equally named profiles in ID order, including after a roster
// refresh. A nickname can already contain a generated suffix.
function profileNames(accounts: Account[]) {
  const names = new Map<Account, string>()
  const groups = new Map<string, Account[]>()
  for (const account of accounts) {
    if (!account || typeof account.id !== 'string' || !accountPattern.test(account.id)) continue
    const name = nickname(account.name)
    names.set(account, name)
    const key = (account.provider ?? 'codex') + ':' + name.normalize().toLowerCase()
    const group = groups.get(key) ?? []
    group.push(account)
    groups.set(key, group)
  }
  for (const [key, group] of groups) {
    if (group.length < 2) continue
    let index = 0
    for (const account of group.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
      do index++
      while (groups.has(key + ' #' + index))
      names.set(account, names.get(account) + ' #' + index)
    }
  }
  return names
}

function connectionProblem(
  p: Project,
  worker: Worker,
  { mismatch, ambiguous, profile }: ReturnType<typeof turnAccount>,
) {
  if (mismatch) return 'Account mismatch'
  if (ambiguous) return 'Ambiguous account'
  if (!profile) return 'Account unavailable'
  if (p.activityStale || p.storageHold) return 'Last known'
  if (profile.accountChanged === true) return loginChange.label
  if (profile.online !== true) return 'Offline'
  if (profile.signedIn !== true) return 'Signed out'
  if (worker.textAssignmentHold === 'new-worker') return 'New agent required'
  if (worker.textAssignmentHold) return 'Session unverified'
}

export function accountLabels(p: Project, accounts: Account[]) {
  const mixed =
    accounts.some((a) => a?.provider !== undefined && a.provider !== 'codex') ||
    p.workers.some((w) => w.provider !== undefined && w.provider !== 'codex')
  const visible =
    !p.demo &&
    (mixed ||
      accounts.length > 1 ||
      accounts.some((a) => a?.id !== 'default' || a.accountChanged === true) ||
      p.workers.some(
        (w) => w.threadAccountMismatch || (w.accountId !== undefined && w.accountId !== 'default'),
      ))
  const names = profileNames(accounts)
  function get(worker: Worker) {
    const binding = turnAccount(worker, accounts)
    const { provider, profile } = binding
    const label = provider === 'claude' ? 'Claude' : provider === 'codex' ? 'Codex' : 'Unknown provider'
    const name = profile && names.get(profile)
    const problem = connectionProblem(p, worker, binding)
    const text = [label, name, problem].filter(Boolean).join(' · ')
    return { ...binding, label, name, problem, text }
  }
  return { mixed, visible, get }
}

export function threadAccounts(p: Project, accounts: Account[] = []) {
  const labels = accountLabels(p, accounts)
  if (labels.visible) return (w: Worker) => labels.get(w).text
}
