import { developerSenders } from '../peerLabels'
import { waitingForCode } from '../attention/codeWait.mjs'
import { gateAction, workGate } from '../attention/workGate.mjs'
import { delegatedWait } from '../attention/delegatedWait.mjs'
import { isPermission } from '../attention/signals.mjs'
import { live, statuses } from '../model'
import { unique } from '../records'
import { workerWait } from '../attention/workerWait'
import { deliveryLabel, type DeliveryHold, deliveryState, priorReceipt } from '../messageDelivery'
import { messageLinks } from '../messageExchange'
import type { MissionProject } from '../missions/plan'
import { messageTaskIds, type MissionScope } from '../missions/scope'
import { taskMissionNames } from '../missions/taskMissionNames'
import type { Message, Panel, Project, Task } from '../types'

export const kinds = ['message', 'handoff', 'dependency', 'delegation'] as const
export type Kind = (typeof kinds)[number]
export type TaskEdge = {
  from: Task
  to: Task
  relation: 'Prerequisite' | 'External prerequisite' | 'Delegated work' | 'Shared files'
}
export type Link = {
  rule?: 'ready' | 'paused' | 'review'
  sharing?: string
  a: string
  b: string
  key: string
  // Only the Map adds planned updates. They have no message or receipt.
  kind: Kind | 'planned'
  heading: string
  reassigned?: boolean
  detail: string
  state: string
  message?: Message
  byUser?: boolean
  reply?: boolean
  inbox?: boolean
  queuePaused?: boolean
  // Only populated for individual receipts in a filtered Map view.
  pending?: 'Unanswered' | 'Waiting' | 'Blocked' | 'Deferred'
  accountWait?: string
  receipt?: ReturnType<typeof receipt>
  priority?: number
  target: Panel
  waits?: TaskEdge[]
}
export type Pair = { key: string; links: Link[] }

function receipt(m: Message, hold?: DeliveryHold, inbox = false) {
  if (hold) return { state: 'held', text: deliveryLabel(m, hold) } as const
  const state = deliveryState(m)
  if (state === 'dismissed' || state === 'withdrawn') return
  if (state === 'received' && m.kind === 'question')
    return { state: 'reply', text: inbox ? 'Answer in Inbox' : 'Reply pending' } as const
  return { state, text: deliveryLabel(m) } as const
}

export const acted = (link: Link) => link.receipt?.state === 'acted'
export type ConnectionStatus = 'All' | 'Open' | 'Acted on'
export const matchesStatus = (link: Link, filter: ConnectionStatus) =>
  filter === 'All' || acted(link) === (filter === 'Acted on')
export function latest(m?: Message) {
  if (!m) return 0
  if (m.state === 'sent') return priorReceipt(m) ?? m.at ?? 0
  return m.actedAt ?? m.receivedAt ?? m.at ?? 0
}

// Keep actionable holds ahead of ordinary traffic. Sorting the flattened
// rows prevents an old exchange resurfacing just because its pair is busy.
function rank(link: Link) {
  if (link.priority !== undefined) return link.priority
  if (link.receipt?.state === 'failed') return 2
  if (acted(link)) return 7
  if (link.receipt?.state === 'deferred') return 6
  if (link.kind === 'delegation') return 5
  if (!link.message || link.message.kind === 'question') return 3
  return 4
}
export function connectionOrder(a: Link, b: Link) {
  return rank(a) - rank(b) || latest(b.message) - latest(a.message)
}

const join = (...parts: (string | undefined | false)[]) => parts.filter(Boolean).join(' · ')

export function missionLabels(p: MissionProject) {
  const names = taskMissionNames(p)
  // A reused stage ID is local to its run. Never attach a stage number
  // to an ambiguous claim or a task excluded by the mission index.
  const stages = new Map<string, number | undefined>()
  for (const mission of p.missions ?? []) {
    if (!Array.isArray(mission.steps)) continue
    mission.steps.forEach((step, index) => {
      if (step && names.has(step.task)) stages.set(step.task, stages.has(step.task) ? undefined : index + 1)
    })
  }
  for (const [id, stage] of stages) if (stage) names.set(id, join(names.get(id), 'Stage ' + stage))
  return (id?: string) => (names.size ? (id && names.get(id)) || 'Outside missions' : undefined)
}

