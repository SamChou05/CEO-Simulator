import { agentAvailability, agentRoster } from '../missions/agentAvailability'
import { accountAdvice } from '../missions/compareAccounts'
import { unique, uniqueById } from '../records'
import type { Project, Snapshot, Task, Worker } from '../types'
import { moveEndpoint } from './moveEndpoint'

export type MoveAdvice = {
  wait?: string
  until?: number
  suggestion?: { to: Worker; account: string; reason: string; stamp: string }
  rows: { id: string; name: string; detail: string }[]
}

function versioned(worker?: Worker): worker is Worker {
  return (
    !!worker &&
    !worker.archived &&
    !worker.threadAccountMismatch &&
    typeof worker.missionVersion === 'string' &&
    !!worker.missionVersion.trim()
  )
}

function identity(w: Worker) {
  return [
    w.id,
    w.missionVersion,
    w.codex,
    w.name,
    w.role,
    !!w.lead,
    w.accountId ?? 'default',
    w.cwd,
    w.branch,
    w.nextSettings?.model,
    w.nextSettings?.effort,
    w.effortHold,
  ]
}

export function moveAdvice(
  p: Project,
  task: Task,
  snapshot: Snapshot | undefined,
  now: number,
): MoveAdvice | undefined {
  const prefs = p.accountRecommendations
  if (
    p.demo ||
    !prefs?.order?.length ||
    !['queued', 'waiting', 'interrupted', 'failed'].includes(task.status) ||
    task.planOnly ||
    task.proposal ||
    task.moveCommit ||
    task.handoff ||
    task.delegatedWait ||
    task.resultBrief ||
    task.resultFilter ||
    ['handoff', 'result', 'check', 'finding'].includes(task.evidence?.kind ?? '') ||
    task.checkRuns?.at(-1)?.status === 'running' ||
    p.workers.some((w) => w.run?.task === task.id) ||
    p.issues.some((i) => !i.closed && i.task === task.id && i.stop?.active)
  )
    return

  const from = unique(p.workers, task.worker)
  const parent = unique(p.tasks, task.parent)
  if (
    !snapshot?.projects ||
    unique(snapshot.projects, p.id) !== p ||
    unique(p.tasks, task.id) !== task ||
    !Array.isArray(task.deps) ||
    typeof task.assignmentVersion !== 'string' ||
    !task.assignmentVersion.trim() ||
    !versioned(from) ||
    (task.parent !== undefined && (!parent || !unique(p.workers, parent.worker))) ||
    uniqueById(p.workers).length !== p.workers.length ||
    uniqueById(prefs.order).length !== prefs.order.length ||
    prefs.order.some((a) => typeof a.name !== 'string' || !a.name.trim()) ||
    !Number.isFinite(now)
  )
    return { wait: 'Refresh the assignment and agent settings to compare accounts.', rows: [] }

  const { checks, wait, preferred } = accountAdvice(p, from, snapshot, now)
  if (!checks) return { wait, rows: [] }

  // Keep every worker in the live capacity, queue and checkout scans. Only
  // narrow the candidate lists, before the mission ranking can retain self.
  const roster = agentRoster(p, snapshot)
  for (const [account, workers] of roster.byAccount) {
    roster.byAccount.set(
      account,
      workers.filter((w) => w !== from && w.id !== parent?.worker && versioned(w)),
    )
  }
  const { matches, suggestedId } = agentAvailability(p, snapshot, from, checks, roster, {
    steps: [{ ...task, files: task.files ?? '', review: !!task.review, codeDeps: task.codeDeps ?? [] }],
    stages: [1],
  })

  const role = from.lead ? 'lead' : 'worker'
  const rows = checks.map(({ id, name, reason, match }) => {
    const agents = matches.get(id)
    const idle = agents?.some((a) => !a.reason)
    const blocked = agents?.[0]?.reason?.replace(/^Stage 1 · /, '')
    const detail = !match ? reason : idle ? 'Idle ' + role : blocked || 'No other compatible ' + role
    const duplicate = checks.some((c) => c.id !== id && c.name === name)
    return { id, name: duplicate ? name + ' (' + id + ')' : name, detail }
  })
  const until = Math.min(...checks.map((c) => c.until ?? Infinity))
  const advice: MoveAdvice = { rows }
  if (Number.isFinite(until)) advice.until = until
  const to = unique(p.workers, suggestedId)
  if (!to) return advice
  const check = checks.find((c) => c.match && c.id === (to.accountId ?? 'default'))
  if (!check) return advice
  const { account } = moveEndpoint(p, snapshot, to)
  const preference = preferred === check ? ' · Preferred account' : ''
  const reason = 'Idle ' + role + preference + ' · ' + check.reason + ' · Provider permissions unknown'
  // Review-local only. A fresh lookup must still choose the same recipient
  // under the same reviewed settings. Don't bind to wall-clock ticks or chat.
  const stamp = JSON.stringify([
    p.id,
    p.cwd,
    p.branch,
    prefs,
    task.id,
    task.assignmentVersion,
    task.status,
    task.files,
    task.attempts?.at(-1)?.id,
    task.parent,
    parent?.worker,
    identity(from),
    moveEndpoint(p, snapshot, from).account,
    identity(to),
    account,
    reason,
    check.until,
  ])
  advice.suggestion = { to, account, reason, stamp }
  return advice
}
