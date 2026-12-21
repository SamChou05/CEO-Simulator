import { resumeMatches } from '../../server/accounts/routing.mjs'
import { identifier } from '../../server/attempt-evidence.mjs'
import { reservationCheckout } from '../../server/worker-location.mjs'
import { relativeFile } from '../files/shortcuts'
import { peerLabels } from '../peerLabels'
import { uniqueById } from '../records'
import type { Project, Task, Worker } from '../types'

type Assignment = { task: Task; owner: Worker; paths: string[]; checkout?: string }
export type Match = { project: Project; left: Assignment; right: Assignment; overlap?: string[] }

// File scopes can include paths learned during the turn. A match says both
// scopes cover this path, not that both agents wrote to it.
function paths(files?: string) {
  if (typeof files !== 'string' || !files) return []
  return files
    .split(/[,\n]/)
    .map((s) => s.trim().replace(/^\.\//, '').replace(/\/$/, ''))
    .filter((s) => relativeFile(s) && !/[*?]/.test(s))
    .map((s) => s + '/')
    .sort()
}

function commonPaths(left: string[], right: string[]) {
  // Compare whole path segments. Keep the broader folder in play until
  // we have passed all the files it covers on the other side.
  const matches = new Set<string>()
  let i = 0,
    j = 0
  while (i < left.length && j < right.length) {
    const a = left[i],
      b = right[j]
    if (a.startsWith(b)) {
      matches.add(a.slice(0, -1))
      i++
    } else if (b.startsWith(a)) {
      matches.add(b.slice(0, -1))
      j++
    } else if (a < b) i++
    else j++
  }
  return [...matches]
}

function assignment(p: Project, owner: Worker, task: Task): Assignment | undefined {
  const { run } = owner
  if (task.status === 'queued') {
    // A retry or continuation may still have the goal of the original turn.
    if (task.attempts?.length || task.delegatedWait || run?.task === task.id) return
    return { task, owner, paths: paths(task.files) }
  }
  const attempt = task.attempts?.at(-1)
  if (
    task.status !== 'working' ||
    run?.task !== task.id ||
    !identifier(run.turn) ||
    !identifier(run.key) ||
    run.planning ||
    run.checking ||
    run.checkingStop ||
    run.finishing ||
    run.stop ||
    run.stopIssue ||
    !attempt ||
    attempt.id !== run.key ||
    attempt.turn !== run.turn ||
    attempt.worker !== owner.id ||
    !resumeMatches(owner, attempt) ||
    attempt.status !== 'working' ||
    attempt.endedAt != null ||
    attempt.planning
  )
    return
  const checkout = reservationCheckout(p, owner)
  if (checkout && attempt.cwd !== checkout) return
  return { task, owner, paths: paths(task.files), checkout: checkout || undefined }
}

function comparisons(project: Project, shared: Match[], repeated: Match[]) {
  if (project.demo || project.activityStale || project.storageHold || !identifier(project.id)) return
  const peers = peerLabels(project.workers)
  const held = new Set(project.issues.filter((i) => !i.closed).map((i) => i.task))
  const active = new Map<string, Assignment[]>()
  const goals = new Map<string, Assignment[]>()
  for (const task of uniqueById(project.tasks)) {
    if (task.status !== 'working' && task.status !== 'queued') continue
    if (!identifier(task.id) || task.planOnly || held.has(task.id) || typeof task.title !== 'string') continue
    const goal = task.title.trim()
    const owner = peers.worker(task.worker)
    if (!goal || !owner || owner.archived || owner.threadAccountMismatch) continue
    const right = assignment(project, owner, task)
    if (!right) continue
    const { checkout, paths } = right
    const sameGoal = goals.get(goal) ?? []
    const sameCheckout = checkout && paths.length ? (active.get(checkout) ?? []) : []
    for (const left of new Set([...sameCheckout, ...sameGoal])) {
      const other = left.task
      if (
        left.owner === owner ||
        other.parent === task.id ||
        task.parent === other.id ||
        task.deps?.includes(other.id) ||
        other.deps?.includes(task.id)
      )
        continue
      const overlap = commonPaths(left.paths, paths)
      if (overlap.length && checkout && checkout === left.checkout) {
        shared.push({ project, left, right, overlap })
      } else if (
        other.title.trim() === goal &&
        other.context === task.context &&
        other.expected === task.expected &&
        other.evidence?.text === task.evidence?.text &&
        other.github?.repo === task.github?.repo &&
        other.github?.kind === task.github?.kind &&
        other.github?.number === task.github?.number &&
        (!other.files || !task.files || overlap.length)
      ) {
        repeated.push({ project, left, right })
      }
    }
    sameGoal.push(right)
    goals.set(goal, sameGoal)
    if (checkout && paths.length) {
      sameCheckout.push(right)
      active.set(checkout, sameCheckout)
    }
  }
}

export function duplicateWork(projects: Project[]) {
  const shared: Match[] = [],
    repeated: Match[] = []
  for (const project of uniqueById(projects)) comparisons(project, shared, repeated)
  return [...shared, ...repeated]
}