export { waitingForCode }

export function waitHint(p: Project, t?: Task, gate = t?.status === 'waiting' ? workGate(p, t) : undefined) {
  const wait = workerWait(p, t, gate)
  if (t && wait) return { ...wait, text: join(wait.text, missionLabels(p)(t.id)) }
}

// One visual line per pair. Preserve every directed item and its own destination.
export function connections(p: MissionProject, hidden: string[] = [], scope?: MissionScope) {
  const agents = new Map(p.workers.filter((w) => !w.archived).map((w) => [w.id, w.name]))
  const tasks = new Map(p.tasks.map((t) => [t.id, t]))
  const pairs = new Map<string, Pair>()
  const mission = missionLabels(p)
  const gates = new Map<string, ReturnType<typeof workGate>>()
  function request(t: Task) {
    if (!gates.has(t.id)) gates.set(t.id, workGate(p, t))
    return gates.get(t.id)
  }
  // Do not redirect every edge to the same request on an unrelated sibling.
  function action(t: Task, pre?: Task) {
    const own = request(t)
    const gate = pre && !own?.direct ? request(pre) : own
    if (!gate) return
    return { ...gateAction(p, gate), priority: isPermission(gate.issue) ? 0 : 1 }
  }
  function add(link: Link) {
    const { a, b, kind } = link
    if (a === b || !agents.has(a) || !agents.has(b) || hidden.includes(kind)) return
    const key = JSON.stringify([a, b].sort())
    const pair = pairs.get(key)
    if (pair) pair.links.push(link)
    else pairs.set(key, { key, links: [link] })
  }
  // Filter by the dependent task. A stage can be waiting on outside work,
  // even on a completed task in another checkout.
  const active = p.tasks.filter((t) => live(t) && (!scope || scope.tasks.has(t.id)))
  // A lead can wait for a child, or vice versa. Annotate their existing
  // delegation only for the in-scope waiter, never add a dependency.
  const shared = new Map<string, NonNullable<ReturnType<typeof delegatedWait>>>()
  for (const t of active) {
    const wait = delegatedWait(p, t)
    if (wait) shared.set(t.parent === wait.blocker.id ? t.id : wait.blocker.id, wait)
    const code = waitingForCode(p, t, tasks)
    for (const id of t.deps) {
      const pre = tasks.get(id)
      if (!pre || pre.parent === t.id) continue
      const checkout = code && t.codeDeps?.includes(id)
      if (pre.status === 'completed' && !checkout) continue
      // A move pin has no edge of its own. When it accompanies a real
      // code dependency, the snapshot does not identify which revision failed.
      const combined = checkout && !!t.moveCommit
      const cancelled = pre.status === 'cancelled'
      const review = action(t, pre)
      const state = cancelled
        ? 'Prerequisite cancelled'
        : combined
          ? 'Check receiving checkout'
          : checkout
            ? 'Waiting for code'
            : scope?.prerequisites.has(id)
              ? 'External prerequisite'
              : 'Dependency'
      add({
        a: pre.worker,
        b: t.worker,
        kind: 'dependency',
        waits: live(pre)
          ? [
              {
                from: t,
                to: pre,
                relation: scope?.prerequisites.has(id) ? 'External prerequisite' : 'Prerequisite',
              },
            ]
          : undefined,
        key: JSON.stringify([t.id, id]),
        heading: cancelled
          ? agents.get(t.worker) + ' needs a replacement for ' + agents.get(pre.worker) + '’s task'
          : combined
            ? agents.get(t.worker) + ' · Code from ' + agents.get(pre.worker) + '’s completed task'
            : checkout
              ? agents.get(t.worker) + ' needs code from ' + agents.get(pre.worker)
              : agents.get(t.worker) + ' is waiting on ' + agents.get(pre.worker),
        detail: join(t.title, checkout && !combined ? t.waitReason : pre.title, review?.hint),
        state: join(state, review?.label || (cancelled && 'Edit prerequisites'), mission(t.id)),
        target: review?.panel || { kind: 'task', id: t.id, ...(cancelled && { tab: 'edit' }) },
        priority: review?.priority ?? (cancelled ? 1 : undefined),
      })
    }
  }
  if (!hidden.includes('message') || !hidden.includes('handoff')) {
    messageConnections(p, agents, mission, add, scope)
  }
  for (const t of active) {
    const parent = t.parent && tasks.get(t.parent)
    if (parent) {
      const origin = t.delegationOrigin
      const reassigned =
        !!origin && (origin.reassigned || origin.from !== parent.worker || origin.to !== t.worker)
      const review = action(t)
      const wait = shared.get(t.id)
      const waiter = wait?.blocker === parent ? t : parent
      // A lead can still be working while the child waits to use the
      // same files. Preserve both facts without inventing a dependency.
      const waits: TaskEdge[] = []
      if (live(parent)) {
        if (wait) waits.push({ from: waiter, to: wait.blocker, relation: 'Shared files' })
        if ((!wait || waiter === t) && (!scope || scope.tasks.has(parent.id)))
          waits.push({ from: parent, to: t, relation: 'Delegated work' })
      }
      add({
        a: parent.worker,
        b: t.worker,
        kind: 'delegation',
        reassigned,
        waits,
        key: 'delegation:' + t.id,
        heading: wait
          ? join(agents.get(waiter.worker), wait.text)
          : reassigned
            ? agents.get(parent.worker) + ' · work reassigned to ' + agents.get(t.worker)
            : agents.get(parent.worker) + ' delegated to ' + agents.get(t.worker),
        detail: wait ? join(waiter.title, wait.blocker.title, review?.hint) : join(t.title, review?.hint),
        state: join(
          wait ? 'Shared files' : statuses[t.status],
          review?.label,
          mission(wait ? waiter.id : t.id),
        ),
        target: review?.panel || wait?.panel || { kind: 'task', id: t.id },
        priority: review?.priority ?? (wait ? 3 : undefined),
      })
    }
  }
  // The route and its picker should feature the same decision or exchange.
  for (const pair of pairs.values()) pair.links.sort(connectionOrder)
  return Array.from(pairs.values())
}

