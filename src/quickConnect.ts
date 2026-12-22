import { connectionRoster, connectionsBySender, connectionTargets } from './details/connectCommand'
import { ruleAccountsMatch } from '../server/completion-address.mjs'
import type { CompletionRule, Panel, Project, Snapshot, Worker } from './types'

export type Sender = { id: string; name: string; address: string }

function ruleState(rule: CompletionRule, sender: Worker, recipient: Worker) {
  if (!ruleAccountsMatch(rule, sender, recipient)) return 'Review accounts'
  if (rule.paused) return 'Paused'
  return rule.defer ? 'Next assignment' : 'Immediate'
}

function review(worker: string, source: string, connectionReview: string): Panel {
  return { kind: 'message', worker, source, tab: 'rule', connectionReview }
}

// Match names in the order typed. An arrow fixes the boundary between
// multi-word names. Keep qualified namesakes separate all the way to review.
export function quickPairs(p: Project, snapshot: Snapshot, input: string, limit: number) {
  const people = connectionRoster(p, snapshot)
  if (people.size < 2) return []
  const fold = (text: string) => text.trim().replace(/\s+/gu, ' ').normalize().toLowerCase()
  const roster = [...people.values()].map((row) => ({
    ...row,
    label: fold(row.name),
    bare: fold(row.worker.name),
  }))
  const query = fold(input)
  const arrow = query.split(/→|->/u)
  const splits: [string, string][] = []
  if (arrow.length === 2 && arrow[0].trim()) {
    splits.push([arrow[0].trim(), arrow[1].trim()])
  } else if (arrow.length === 1) {
    const longest = roster.reduce((max, row) => Math.max(max, row.label.length), 0)
    for (let i = query.indexOf(' '); i > 0 && i <= longest; i = query.indexOf(' ', i + 1))
      splits.push([query.slice(0, i), query.slice(i + 1)])
  }
  if (!splits.length) return []
  function matches(name: string) {
    const full: typeof roster = []
    const partial: typeof roster = []
    for (const row of roster) {
      if (row.bare === name || row.label === name) full.push(row)
      else if (row.label.startsWith(name)) partial.push(row)
    }
    return { full, partial }
  }
  const candidates = splits.map(([left, right]) => ({ from: matches(left), to: matches(right) }))
  const index = connectionsBySender(p)
  const seen = new Set<string>()
  const entries = []
  // Prefer full names over prefixes, even if the exact pair is last on a
  // large team. Stop at the display limit instead of building a full matrix.
  const priority = [
    ['full', 'full'],
    ['full', 'partial'],
    ['partial', 'full'],
    ['partial', 'partial'],
  ] as const
  const groups = priority.flatMap(([left, right]) =>
    candidates.map(({ from, to }) => ({ senders: from[left], recipients: to[right] })),
  )
  for (const { senders, recipients } of groups) {
    if (!recipients.length) continue
    for (const sender of senders) {
      const from = sender.worker.id
      const targets = connectionTargets(p, snapshot, from, people, index)
      for (const recipient of recipients) {
        const to = recipient.worker.id
        const route = targets.get(to)
        if (!route || seen.has(route)) continue
        seen.add(route)
        const rule = index.get(from)?.get(to)
        entries.push({
          key: 'connect:' + route,
          title: sender.name + ' → ' + recipient.name,
          state: rule ? ruleState(rule, sender.worker, recipient.worker) : 'New rule',
          panel: review(from, to, route),
        })
        if (entries.length >= limit) return entries
      }
    }
  }
  return entries
}

// A saved route is searchable by direction and status. Never add the rule
// object, title condition or recipient note to a search result.
export function quickRules(p: Project, snapshot: Snapshot, words: string[], limit: number) {
  const people = connectionRoster(p, snapshot)
  const index = connectionsBySender(p)
  const entries = []
  // Prefer the requested sender when a reverse rule also matches. A team
  // can have thousands of directions. Build addresses only for matches.
  const order = [...index]
  const preferred = (id: string) => Number(people.get(id)?.name.toLowerCase().startsWith(words[0]) ?? false)
  if (words.length) order.sort(([a], [b]) => preferred(b) - preferred(a))
  for (const [from, rules] of order) {
    const sender = people.get(from)
    if (!sender) continue
    let targets: ReturnType<typeof connectionTargets> | undefined
    for (const [to, rule] of rules) {
      const recipient = people.get(to)
      if (!recipient || !rule || from === to) continue
      const title = sender.name + ' → ' + recipient.name
      const status = ruleState(rule, sender.worker, recipient.worker)
      const state = rule.paused && status !== 'Paused' ? status + ' · Paused' : status
      const text = (title + ' ' + state).toLowerCase()
      if (!words.every((word) => text.includes(word))) continue
      targets ??= connectionTargets(p, snapshot, from, people, index)
      const route = targets.get(to)
      if (!route) continue
      entries.push({
        key: 'rule:' + route,
        title,
        state,
        panel: review(from, to, route),
      })
      if (entries.length >= limit) return entries
    }
  }
  return entries
}

// Keep the sender across searches, even if all matches change when selecting
// the recipient. A roster refresh must never silently switch the address.
export function quickConnect(p: Project, snapshot: Snapshot, from?: Sender) {
  const people = connectionRoster(p, snapshot)
  const sender = from && people.get(from.id)
  const changed = !!from && sender?.address !== from.address
  const index = from && connectionsBySender(p)
  const targets = from && connectionTargets(p, snapshot, from.id, people, index)
  const rules = from && index?.get(from.id)
  const empty =
    p.activityStale || p.storageHold
      ? 'Waiting for a fresh project snapshot.'
      : changed
        ? 'The selected sender changed. Choose the sender again.'
        : people.size < 2
          ? 'Choose a project with two available Codex agents. Check their accounts in Settings.'
          : 'No matching agents. Try a name, role or account.'
  const entries = changed
    ? []
    : [...people.values()].flatMap(({ worker, name, account, address }) => {
        const id = worker.id
        const route = targets?.get(id)
        if (from && !route) return []
        const rule = rules?.get(id)
        const state = !sender ? 'Sender' : rule ? ruleState(rule, sender.worker, worker) : 'New rule'
        const actor: Sender = { id, name, address }
        const panel = from && route ? review(from.id, id, route) : undefined
        const text = [name, worker.role, account, id, state].join(' ').toLowerCase()
        return [{ actor, panel, worker, account, state, text, key: route ?? address }]
      })
  return { empty, entries, changed }
}
