import { useLayoutEffect } from 'react'
import type { Project } from '../types'
import type { MissionScope } from '../missions/scope'

export type Layer = 'All' | 'Work' | 'Messages' | 'Files'
export type Selection = { worker?: string; pair?: string }
type Visit = Selection & { layer: Layer; expanded: boolean }

export function mapVisitKey(p: Project, scope?: MissionScope) {
  // Keep existing unfiltered visits, but never restore a pair from a different launch.
  const run = scope ? [scope.mission.id, scope.mission.at] : [null]
  return 'relay:map:v1:' + JSON.stringify([p.id, !!p.demo, ...run])
}

export function readMapVisit(key: string): Visit {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null')
    if (['All', 'Work', 'Messages', 'Files'].includes(saved?.layer)) {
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
export function useRememberMap(key: string, { layer, expanded, worker, pair }: Visit) {
  useLayoutEffect(() => {
    try {
      sessionStorage.setItem(key, JSON.stringify({ layer, expanded, worker, pair }))
    } catch {
      // The Map remains usable even when tab storage is full.
    }
  }, [key, layer, expanded, worker, pair])
}