// Split chats need the same directed receipts as the Map, without walking
// task dependencies or building links for the rest of the project.
export function messageConnections(
  p: MissionProject,
  agents: ReadonlyMap<string, string>,
  mission: ReturnType<typeof missionLabels>,
  add: (link: Link) => void,
  scope?: MissionScope,
) {
  const origins = messageTaskIds(p.messages)
  const lookup = messageLinks(p)
  const byUser = developerSenders(p, lookup)
  const current = !scope || unique(p.missions ?? [], scope.mission.id) === scope.mission
  for (const m of p.messages) {
    if (
      !m.from ||
      m.from === m.to ||
      !agents.has(m.from) ||
      !agents.has(m.to) ||
      m.dismissed ||
      (scope && !scope.messages.has(m.id))
    )
      continue
    const exchange = lookup(m)
    const personal = byUser(m)
    const hold = exchange?.hold
    const reply = exchange?.reply === m
    // A pending reply may be waiting for the receiving worker. Elevate only
    // an escalation verified by messageLinks in this exact mission.
    const inbox = !!exchange?.inbox && !hold && current && (!scope || !m.task || scope.tasks.has(m.task))
    // An acted question also links to the paused reply, but this arrow
    // represents only the message travelling in its own direction.
    const queuePaused = !p.activityStale && !!exchange?.paused && exchange.question !== m && !hold
    add({
      a: m.from,
      b: m.to,
      kind: m.kind === 'handoff' ? 'handoff' : 'message',
      key: 'message:' + m.id,
      heading: (personal ? 'You for ' : '') + agents.get(m.from) + ' → ' + agents.get(m.to),
      ...(personal && { byUser: true }),
      detail: m.text,
      message: m,
      reply,
      queuePaused,
      ...(inbox && { inbox }),
      receipt: receipt(m, hold, inbox),
      priority: hold || inbox ? 1 : queuePaused ? 2 : undefined,
      state: join(
        m.kind === 'handoff' ? 'Handoff' : m.kind === 'question' ? 'Question' : !reply && 'Message',
        reply && 'Reply',
        deliveryLabel(m, hold),
        queuePaused && 'Queue paused',
        mission(origins.get(m.id)),
      ),
      target: { kind: 'message', id: m.id },
    })
  }
}
