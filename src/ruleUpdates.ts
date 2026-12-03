import { accountPattern } from '../server/accounts/routing.mjs'
import { identifier, timestamp } from '../server/attempt-evidence.mjs'
import { completionText, matchesCompletionTitle } from '../server/completion-text.mjs'
import { validDeferredId } from '../server/deferred-messages.mjs'
import { messagePairs } from '../server/message-pairs.mjs'
import { pausedRecipientIndex } from '../server/paused-recipient.mjs'
import { deliveryHolds, deliveryLabel, deliveryState } from './messageDelivery'
import { deliveryConnections, standaloneDelivery } from './messageWait'
import { uniqueById } from './records'
import type { CompletionRule, Log, Message, Project, Task } from './types'
import type { UsageSnapshot } from './usage/Usage'

export type RuleUpdate = { message: Message; origin?: Task }
export type UpdateHistory = { rows: RuleUpdate[]; skip?: ReturnType<typeof recentSkip> }

const skipReasons: Record<NonNullable<Log['completionSkip']>['reason'], string> = {
  archive: 'The recipient was being archived.',
  recipient: 'The recipient was unavailable.',
  'account-changed': 'An agent’s account changed after this rule was saved.',
  accounts: 'Relay could not verify both agents’ accounts.',
  'queue-full': 'The queue had no room for this update (8 messages or 16 KiB).',
  queue: 'The recipient’s queue could not accept the update.',
}

// Only recent Activity is in the project snapshot. Never parse older prose,
// trust a display name, or use the free-form log detail as the reason.
function recentSkip(
  rule: CompletionRule,
  events: Log[],
  messages: Message[],
  owners: Map<string, CompletionRule | undefined>,
  uniqueEvents: Set<Log>,
  tasks: Map<string, Task>,
) {
  const lineage = rule.origin ?? rule.id
  // A task cannot have both a receipt and a skip for the same connection,
  // or several different explanations for the same decision.
  const conflict = new Set(messages.map((m) => m.task))
  const seen = new Set<string | undefined>()
  for (const e of events) {
    if (seen.has(e.ref)) conflict.add(e.ref)
    seen.add(e.ref)
  }
  for (const e of events) {
    const skip = e.completionSkip
    const task = e.ref && tasks.get(e.ref)
    if (
      !skip ||
      !uniqueEvents.has(e) ||
      !identifier(e.id) ||
      !timestamp(e.at) ||
      e.kind !== 'task' ||
      e.worker !== rule.from ||
      !task ||
      !identifier(e.ref) ||
      conflict.has(e.ref) ||
      task.worker !== rule.from ||
      task.status !== 'completed' ||
      typeof task.title !== 'string' ||
      !task.title.trim() ||
      task.completionUpdate !== undefined ||
      !identifier(skip.rule) ||
      (owners.has(skip.rule) && owners.get(skip.rule) !== rule) ||
      (rule.id === lineage && skip.rule !== rule.id) ||
      skip.to !== rule.to ||
      skip.fromAccount !== rule.fromAccount ||
      skip.toAccount !== rule.toAccount ||
      typeof skip.reason !== 'string' ||
      !Object.hasOwn(skipReasons, skip.reason)
    )
      continue
    return { at: e.at, earlier: skip.rule !== rule.id, reason: skipReasons[skip.reason], task }
  }
}

function append<T>(byId: Map<string, T[]>, key: string | undefined, value: T) {
  if (!key) return
  const rows = byId.get(key)
  if (rows) rows.push(value)
  else byId.set(key, [value])
}

