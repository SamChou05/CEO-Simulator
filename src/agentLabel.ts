import type { MissionScope } from './missions/scope'
import type { Project, Worker } from './types'

const fold = (value: string) => value.normalize().trim().replace(/\s+/gu, ' ').toLowerCase()

// Only display copies carry these parts. A literal name can contain the
// same separator and suffix as a generated label.
export const agentTag = Symbol('agentTag')
export type DisplayWorker = Worker & { [agentTag]?: { name: string; tag: string } }

// When the final six characters collide, find a short portion that occurs
// in only one ID. A stable number covers IDs with no unique short portion.
function cardTags(group: Worker[], suffixes: Map<string, number>, tags: Map<string, string>) {
  const collisions = []
  for (const { id } of group) {
    const short = id.slice(-6)
    if (suffixes.get(fold(short)) === 1 && /^[a-z0-9_-]+$/i.test(short)) tags.set(id, short)
    else collisions.push(id)
  }
  if (!collisions.length) return
  const parts = (id: string) => id.match(/[a-z0-9]{1,6}/gi) ?? []
  const counts = new Map<string, number>()
  for (const { id } of group) {
    for (const part of new Set(parts(id).map(fold))) counts.set(part, (counts.get(part) ?? 0) + 1)
  }
  collisions.sort().forEach((id, index) => {
    const part = parts(id).find((part) => counts.get(fold(part)) === 1 && !suffixes.has(fold(part)))
    tags.set(id, part ?? '#' + (index + 1))
  })
}

// Qualify names within the surface's roster, before search or selection
// narrows it. A displayed label must never be used as the message address.
export function agentLabels(workers: Worker[], tags?: Map<string, string>) {
  const groups = new Map<string, Worker[]>()
  for (const worker of workers) {
    if (typeof worker?.name !== 'string' || typeof worker.id !== 'string' || !worker.id) continue
    const key = fold(worker.name)
    const group = groups.get(key)
    if (group) group.push(worker)
    else groups.set(key, [worker])
  }
  const labels = new Map<string, string>()
  if (groups.size === workers.length) return labels

  // A literal name can itself be "Alex · 123456". Reserve all real names
  // first, then resolve even colliding full labels in stable ID order.
  const reserved = new Set(groups.keys())
  const duplicates = []
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const suffixes = new Map<string, number>()
    for (const worker of group) {
      const key = fold(worker.id.slice(-6))
      suffixes.set(key, (suffixes.get(key) ?? 0) + 1)
    }
    if (tags) cardTags(group, suffixes, tags)
    for (const worker of group) {
      const short = worker.id.slice(-6)
      const full = worker.name + ' · ' + worker.id
      const compact = worker.name + ' · ' + short
      const useShort = suffixes.get(fold(short)) === 1 && !reserved.has(fold(compact))
      duplicates.push({ id: worker.id, name: useShort ? compact : full, full })
    }
  }
  duplicates.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  for (const { id, name, full } of duplicates) {
    let label = name
    let index = 2
    while (reserved.has(fold(label))) label = full + ' (' + index++ + ')'
    labels.set(id, label)
    reserved.add(fold(label))
  }
  return labels
}

export function agentLabel(workers: Worker[], worker?: Worker) {
  if (worker) return agentLabels(workers).get(worker.id) ?? worker.name
}

// Cards, directed edges and inspector controls share one display roster.
// Filtering connections or selecting a different pair must not rename them.
export function displayRoster(p: Project, scope?: MissionScope) {
  const visible = (w: Worker) => !w.archived && (!scope || scope.participants.has(w.id))
  const tags = new Map<string, string>()
  // A mission can hide a colliding suffix. Use the project-wide spelling
  // for names that still need a qualifier in this view.
  const local = scope && agentLabels(p.workers.filter(visible))
  if (local && !local.size) return p
  const active = p.workers.filter((w) => !w.archived)
  const labels = agentLabels(active, p.demo ? undefined : tags)
  if (!labels.size) return p
  // Archived names and suffixes still reserve labels in message history.
  // Match that spelling only for visible duplicates, keeping active card tags.
  const history = !p.demo && active.length !== p.workers.length ? agentLabels(p.workers) : undefined
  return {
    ...p,
    workers: p.workers.map((w) => {
      const name = labels.get(w.id)
      if (!name || !visible(w) || (local && !local.has(w.id))) return w
      const copy: DisplayWorker = { ...w, name: history?.get(w.id) ?? name }
      const tag = tags.get(w.id)
      if (tag) copy[agentTag] = { name: w.name, tag }
      return copy
    }),
  }
}
