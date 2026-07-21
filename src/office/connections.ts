import { gateAction, workGate } from '../attention/workGate.mjs'
import { delegatedWait } from '../attention/delegatedWait.mjs'
import { isPermission } from '../attention/signals.mjs'
import { label, live, statuses } from '../model'
import { deliveryLabel, pendingAssignment } from '../messageDelivery'
import type { MissionProject } from '../missions/plan'
import { messageTaskIds, type MissionScope } from '../missions/scope'
import { taskMissionNames } from '../missions/taskMissionNames'
import type { Panel, Project, Task } from '../types'

export const kinds = ['message', 'handoff', 'dependency', 'delegation'] as const
export type Kind = (typeof kinds)[number]
export type Link = {
  a: string
  b: string
  key: string
  kind: Kind
  heading: string
  detail: string
  state: string
  pending?: boolean
  priority?: number
  target: Panel
}
export type Pair = { key: string; links: Link[] }

const join = (...parts: (string | undefined | false)[]) => parts.filter(Boolean).join(' · ')

function missionLabels(p: MissionProject) {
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

// A code hold is only possible after the prerequisites have completed.
// A cancelled delegate is reported back to its lead without holding the lead.
export function waitingForCode(p: Project, t?: Task): boolean {
  if (t?.status !== 'waiting' || !t.waitReason || !t.codeDeps?.length) return false
  return (
    t.codeDeps.every((id) => t.deps.includes(id)) &&
    t.deps.every((id) => {
      const dep = p.tasks.find((item) => item.id === id)
      return (
        dep?.status === 'completed' ||
        (dep?.status === 'cancelled' && dep.parent === t.id && !t.codeDeps?.includes(id))
      )
    })
  )
}

export function waitHint(p: Project, t?: Task) {
  if (t?.status === 'queued') {
    const wait = delegatedWait(p, t)
    if (wait) return { text: join(wait.text, missionLabels(p)(t.id)), target: wait.panel }
  }
  if (!t || t.status !== 'waiting') return
  const mission = missionLabels(p)(t.id)
  const gate = workGate(p, t)
  if (gate) {
    const { label: action, hint, panel } = gateAction(p, gate)
    const prerequisite = !gate.direct && p.tasks.find((item) => item.id === gate.task)
    return {
      text: prerequisite
        ? join('Waiting for ' + label(p, prerequisite.worker), hint, action, mission)
        : join(action, hint, mission),
      target: panel,
    }
  }
  let pending: Task | undefined
  for (const id of t.deps) {
    const dependency = p.tasks.find((task) => task.id === id)
    if (
      dependency?.status === 'completed' ||
      (dependency?.status === 'cancelled' && dependency.parent === t.id)
    )
      continue
    if (!dependency || dependency.status === 'cancelled') {
      const reason = dependency ? 'Prerequisite cancelled · ' + dependency.title : 'Prerequisite missing'
      return {
        text: join(reason, 'Edit prerequisites', mission),
        target: { kind: 'task', id: t.id, tab: 'edit' },
      }
    }
    pending ??= dependency
  }
  if (pending)
    return {
      text: join('Waiting for ' + label(p, pending.worker), mission),
      target: { kind: 'task', id: pending.id },
    }
  if (t.waitReason) return { text: join(t.waitReason, mission), target: { kind: 'task', id: t.id } }
  const question = p.messages.find(
    (m) =>
      m.from === t.worker && m.task === t.id && m.kind === 'question' && m.state !== 'acted' && !m.dismissed,
  )
  if (question)
    return {
      text: join('Waiting for ' + label(p, question.to), question.text, mission),
      target: { kind: 'message', id: question.id },
    }
}

// One visual line per pair. Preserve every directed item and its own destination.
export function connections(p: Project, hidden: string[] = [], scope?: MissionScope) {
  const agents = new Map(p.workers.filter((w) => !w.archived).map((w) => [w.id, w.name]))
  const tasks = new Map(p.tasks.map((t) => [t.id, t]))
  const pairs = new Map<string, Pair>()
  const mission = missionLabels(p)
  const origins = messageTaskIds(p.messages)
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
    const code = waitingForCode(p, t)
    for (const id of t.deps) {
      const pre = tasks.get(id)
      if (!pre || pre.parent === t.id) continue
      const checkout = code && t.codeDeps?.includes(id)
      if (pre.status === 'completed' && !checkout) continue
      const cancelled = pre.status === 'cancelled'
      const review = action(t, pre)
      const state = cancelled
        ? 'Prerequisite cancelled'
        : checkout
          ? 'Waiting for code'
          : scope?.prerequisites.has(id)
            ? 'External prerequisite'
            : 'Dependency'
      add({
        a: pre.worker,
        b: t.worker,
        kind: 'dependency',
        key: JSON.stringify([t.id, id]),
        heading: cancelled
          ? agents.get(t.worker) + ' needs a replacement for ' + agents.get(pre.worker) + '’s task'
          : checkout
            ? agents.get(t.worker) + ' needs code from ' + agents.get(pre.worker)
            : agents.get(t.worker) + ' is waiting on ' + agents.get(pre.worker),
        detail: join(t.title, checkout ? t.waitReason : pre.title, review?.hint),
        state: join(state, review?.label || (cancelled && 'Edit prerequisites'), mission(t.id)),
        target: review?.panel || { kind: 'task', id: t.id, ...(cancelled && { tab: 'edit' }) },
        priority: review?.priority ?? (cancelled ? 1 : undefined),
      })
    }
  }
  for (const m of p.messages) {
    if (!m.from || m.dismissed || (scope && !scope.messages.has(m.id))) continue
    add({
      a: m.from,
      b: m.to,
      kind: m.kind === 'handoff' ? 'handoff' : 'message',
      key: 'message:' + m.id,
      heading: agents.get(m.from) + ' → ' + agents.get(m.to),
      detail: m.text,
      pending: pendingAssignment(m),
      state: join(
        m.kind === 'handoff' ? 'Handoff' : m.kind === 'question' ? 'Question' : 'Message',
        deliveryLabel(m),
        mission(origins.get(m.id)),
      ),
      target: { kind: 'message', id: m.id },
    })
  }
  for (const t of active) {
    const parent = t.parent && tasks.get(t.parent)
    if (parent) {
      const review = action(t)
      const wait = shared.get(t.id)
      const waiter = wait?.blocker === parent ? t : parent
      add({
        a: parent.worker,
        b: t.worker,
        kind: 'delegation',
        key: 'delegation:' + t.id,
        heading: wait
          ? join(agents.get(waiter.worker), wait.text)
          : agents.get(parent.worker) + ' delegated to ' + agents.get(t.worker),
        detail: wait ? join(waiter.title, wait.blocker.title, review?.hint) : join(t.title, review?.hint),
        state: join(
          wait ? 'Shared files' : statuses[t.status],
          review?.label,
          mission(wait ? waiter.id : t.id),
        ),
        target: review?.panel || wait?.panel || { kind: 'task', id: t.id },
        priority: review?.priority,
      })
    }
  }
  return Array.from(pairs.values())
}