// Build the same evidence once for the Map list and the editor. Check for
// collisions across the whole project before looking at a filtered direction.
export function ruleUpdates(p: Project) {
  const owners = new Map<string, CompletionRule | undefined>()
  const directions = new Map<string, CompletionRule | undefined>()
  const direction = (r: CompletionRule) => JSON.stringify([r.from, r.to])
  for (const r of p.completionRules ?? []) {
    if (!r) continue
    for (const id of new Set([r.id, r.origin])) {
      if (id) owners.set(id, owners.has(id) ? undefined : r)
    }
    const key = direction(r)
    directions.set(key, directions.has(key) ? undefined : r)
  }
  const messages = new Map<string, Message[]>()
  const skips = new Map<string, Log[]>()
  for (const m of p.messages) append(messages, m.completionRule, m)
  for (const event of p.events ?? []) append(skips, event?.completionSkip?.origin, event)
  const uniqueEvents = new Set(skips.size ? uniqueById(p.events) : [])
  const tasks = new Map((skips.size ? uniqueById(p.tasks) : []).map((t) => [t.id, t]))
  const pair = messages.size && messagePairs(p)
  return (rule: CompletionRule): UpdateHistory | undefined => {
    const lineage = rule.origin ?? rule.id
    if (
      !identifier(lineage) ||
      !identifier(rule.id) ||
      owners.get(lineage) !== rule ||
      owners.get(rule.id) !== rule ||
      directions.get(direction(rule)) !== rule ||
      ![rule.fromAccount, rule.toAccount].every((id) => typeof id === 'string' && accountPattern.test(id))
    )
      return
    const receipts = messages.get(lineage) ?? []
    const events = skips.get(lineage)
    const skip = events && recentSkip(rule, events, receipts, owners, uniqueEvents, tasks)
    const rows: RuleUpdate[] = []
    for (const m of receipts) {
      if (
        m.oneTime !== undefined ||
        m.createdByUser ||
        m.from !== rule.from ||
        m.to !== rule.to ||
        m.fromAccount !== rule.fromAccount ||
        m.toAccount !== rule.toAccount ||
        m.kind !== 'message' ||
        !standaloneDelivery(m) ||
        !identifier(m.id) ||
        (m.defer && !validDeferredId(m.id)) ||
        !['sent', 'received', 'acted'].includes(m.state) ||
        !timestamp(m.at) ||
        typeof m.text !== 'string'
      )
        continue
      const links = pair && pair(m)
      if (!links || links.origin?.completionUpdate !== undefined) continue
      rows.push({ message: m, origin: links.origin })
    }
    return { rows: rows.sort((a, b) => b.message.at - a.message.at), skip }
  }
}

// A receipt records the lineage, not the exact revision. Only distinguish
// older settings when they differ from what the saved rule would produce.
// A request for a separate turn started as a deferred update.
export function earlierVersion(rule: CompletionRule, m: Message, task?: Task) {
  if (!rule.origin || rule.origin === rule.id) return false
  if (rule.defer !== !!(m.defer || m.separateDeliveryAt)) return true
  return (
    task?.worker === m.from &&
    task?.status === 'completed' &&
    typeof task.title === 'string' &&
    (!matchesCompletionTitle(task.title, rule.titleContains) || completionText(rule, task) !== m.text)
  )
}

export function updateStatuses(
  p: Project & { usage?: UsageSnapshot },
  snapshot?: Parameters<typeof deliveryConnections>[1],
) {
  const hold = deliveryHolds(p)
  const paused = pausedRecipientIndex(p)
  const account = deliveryConnections(p, snapshot)
  return (m: Message) => {
    const held = hold(m)
    const state = deliveryState(m)
    const status = deliveryLabel(m, held)
    if (held) return status + (held === 'accounts' ? ' · Check accounts' : '')
    if (state === 'sent' && m.attempt) return 'Awaiting receipt'
    if (state !== 'sent' && state !== 'queued' && state !== 'retry') return status
    const wait = p.usage?.waits?.find((w) => w.worker === m.to && w.message === m.id)
    if (!m.attempt && p.paused) return 'Project paused'
    if (paused(m)) return 'Queue paused'
    if (wait && !m.attempt) return wait.kind === 'capacity' ? 'Waiting for capacity' : 'Budget hold'
    return account(m)?.label ?? (state === 'sent' ? 'Awaiting receipt' : status)
  }
}
