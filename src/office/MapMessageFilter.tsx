import { useContext, useMemo } from 'react'
import { ChevronDown, ListFilter } from 'lucide-react'
import { identifier } from '../../server/attempt-evidence.mjs'
import { automaticUpdate } from '../../server/completion-address.mjs'
import type { MissionProject } from '../missions/plan'
import type { MissionScope } from '../missions/scope'
import { unique, uniqueById } from '../records'
import { useMessageStars } from '../messageStars'
import { completionSource } from '../messageWait'
import type { Account, Message, Project, Task } from '../types'
import type { UsageSnapshot } from '../usage/Usage'
import { connectionOrder, type Link, type Pair } from './connections'
import { MapAccounts } from './MapCard'
import { directedMessage } from './mapMessage'
import { receiptContext } from './mapReceiptContext'

import { filterLabels as labels, type MessageFilter } from './mapVisit'

type Kind = Exclude<MessageFilter, 'All' | 'Pending' | 'Starred' | NonNullable<Link['pending']>>
const short: Record<Kind, string> = {
  Questions: 'Questions',
  Replies: 'Replies',
  Handoffs: 'Handoffs',
  Automatic: 'Automatic',
  Standing: 'By rule',
  OneTime: 'One-time',
}
const isKind = (value: MessageFilter): value is Kind => Object.hasOwn(short, value)
const options = Object.keys(labels) as MessageFilter[]

export function filterUnavailable(value: MessageFilter) {
  return isKind(value) ? 'Message types unavailable until the Map refreshes.' : 'Pending status unavailable'
}

function question(m: Message) {
  return (
    m.kind === 'question' &&
    !m.defer &&
    m.replyTo == null &&
    m.resume == null &&
    !m.noteSource &&
    !m.updateId &&
    !m.missionQuestion &&
    !automaticUpdate(m) &&
    typeof m.text === 'string' &&
    !!m.text.trim()
  )
}

// Identify the receipt itself. A standing rule may have changed or been
// deleted since this task finished. A one-time choice stays on its task.
function messageKinds(
  m: Message,
  reply: boolean | undefined,
  messages: Map<string, Message>,
  task?: Task,
): Kind[] | undefined {
  if (m.kind === 'question') return question(m) ? ['Questions'] : undefined
  if (typeof m.text !== 'string' || !m.text.trim() || m.noteSource || m.updateId || m.missionQuestion) return
  if (automaticUpdate(m)) {
    const source = completionSource(m, task)
    return source && ['Automatic', source]
  }
  // Only the verified answer arrow is a reply. A handoff may also answer
  // a question, but never count the same receipt twice in either option.
  if (m.replyTo != null || m.resume != null) {
    const ask = m.replyTo && messages.get(m.replyTo)
    if (!reply || !ask || !directedMessage(ask) || !question(ask) || m.defer) return
    return m.kind === 'handoff' ? ['Replies', 'Handoffs'] : ['Replies']
  }
  if (m.kind === 'handoff') return ['Handoffs']
}

// Classify each arrow separately. An answered question and its undelivered
// reply share a line but only the reply belongs in the pending view.
function pendingIndex(
  p: Project & { usage?: UsageSnapshot },
  pairs: Pair[],
  isStarred: ReturnType<typeof useMessageStars>['matches'],
  scope?: MissionScope,
  accounts?: Account[],
) {
  const ids = new Map(uniqueById(p.messages).map((m) => [m.id, m]))
  const tasks = new Map(uniqueById(p.tasks).map((t) => [t.id, t]))
  const kinds = new Map<Link, Kind[]>()
  const replies = new Set(p.messages.map((m) => m.replyTo))
  const active = new Set(
    uniqueById(p.workers)
      .filter((w) => !w.archived)
      .map((w) => w.id),
  )
  const pending = new Map<Link, Link>()
  const starred = new Set<Link>()
  const waits = new Map(p.usage?.waits?.map((wait) => [wait.message, wait]))
  const context = accounts?.length ? receiptContext(p, accounts, scope) : undefined
  for (const { links } of pairs) {
    for (const link of links) {
      const m = link.message
      const receipt = link.receipt?.state
      if (
        !m ||
        !receipt ||
        ids.get(m.id) !== m ||
        !directedMessage(m) ||
        !active.has(link.a) ||
        !active.has(link.b)
      )
        continue
      const types = messageKinds(m, link.reply, ids, m.task ? tasks.get(m.task) : undefined)
      if (types) kinds.set(link, types)
      if (isStarred(p, m)) starred.add(link)
      if (
        m.state === 'acted' ||
        receipt === 'received' ||
        m.actedAt != null ||
        m.result != null ||
        replies.has(m.id)
      )
        continue
      // Only a new turn waits on the project queue. An assignment-bound
      // update, a running delivery and a received question keep their state.
      const queued = m.state === 'sent' && !m.attempt && !m.defer && !m.failed && receipt !== 'held'
      const wait = queued ? waits.get(m.id) : undefined
      const budget = wait?.worker === m.to ? wait : undefined
      const reason = queued && p.paused ? 'Project paused' : budget?.reason
      const accountWait = queued ? context?.(m)?.wait?.label : undefined
      const blocked =
        receipt === 'held' ||
        receipt === 'failed' ||
        link.queuePaused ||
        accountWait ||
        m.deliveryHold ||
        (queued && p.paused) ||
        (budget && budget.kind !== 'capacity')
      const status = blocked
        ? 'Blocked'
        : receipt === 'reply'
          ? 'Unanswered'
          : receipt === 'deferred'
            ? 'Deferred'
            : 'Waiting'
      // A deferred message that lost its reservation or an exact account
      // block should surface ahead of routine traffic in a mixed pair.
      const priority = link.priority ?? (blocked ? 2 : undefined)
      const state = reason ? link.state + ' · ' + reason : link.state
      pending.set(link, { ...link, pending: status, state, accountWait, priority })
    }
  }
  return { pending, context, starred, kinds }
}

