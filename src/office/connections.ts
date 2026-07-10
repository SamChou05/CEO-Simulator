import { label, live, statuses } from '../model'
import { deliveryLabel, pendingAssignment } from '../messageDelivery'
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
  target: Panel
}
export type Pair = { key: string; links: Link[] }

export function waitHint(p: Project, t?: Task) {
  if (!t || t.status !== 'waiting') return
  if (t.waitReason) return { text: t.waitReason, target: { kind: 'task', id: t.id } }
  for (const id of t.deps) {
    const dependency = p.tasks.find((task) => task.id === id)
    if (
      dependency &&
      dependency.status !== 'completed' &&
      !(dependency.parent === t.id && dependency.status === 'cancelled')
    )
      return { text: 'Waiting for ' + label(p, dependency.worker), target: { kind: 'task', id } }
  }
  const question = p.messages.find(
    (m) =>
      m.from === t.worker && m.task === t.id && m.kind === 'question' && m.state !== 'acted' && !m.dismissed,
  )
  if (question)
    return {
      text: 'Waiting for ' + label(p, question.to) + ' · ' + question.text,
      target: { kind: 'message', id: question.id },
    }
}

// One visual line per pair. Preserve every directed item and its own destination.
export function connections(p: Project, hidden: string[] = []) {
  const agents = new Map(p.workers.filter((w) => !w.archived).map((w) => [w.id, w.name]))
  const tasks = new Map(p.tasks.map((t) => [t.id, t]))
  const pairs = new Map<string, Pair>()
  function add(link: Link) {
    const { a, b, kind } = link
    if (a === b || !agents.has(a) || !agents.has(b) || hidden.includes(kind)) return
    const key = JSON.stringify([a, b].sort())
    const pair = pairs.get(key)
    if (pair) pair.links.push(link)
    else pairs.set(key, { key, links: [link] })
  }
  const active = p.tasks.filter(live)
  for (const t of active) {
    for (const id of t.deps) {
      const pre = tasks.get(id)
      if (!pre || pre.parent === t.id) continue
      const checkout = t.status === 'waiting' && t.waitReason && t.codeDeps?.includes(id)
      if (pre.status === 'completed' && !checkout) continue
      add({
        a: pre.worker,
        b: t.worker,
        kind: 'dependency',
        key: JSON.stringify([t.id, id]),
        heading: checkout
          ? agents.get(t.worker) + ' needs code from ' + agents.get(pre.worker)
          : agents.get(t.worker) + ' is waiting on ' + agents.get(pre.worker),
        detail: t.title + ' · ' + (checkout ? t.waitReason : pre.title),
        state: checkout ? 'Waiting for code' : 'Dependency',
        target: { kind: 'task', id: t.id },
      })
    }
  }
  for (const m of p.messages) {
    if (!m.from || m.dismissed) continue
    add({
      a: m.from,
      b: m.to,
      kind: m.kind === 'handoff' ? 'handoff' : 'message',
      key: 'message:' + m.id,
      heading: agents.get(m.from) + ' → ' + agents.get(m.to),
      detail: m.text,
      pending: pendingAssignment(m),
      state:
        (m.kind === 'handoff' ? 'Handoff' : m.kind === 'question' ? 'Question' : 'Message') +
        ' · ' +
        deliveryLabel(m),
      target: { kind: 'message', id: m.id },
    })
  }
  for (const t of active) {
    const parent = t.parent && tasks.get(t.parent)
    if (parent)
      add({
        a: parent.worker,
        b: t.worker,
        kind: 'delegation',
        key: 'delegation:' + t.id,
        heading: agents.get(parent.worker) + ' delegated to ' + agents.get(t.worker),
        detail: t.title,
        state: statuses[t.status],
        target: { kind: 'task', id: t.id },
      })
  }
  return Array.from(pairs.values())
}
