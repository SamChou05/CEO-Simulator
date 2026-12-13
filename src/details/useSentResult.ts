import { digest } from '../digest'
import type { Project, Task, ResultSource } from '../types'
import { priorResults } from './resultHandoff'
import { useResultSource, useDigestMatch } from './useResultSource'

export type ResultMarker = { hash: string; intent: string }

export function previousResults(p: Project, task?: Task, target?: Project, to?: string) {
  const prior = task && target && to ? priorResults(p, task, target, to) : []
  const ids = new Set(prior)
  const previous = target?.tasks.filter((item) => ids.has(item.id)) ?? []
  return { ids, prior, previous, ambiguous: previous.length !== prior.length || ids.size !== prior.length }
}

// The saved review hash is opaque. Bind it to the fields we can still
// compare after reload. A copied receipt must not authorize another
// destination or another slice of the same original result.
export function markerInput(hash: string, destination: string, to: string, source: ResultSource) {
  const { project, task, worker, attempt, version, digest, start, end } = source
  return JSON.stringify([
    'relay-result-v1',
    hash,
    destination,
    to,
    project,
    task,
    worker,
    attempt,
    version,
    digest,
    start,
    end,
  ])
}

// Only the saved handoff carries the original review hash, including the
// previous assignment IDs. Never rebuild it from today's settings or names.
function findReceipt(projects: Project[], marker?: ResultMarker) {
  if (!marker) return
  let found
  for (const project of projects) {
    for (const task of project.tasks) {
      if (task.handoff?.intent !== marker.intent) continue
      if (found || project.activityStale || project.storageHold) return
      found = { project, task }
    }
  }
  return found
}

export function useSentResult(projects: Project[], p: Project, source?: Task, marker?: ResultMarker) {
  const found = source && !p.storageHold && !p.activityStale ? findReceipt(projects, marker) : undefined
  const origin = found?.task.handoff?.source
  const verified = useResultSource(
    projects,
    origin?.project === p.id && origin.task === source?.id ? found?.task : undefined,
  )
  const h = found?.task.handoff
  const proof = useDigestMatch(
    found && h && origin ? markerInput(h.hash, found.project.id, h.to, origin) : undefined,
    marker?.hash,
    digest,
  )
  if (!found || !verified || !proof || !source) return
  if (verified === 'checking' || proof === 'checking') return 'checking' as const
  if (verified.project !== p || verified.task !== source) return
  const { ids, ambiguous } = previousResults(p, source, found.project, found.task.worker)
  if (!ambiguous && ids.has(found.task.id)) return { ...found, ids }
}
