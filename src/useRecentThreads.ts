import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import {
  pruneThreads,
  readThreads,
  rememberThread,
  resolveThread,
  writeThreads,
  type RecentThread,
} from './recentThreads'
import type { Project } from './types'

export function useRecentThreads(projects: Project[] | undefined, active?: Project, worker?: string) {
  const [refs, setRefs] = useState(readThreads)
  const project = active?.id
  const demo = !!active?.demo
  const recent: RecentThread[] = []
  let missing = false
  if (projects) {
    for (const ref of refs) {
      const resolved = resolveThread(projects, ref)
      if (!resolved) missing = true
      else if (ref.demo === demo)
        recent.push({ ...resolved, current: ref.project === project && ref.worker === worker })
    }
  }
  // Resolve against the full snapshot, never a filtered project list or
  // the empty placeholder before the first event arrives.
  useLayoutEffect(() => {
    if (projects && missing) setRefs((current) => pruneThreads(current, projects))
  }, [projects, missing])
  useEffect(() => writeThreads(refs), [refs])

  const visit = useCallback(() => {
    if (!project || !worker) return
    setRefs((old) => {
      const head = old[0]
      if (head?.project === project && head.worker === worker && head.demo === demo) return old
      return rememberThread(old, { project, worker, demo })
    })
  }, [project, worker, demo])
  const available = projects && project && worker && resolveThread(projects, { project, worker, demo })
  const previous = recent.find((t) => !t.current)
  return { recent, previous, visit: available ? visit : undefined }
}

// Mount inside the same Suspense boundary as the foreground thread.
// Record the visit only after it renders in a visible tab.
export function ThreadVisit({ visit }: { visit: () => void }) {
  useLayoutEffect(() => {
    const track = () => {
      if (!document.hidden && document.visibilityState === 'visible') visit()
    }
    track()
    document.addEventListener('visibilitychange', track)
    return () => document.removeEventListener('visibilitychange', track)
  }, [visit])
  return null
}
