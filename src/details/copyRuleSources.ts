import { accountPattern } from '../../server/accounts/routing.mjs'
import { identifier } from '../../server/attempt-evidence.mjs'
import { ruleAccountsMatch } from '../../server/completion-address.mjs'
import { validTitleFilter } from '../../server/completion-text.mjs'
import { unique } from '../records'
import { ruleParticipants } from '../ruleParticipants'
import { turnAccounts } from '../TurnSettings'
import type { CompletionRule, Project, Snapshot } from '../types'

export type RuleSettings = Pick<CompletionRule, 'note' | 'titleContains' | 'includeResult' | 'defer'>

export function settingsOf(rule?: RuleSettings): RuleSettings {
  return {
    note: rule?.note ?? '',
    titleContains: rule?.titleContains,
    includeResult: rule?.includeResult ?? false,
    defer: rule?.defer ?? true,
  }
}

export type CopySource = {
  rule: CompletionRule
  label: string
  // Compare only when a selection is made or reviewed, not for every option.
  version: () => string
}

export function copyRuleSources(
  p: Project,
  snapshot: Snapshot | undefined,
  from: string,
  to: string,
  expanded: boolean,
) {
  const sources = new Map<string, CopySource>()
  const rules = p.completionRules
  if (
    !rules?.length ||
    !identifier(p.id) ||
    p.activityStale ||
    p.storageHold ||
    (snapshot && unique(snapshot.projects, p.id) !== p)
  )
    return sources

  // A paused or damaged duplicate also makes a direction ambiguous. Reserve
  // current and original IDs together before filtering out unusable rules.
  const owners = new Map<string, CompletionRule | null>()
  const routes = new Map<string, CompletionRule | null>()
  const route = (r: CompletionRule) => JSON.stringify([r.from, r.to])
  for (const r of rules) {
    for (const key of [r.id, r.origin])
      if (key !== undefined && owners.get(key) !== r) owners.set(key, owners.has(key) ? null : r)
    const pair = route(r)
    routes.set(pair, routes.has(pair) ? null : r)
  }
  const parties = ruleParticipants(p, snapshot)
  const accounts = new Map(turnAccounts(snapshot).map((a) => [a.id, a]))
  const workers = new Map(p.workers.map((w) => [w.id, w]))
  function reviewed(id: string) {
    if (!identifier(id)) return
    const party = parties.get(id)
    const worker = workers.get(id)
    if (!party || !worker) return
    const profile = accounts.get(worker.accountId ?? 'default')
    if (!p.demo && snapshot && (!profile || profile.accountChanged)) return
    return { party, worker }
  }
  if (!reviewed(from) || !reviewed(to) || routes.get(JSON.stringify([from, to])) === null) return sources
  for (const r of rules) {
    if (
      (r.from === from && r.to === to) ||
      r.from === r.to ||
      !identifier(r.id) ||
      (r.origin !== undefined && !identifier(r.origin)) ||
      owners.get(r.id) !== r ||
      owners.get(r.origin ?? r.id) !== r ||
      routes.get(route(r)) !== r ||
      ![r.fromAccount, r.toAccount].every((a) => typeof a === 'string' && accountPattern.test(a)) ||
      typeof r.note !== 'string' ||
      /\p{Cs}/u.test(r.note) ||
      r.note.length > 500 ||
      typeof r.defer !== 'boolean' ||
      typeof r.includeResult !== 'boolean' ||
      (r.paused !== undefined && typeof r.paused !== 'boolean') ||
      (r.titleContains !== undefined && !validTitleFilter(r.titleContains))
    )
      continue
    const a = reviewed(r.from)
    const b = reviewed(r.to)
    if (!a || !b || !ruleAccountsMatch(r, a.worker, b.worker)) continue
    sources.set(r.id, {
      rule: r,
      label: a.party.name + ' → ' + b.party.name + (r.paused ? ' · Paused' : ''),
      version: () =>
        JSON.stringify([
          r.id,
          r.origin,
          r.from,
          r.to,
          r.fromAccount,
          r.toAccount,
          r.paused,
          settingsOf(r),
          a.party,
          b.party,
        ]),
    })
    // The closed editor only needs to know if it should show the shortcut.
    if (!expanded) break
  }
  return sources
}
