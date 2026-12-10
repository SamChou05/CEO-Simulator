import { useLayoutEffect, useSyncExternalStore } from 'react'
import { identifier, timestamp } from '../../server/attempt-evidence.mjs'
import { uniqueById } from '../records'
import type { Project, Task } from '../types'
import type { Mission, MissionProject } from '../missions/plan'
import { missionScope, type MissionScope } from '../missions/scope'
import type { MapRequest } from './mapMessage'
import type { Link } from './connections'
import { validMembers } from './mapGroupStore'
import { validMapZoom, type MapZoom } from './mapZoomStore'

const layers = ['All', 'Work', 'Messages', 'Files', 'Rules'] as const
export type Layer = (typeof layers)[number]
export type MessageFilter =
  | 'All'
  | 'Pending'
  | 'Starred'
  | NonNullable<Link['pending']>
  | 'Questions'
  | 'Replies'
  | 'Handoffs'
  | 'Automatic'
  | 'Standing'
  | 'OneTime'
export const filterLabels: Record<MessageFilter, string> = {
  All: 'All messages',
  Pending: 'Pending',
  Unanswered: 'Awaiting reply',
  Waiting: 'Awaiting delivery',
  Blocked: 'Blocked',
  Deferred: 'Deferred',
  Starred: 'Starred',
  Questions: 'Questions',
  Replies: 'Replies',
  Handoffs: 'Handoffs',
  Automatic: 'Automatic task updates',
  Standing: 'Standing rule updates',
  OneTime: 'One-time updates',
}
export type MapGroupView = { ids: string[]; zoom: MapZoom }
export type MapView = { layer: Layer; filter?: MessageFilter; group?: MapGroupView }
export type MapDestination =
  | MapRequest
  | { showTask: import('./taskTrace').TaskTrace }
  | { showTeam: string }
  | { showMission: string }
  | { layout: MapView; key: string }

export function validMapView(view: MapView) {
  return (
    layers.includes(view?.layer) &&
    (view.group === undefined ||
      (Array.isArray(view.group?.ids) &&
        validMembers(view.group.ids) &&
        validMapZoom(view.group.zoom) &&
        Object.keys(view.group).length === 2)) &&
    (view.filter === undefined ||
      (view.layer === 'Messages' &&
        typeof view.filter === 'string' &&
        Object.hasOwn(filterLabels, view.filter)))
  )
}
export function groupSize(group: MapGroupView) {
  return group.ids.length + (group.ids.length === 1 ? ' agent' : ' agents')
}

export function layerName({ layer, filter, group }: MapView) {
  const title = layer === 'Messages' && filter ? filterLabels[filter] : layer
  return group ? title + ' · Group of ' + groupSize(group) : title
}

// Filters last only while the board is open, unless a user explicitly
// saves the layout. Never copy a selected person, receipt or playback.
let visible: { key: string; view: MapView } | undefined
const subscribers = new Set<() => void>()

function subscribe(update: () => void) {
  subscribers.add(update)
  return () => subscribers.delete(update)
}

// Settings can remain open while a starter layout changes the board.
export function useVisibleMapGroup(key: string) {
  return useSyncExternalStore(subscribe, () => (visible?.key === key ? visible.view.group : undefined))
}

export function captureMapView(key: string, includeGroup = false): MapView {
  if (visible?.key !== key) return { layer: readMapVisit(key).layer }
  const { group, ...view } = visible.view
  return includeGroup ? visible.view : view
}

export type Selection = { worker?: string; pair?: string }
type Visit = Selection & { layer: Layer; expanded: boolean }

export function mapVisitKey(p: Project, scope?: MissionScope) {
  // Keep existing unfiltered visits, but never restore a pair from a different launch.
  const run = scope ? [scope.mission.id, scope.mission.at] : [null]
  return 'relay:map:v1:' + JSON.stringify([p.id, !!p.demo, ...run])
}

// The mission filter can retain a missing historical task for its messages.
// A shortcut to Work needs the actual assignments and active, unique owners.
// Bind it to those records across key presses and while the Map loads.
export function missionMapTarget(p: MissionProject, mission: Mission) {
  if (
    p.activityStale ||
    p.storageHold ||
    !identifier(p.id) ||
    p.id.length > 256 ||
    !identifier(mission.id) ||
    mission.id.length > 256 ||
    !timestamp(mission.at) ||
    !mission.steps?.length ||
    uniqueById(mission.steps).length !== mission.steps.length
  )
    return
  const scope = missionScope({ ...p, messages: [] }, mission.id)
  if (scope?.mission !== mission) return
  const tasks = new Map(uniqueById<Task & { mission?: string; step?: string }>(p.tasks).map((t) => [t.id, t]))
  const active = new Set(
    uniqueById(p.workers)
      .filter((w) => !w.archived)
      .map((w) => w.id),
  )
  for (const id of [...scope.tasks, ...scope.prerequisites]) {
    const task = tasks.get(id)
    if (!identifier(id) || !task || !identifier(task.worker) || !active.has(task.worker)) return
  }
  const stages = new Map<string, [string, string]>()
  for (const step of mission.steps) {
    const task = tasks.get(step.task)
    if (
      !task ||
      !identifier(step.id) ||
      !scope.tasks.has(task.id) ||
      stages.has(task.id) ||
      (task.mission != null && task.mission !== mission.id) ||
      (task.step != null && task.step !== step.id)
    )
      return
    stages.set(task.id, [step.id, task.worker])
  }
  return JSON.stringify([mapVisitKey(p, scope), [...stages]])
}

export function readMapVisit(key: string): Visit {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null')
    if (layers.includes(saved?.layer)) {
      const worker = typeof saved.worker === 'string' ? saved.worker : undefined
      const pair =
        !worker && saved.layer !== 'Files' && typeof saved.pair === 'string' ? saved.pair : undefined
      return { layer: saved.layer, expanded: saved.expanded === true, worker, pair }
    }
  } catch {
    // Storage can be unavailable in a private tab.
  }
  return { layer: 'All', expanded: false }
}

// Save only the view and stable references. Live names, receipts, presence and
// delivery animations come from the current snapshot on return.
export function useRememberMap(
  key: string,
  { layer, expanded, worker, pair }: Visit,
  filter?: MessageFilter,
  group?: ReadonlySet<string>,
  groupZoom: MapZoom = 100,
) {
  useLayoutEffect(() => {
    const board = {
      key,
      view: {
        layer,
        ...(layer === 'Messages' && filter && { filter }),
        ...(group && { group: { ids: [...group], zoom: groupZoom } }),
      },
    }
    visible = board
    subscribers.forEach((update) => update())
    return () => {
      if (visible === board) {
        visible = undefined
        subscribers.forEach((update) => update())
      }
    }
  }, [key, layer, filter, group, groupZoom])

  useLayoutEffect(() => {
    try {
      sessionStorage.setItem(key, JSON.stringify({ layer, expanded, worker, pair }))
    } catch {
      // The Map remains usable even when tab storage is full.
    }
  }, [key, layer, expanded, worker, pair])
}
