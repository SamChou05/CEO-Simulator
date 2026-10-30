import { useLayoutEffect, useRef, useState } from 'react'
import { unique, uniqueById } from '../records'
import type { Project } from '../types'
import { missionScope } from './scope'

type Visit = { id: string; demo: boolean; mission: string; at: number }
const key = 'relay:mission-filter:v1'
const validId = (id: string) =>
  typeof id === 'string' && id.length > 0 && id.length <= 256 && id.trim() === id
const validTime = (at: number) =>
  Number.isSafeInteger(at) && at > 0 && Number.isFinite(new Date(at).getTime())

function read(): Visit[] {
  try {
    const rows = JSON.parse(sessionStorage.getItem(key) || '[]')
    return uniqueById<Visit>(rows).flatMap(({ id, demo, mission, at }) =>
      validId(id) && typeof demo === 'boolean' && validId(mission) && validTime(at)
        ? [{ id, demo, mission, at }]
        : [],
    )
  } catch {
    // Tab storage can be disabled.
  }
  return []
}

export function useMissionMemory(projects: Project[]) {
  const [visits, setVisits] = useState(read)
  const previous = useRef(visits)
  useLayoutEffect(() => {
    if (previous.current === visits) return
    previous.current = visits
    try {
      if (visits.length) sessionStorage.setItem(key, JSON.stringify(visits))
      else sessionStorage.removeItem(key)
    } catch {
      // Don't leave an old selection behind if replacing it exceeded quota.
      try {
        sessionStorage.removeItem(key)
      } catch {
        /* Keep the selection in memory. */
      }
    }
  }, [visits])

  // Prune on each accepted snapshot, even while on a global page. Membership
  // depends on tasks, so skip indexing message histories for hidden projects.
  function prune(next: Project[]) {
    setVisits((current) => {
      const valid = current.filter(({ id, demo, mission, at }) => {
        const p = unique(next, id)
        return (
          p && (p.demo ?? false) === demo && missionScope({ ...p, messages: [] }, mission)?.mission.at === at
        )
      })
      return valid.length === current.length ? current : valid
    })
  }

  function choose(p: Project, id: string) {
    if (id && (!validId(p.id) || !validId(id) || unique(projects, p.id) !== p)) return
    const run = missionScope(p, id)?.mission
    setVisits((current) => {
      const next = current.filter((v) => v.id !== p.id)
      if (run && validTime(run.at)) next.push({ id: p.id, demo: !!p.demo, mission: run.id, at: run.at })
      return next
    })
  }

  function scope(p: Project) {
    const visit = visits.find((v) => v.id === p.id)
    if (!visit || visit.demo !== !!p.demo || unique(projects, p.id) !== p) return
    const scope = missionScope(p, visit.mission)
    if (scope?.mission.at === visit.at) return scope
  }
  return { choose, prune, scope }
}
