import { identifier } from '../../server/attempt-evidence.mjs'
import { connectionRoster, connectionTargets } from '../details/connectCommand'
import { uniqueById } from '../records'
import type { Account, Message, Project, Worker } from '../types'
import type { Link, Pair } from './connections'
import { compareMessageTime, directedMessage } from './mapMessage'
import { mapRules, ruleStatus, type MapRule } from './mapRules'

export type Direction = {
  row?: MapRule
  count: number
  latest?: Message
  oldest?: Link
}

export function directionLabel({ row }: Direction) {
  if (!row) return 'No rule'
  if (!row.link) return 'Unavailable'
  return ruleStatus(row.link.rule, row.rule.defer)
}

export const routeId = (from: string, to: string) => JSON.stringify([from, to])

export function matrixPeople(p: Project, workers: Worker[]) {
  const active = new Set(
    uniqueById(p.workers)
      .filter((w) => !w.archived && identifier(w.id) && w.provider !== 'claude')
      .map((w) => w.id),
  )
  return workers.filter((w) => active.has(w.id))
}

// The diagram combines both directions. The matrix needs distinct cells,
// including a blocked route that could not safely be drawn on the diagram.
export function matrixRoutes(p: Project, people: Worker[], accounts?: Account[], visible?: Pair[]) {
  const ids = new Set(people.map((w) => w.id))
  const routes = new Map<string, Direction>()
  function direction(from: string, to: string) {
    const id = routeId(from, to)
    let cell = routes.get(id)
    if (!cell) {
      cell = { count: 0 }
      routes.set(id, cell)
    }
    return cell
  }
  for (const row of mapRules(p)) {
    if (row.from && row.to && ids.has(row.from.id) && ids.has(row.to.id))
      direction(row.from.id, row.to.id).row = row
  }
  let max = 0
  if (visible) {
    // Reuse the Map's per-receipt filter. Looking up the entire pair
    // here could open an unrelated receipt sent in the same direction.
    for (const pair of visible)
      for (const link of pair.links) {
        const { a, b, message } = link
        if (!message || !ids.has(a) || !ids.has(b)) continue
        const cell = direction(a, b)
        max = Math.max(max, ++cell.count)
        if (!cell.latest || compareMessageTime(message, cell.latest) > 0) cell.latest = message
        if (!cell.oldest?.message || compareMessageTime(message, cell.oldest.message) < 0) cell.oldest = link
      }
  } else {
    for (const m of uniqueById(p.messages)) {
      if (!m.from || !ids.has(m.from) || !ids.has(m.to) || !directedMessage(m)) continue
      const cell = direction(m.from, m.to)
      max = Math.max(max, ++cell.count)
      if (!cell.latest || compareMessageTime(m, cell.latest) > 0) cell.latest = m
    }
  }
  // Build on the unmodified project so a name qualifier used by a card
  // never becomes part of the stored address of an agent.
  const snapshot = accounts && { accounts, projects: [p], online: accounts.some((a) => a.online) }
  const roster = connectionRoster(p, snapshot)
  function address(from: string, to: string) {
    return connectionTargets(p, snapshot, from, roster).get(to)
  }
  return { routes, max, address }
}
