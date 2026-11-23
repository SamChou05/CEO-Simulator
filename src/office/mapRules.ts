import { identifier } from '../../server/attempt-evidence.mjs'
import { ruleAccountsMatch } from '../../server/completion-address.mjs'
import { uniqueById } from '../records'
import type { CompletionRule, Project, Worker } from '../types'
import type { Link } from './connections'

export type MapRule = {
  key: string
  from?: Worker
  to?: Worker
  heading: string
  unavailable?: string
  link?: Link
  rule: CompletionRule
}

export function ruleHold(p: Project, conflict?: boolean) {
  if (conflict || !identifier(p.id)) return 'Check the project identity before reviewing its rules.'
  if (p.activityStale) return 'Reconnect to review current rules.'
  if (p.storageHold) return 'Retry saving project activity before reviewing rules.'
}

export function ruleStatus(status: Link['rule'], defer: boolean) {
  if (status === 'review') return 'Review accounts'
  if (status === 'paused') return 'Paused'
  return defer ? 'Next assignment' : 'As soon as possible'
}

function ruleLink(rule: CompletionRule, from: Worker, to: Worker, heading: string): Link {
  const status = !ruleAccountsMatch(rule, from, to) ? 'review' : rule.paused ? 'paused' : 'ready'
  return {
    key: 'rule:' + rule.id,
    a: from.id,
    b: to.id,
    kind: 'message',
    rule: status,
    heading,
    state: 'Completion rule · ' + ruleStatus(status, rule.defer),
    sharing: [
      ['Title', rule.note && 'note', rule.includeResult && 'report'].filter(Boolean).join(' + '),
      status === 'review' && rule.paused && 'Paused',
      status !== 'ready' && ruleStatus('ready', rule.defer),
      !rule.defer && status === 'ready' && 'May start a turn',
    ]
      .filter(Boolean)
      .join(' · '),
    detail: [rule.titleContains && 'Title contains “' + rule.titleContains + '”', rule.note]
      .filter(Boolean)
      .join(' · '),
    target: { kind: 'message', worker: from.id, source: to.id, tab: 'rule' },
    priority: 8,
  }
}

// A map edge needs two known agents. The Rules list still accounts for every
// saved direction, without exposing notes or an edit target for a broken route.
export function mapRules(p: Project, conflict?: boolean): MapRule[] {
  const rules = p.completionRules ?? []
  if (!rules.length || ruleHold(p, conflict)) return []
  const people = new Map(uniqueById(p.workers).map((w) => [w.id, w]))
  const known = new Set(p.workers.map((w) => w.id))
  const distinct = new Set(uniqueById(rules))
  const directions = new Map<string, number>()
  const keys = rules.map((rule) => {
    const key = JSON.stringify([rule?.from, rule?.to])
    directions.set(key, (directions.get(key) ?? 0) + 1)
    return key
  })
  function problem(id: string, agent: Worker | undefined, role: string) {
    if (!identifier(id) || !agent)
      return role + (known.has(id) ? ' ID is ambiguous.' : ' is missing from this project.')
    if (agent.archived) return role + ' is archived.'
    if ((agent.provider ?? 'codex') !== 'codex') return role + ' cannot use completion rules.'
  }
  return rules.map((rule, i) => {
    const key = keys[i]
    const from = people.get(rule?.from)
    const to = people.get(rule?.to)
    const heading = (from?.name ?? 'Unknown sender') + ' → ' + (to?.name ?? 'Unknown recipient')
    const unavailable =
      problem(rule?.from, from, 'Sender') ||
      problem(rule?.to, to, 'Recipient') ||
      (from === to && 'The sender and recipient are the same agent.') ||
      (directions.get(key) !== 1 && 'This direction has duplicate rules.') ||
      ((!identifier(rule?.id) || !distinct.has(rule)) && 'Rule ID is missing or ambiguous.')
    if (unavailable || !from || !to)
      return { key: 'unavailable:' + i, from, to, heading, rule, unavailable: unavailable || 'Unavailable' }
    return { key, from, to, heading, rule, link: ruleLink(rule, from, to, heading) }
  })
}