export function useMapMessages(
  p: MissionProject,
  pairs: Pair[],
  scope: MissionScope | undefined,
  conflict: boolean | undefined,
  filter?: MessageFilter,
) {
  const { accounts } = useContext(MapAccounts)
  const { matches } = useMessageStars()
  const index = useMemo(() => {
    if (
      !filter ||
      conflict ||
      p.activityStale ||
      p.storageHold ||
      !identifier(p.id) ||
      (scope && unique(p.missions ?? [], scope.mission.id) !== scope.mission)
    )
      return
    return pendingIndex(p, pairs, matches, scope, accounts)
  }, [p, scope, conflict, pairs, accounts, matches, !!filter])
  const visible = useMemo(() => {
    if (!filter || filter === 'All') return pairs
    const matches: Pair[] = []
    if (!index) return matches
    for (const pair of pairs) {
      const links: Link[] = []
      for (const link of pair.links) {
        const item = index.pending.get(link)
        if (filter === 'Starred' || isKind(filter)) {
          if (filter === 'Starred' ? index.starred.has(link) : index.kinds.get(link)?.includes(filter))
            links.push(item ?? link)
        } else if (item && (filter === 'Pending' || item.pending === filter)) links.push(item)
      }
      if (links.length) matches.push({ key: pair.key, links: links.sort(connectionOrder) })
    }
    return matches.sort((a, b) => connectionOrder(a.links[0], b.links[0]))
  }, [pairs, filter, index])
  return { visible, index }
}

type Props = {
  pairs: Pair[]
  index?: ReturnType<typeof pendingIndex>
  value: MessageFilter
  change: (value: MessageFilter) => void
  worker?: string
  pair?: string
}

export function MapMessageFilter({ pairs, index, value, change, worker, pair }: Props) {
  const counts = useMemo(() => {
    const totals = Object.fromEntries(options.map((option) => [option, 0])) as Record<MessageFilter, number>
    for (const item of pairs) {
      const { a, b } = item.links[0]
      if ((worker && a !== worker && b !== worker) || (pair && item.key !== pair)) continue
      totals.All += item.links.length
      for (const link of item.links) {
        if (index?.starred.has(link)) totals.Starred++
        for (const kind of index?.kinds.get(link) ?? []) totals[kind]++
        const status = index?.pending.get(link)?.pending
        if (!status) continue
        totals.Pending++
        totals[status]++
      }
    }
    return totals
  }, [pairs, index, worker, pair])
  const number = (option: MessageFilter) => (option === 'All' || index ? counts[option] : '—')
  const count = number(value)
  const description = index
    ? 'Message counts for ' + (worker ? 'this agent' : pair ? 'this pair' : 'this map')
    : 'Message filters unavailable until the Map refreshes'
  const option = (key: MessageFilter) => (
    <option key={key} value={key} disabled={key !== 'All' && (!index || (!!pair && !counts[key]))}>
      {labels[key]} · {number(key)}
    </option>
  )
  return (
    <label
      className="map-message-filter"
      data-active={value !== 'All'}
      title={labels[value] + ' · ' + count + '\n' + description}
    >
      <ListFilter size={15} aria-hidden />
      <span aria-hidden>{isKind(value) ? short[value] : value === 'Unanswered' ? 'Reply due' : value}</span>
      <b aria-hidden>{count !== '—' && count > 99 ? '99+' : count}</b>
      <ChevronDown size={12} aria-hidden />
      <select
        aria-label="Filter messages"
        aria-description={description}
        value={value}
        onChange={(e) => change(e.currentTarget.value as MessageFilter)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') e.stopPropagation()
        }}
      >
        {options.filter((value) => !isKind(value)).map(option)}
        <optgroup label="By type">{options.filter(isKind).map(option)}</optgroup>
      </select>
    </label>
  )
}
