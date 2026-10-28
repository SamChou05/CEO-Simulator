import { identifier, timestamp } from '../../server/attempt-evidence.mjs'
import { unique } from '../records'
import type { MissionProject } from '../missions/plan'
import type { MissionScope } from '../missions/scope'

// Only messages with a directed, active connection have a receipt on Map.
export function mapMessage(p: MissionProject, id: string, scope?: MissionScope) {
  if (!identifier(id) || !identifier(p.id) || p.activityStale || p.storageHold) return
  if (scope && (!scope.messages.has(id) || unique(p.missions ?? [], scope.mission.id) !== scope.mission))
    return
  const m = unique(p.messages, id)
  if (
    !m ||
    !m.from ||
    !identifier(m.from) ||
    !identifier(m.to) ||
    m.from === m.to ||
    !timestamp(m.at) ||
    m.dismissed ||
    m.withdrawnAt != null ||
    !['message', 'question', 'handoff'].includes(m.kind) ||
    !['sent', 'received', 'acted'].includes(m.state)
  )
    return
  const from = unique(p.workers, m.from)
  const to = unique(p.workers, m.to)
  if (!from || from.archived || !to || to.archived) return
  return m
}

export type MapRequest = {
  project: string
  demo: boolean
  frame: string
  id: string
  from: string
  to: string
  at: number
  kind: string
}

// A live update can arrive while the Map module is loading.
export function requestedPair(p: MissionProject, request: MapRequest, scope?: MissionScope) {
  if (p.id !== request.project || !!p.demo !== request.demo) return
  const m = mapMessage(p, request.id, scope)
  if (m && m.from === request.from && m.to === request.to && m.kind === request.kind && m.at === request.at)
    return JSON.stringify([m.from, m.to].sort())
}
