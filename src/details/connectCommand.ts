import { identifier } from '../../server/attempt-evidence.mjs'
import { unique, uniqueById } from '../records'
import { ruleParticipants } from '../ruleParticipants'
import { turnAccounts } from '../TurnSettings'
import type { CompletionRule, Project, Snapshot, Worker } from '../types'

export function connectionRoster(p: Project, snapshot: Snapshot | undefined) {
  const people = new Map<string, { worker: Worker; name: string; account: string; address: string }>()
  if (
    !identifier(p.id) ||
    p.activityStale ||
    p.storageHold ||
    (snapshot && unique(snapshot.projects, p.id) !== p)
  )
    return people
  const parties = ruleParticipants(p, snapshot)
  const accounts = new Map(turnAccounts(snapshot).map((a) => [a.id, a]))
  for (const w of p.workers) {
    const party = parties.get(w.id)
    if (!party || !identifier(w.id)) continue
    const account = w.accountId ?? 'default'
    const profile = accounts.get(account)
    if (!p.demo && snapshot && (!profile || profile.accountChanged)) continue
    const address = JSON.stringify([
      p.id,
      p.cwd,
      !!p.demo,
      w.id,
      w.name,
      party.name,
      w.role,
      account,
      party.account,
      w.cwd,
      w.codex,
    ])
    people.set(w.id, { worker: w, name: party.name, account: party.account, address })
  }
  return people
}

// A missing entry allows a new rule. A null entry marks an existing
// direction that can't safely be edited, even through another picker.
export function connectionsBySender(p: Project) {
  const rules = p.completionRules ?? []
  const distinct = new Set(uniqueById(rules))
  const index = new Map<string, Map<string, CompletionRule | null>>()
  for (const rule of rules) {
    if (!rule) continue
    let routes = index.get(rule.from)
    if (!routes) index.set(rule.from, (routes = new Map()))
    const valid = !routes.has(rule.to) && identifier(rule.id) && distinct.has(rule)
    routes.set(rule.to, valid ? rule : null)
  }
  return index
}

// Hold the exact pair and rule version from the picker through the editor's
// first render. A rule created in another tab must not become an edit.
export function connectionTargets(
  p: Project,
  snapshot: Snapshot | undefined,
  from: string,
  people = connectionRoster(p, snapshot),
  index = connectionsBySender(p),
) {
  const routes = new Map<string, string>()
  const sender = people.get(from)
  if (!sender) return routes
  const rules = index.get(from)
  for (const [to, recipient] of people) {
    const rule = rules?.get(to)
    if (to !== from && rule !== null)
      routes.set(to, JSON.stringify([sender.address, recipient.address, rule?.id]))
  }
  return routes
}
