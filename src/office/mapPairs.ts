import type { MissionProject } from '../missions/plan'
import type { MissionScope } from '../missions/scope'
import { live } from '../model'
import { unique, uniqueById } from '../records'
import type { Message } from '../types'
import { identifier } from '../../server/attempt-evidence.mjs'
import { ruleAccountsMatch } from '../../server/completion-address.mjs'
import { connections, connectionOrder, type Pair, type Link } from './connections'
import type { Layer } from './mapVisit'
import { mapRules, type MapRule } from './mapRules'

// Project All onto Messages without rebuilding every receipt. Preserve the
// original pair order on ties: a dependency can introduce a pair before its
// first message, and the most recent message is not necessarily first.
export function messageProjection(p: MissionProject, all: Pair[]) {
  if (all.every((pair) => pair.links.every((link) => link.message))) return all
  const byMessage = new Map<Message, Pair>()
  for (const pair of all) {
    const links = pair.links.filter((link) => link.message)
    const row = links.length === pair.links.length ? pair : { key: pair.key, links }
    for (const link of links) if (link.message) byMessage.set(link.message, row)
  }
  const pairs = new Set<Pair>()
  for (const message of p.messages) {
    const pair = byMessage.get(message)
    if (pair) pairs.add(pair)
  }
  return Array.from(pairs).sort((a, b) => connectionOrder(a.links[0], b.links[0]))
}

// A planned update points to its assignment. Only the resulting message can
// have a receipt, play in Replay or move along the route.
function plannedUpdates(p: MissionProject, scope: MissionScope | undefined, append: (link: Link) => void) {
  if (p.activityStale || p.storageHold || !identifier(p.id)) return
  if (scope && unique(p.missions ?? [], scope.mission.id) !== scope.mission) return
  if (!p.tasks.some((t) => t.completionUpdate?.mode === 'once' && live(t))) return
  const agents = new Map(
    uniqueById(p.workers)
      .filter((w) => !w.archived)
      .map((w) => [w.id, w]),
  )
  for (const task of uniqueById(p.tasks)) {
    const choice = task.completionUpdate
    if (!live(task) || choice?.mode !== 'once' || choice.from !== task.worker) continue
    if (
      scope &&
      (!scope.tasks.has(task.id) ||
        !scope.participants.has(choice.from) ||
        !scope.participants.has(choice.to))
    )
      continue
    const from = agents.get(choice.from)
    const to = agents.get(choice.to)
    if (
      !from ||
      !to ||
      from === to ||
      !identifier(task.id) ||
      !identifier(choice.id) ||
      !identifier(from.id) ||
      !identifier(to.id) ||
      typeof choice.defer !== 'boolean' ||
      !ruleAccountsMatch(choice, from, to)
    )
      continue
    append({
      key: 'planned:' + JSON.stringify([task.id, choice.id, from.id, to.id]),
      a: from.id,
      b: to.id,
      kind: 'planned',
      heading: from.name + ' → ' + to.name,
      state:
        'One-time update · ' +
        (task.review ? 'After approval' : 'On completion') +
        (choice.defer ? ' · Next assignment' : ' · As soon as possible'),
      detail: task.title,
      target: { kind: 'task', id: task.id },
      priority: 9,
    })
  }
}

export function mapPairs(
  p: MissionProject,
  layer: Layer,
  scope?: MissionScope,
  projectConflict = false,
  rules?: MapRule[],
) {
  const pairs: Pair[] =
    layer === 'Rules'
      ? []
      : connections(
          p,
          layer === 'Work'
            ? ['message', 'handoff']
            : layer === 'Messages'
              ? ['dependency', 'delegation']
              : [],
          scope,
        )
  // Keep existing work, receipts and standing rules first on mixed pairs.
  // Index the routes only when there's a setting to attach.
  let index: Map<string, Pair> | undefined
  function append(link: Link) {
    index ??= new Map(pairs.map((pair) => [pair.key, pair]))
    const key = JSON.stringify([link.a, link.b].sort())
    const existing = index.get(key)
    if (existing) existing.links.push(link)
    else {
      const pair = { key, links: [link] }
      pairs.push(pair)
      index.set(key, pair)
    }
  }
  if (!scope && (layer === 'Rules' || layer === 'All')) {
    for (const row of rules ?? mapRules(p, projectConflict)) if (row.link) append(row.link)
  }
  if (!projectConflict && (layer === 'All' || layer === 'Work')) plannedUpdates(p, scope, append)
  return pairs.sort((a, b) => connectionOrder(a.links[0], b.links[0]))
}
