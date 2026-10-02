import { agentAvailability, agentRoster } from '../missions/agentAvailability'
import { accountAdvice } from '../missions/compareAccounts'
import { unique, uniqueById } from '../records'
import type { Project, Snapshot, Task, Worker } from '../types'
import { comparableTask, versionedAgent } from './moveEligibility.mjs'

export type MoveChoice = { to: Worker; account: string; reason: string; stamp: string }
type Agent = { to: Worker; wait?: string; choice?: MoveChoice }

export type MoveAdvice = {
  wait?: string
  until?: number
  suggestion?: MoveChoice
  rows: { id: string; name: string; detail: string; agents: Agent[] }[]
}

// Approved rows can include missing accounts. Choices must disambiguate
// against the live catalog, including profiles outside the approved order.
function labels(accounts: { id: string; name: string }[]) {
  const counts = new Map<string, number>()
  for (const { name } of accounts) counts.set(name, (counts.get(name) ?? 0) + 1)
  return (id: string, name: string) => ((counts.get(name) ?? 0) > 1 ? name + ' (' + id + ')' : name)
}

// Compare current queues. A move can change task order or dismiss a question,
// so a busy queue today doesn't prove what will run before this assignment.
function currentWait(reason: string) {
  if (reason === 'Queued work ahead') return 'Has queued work'
  if (reason === 'Message ahead') return 'Has a pending message'
  if (reason === 'Owner busy') return 'Agent busy'
  return reason.replace(/^Stage 1 · /, '')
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
    !comparableTask(task) ||
    p.workers.some((w) => w.run?.task === task.id) ||
    p.issues.some((i) => !i.closed && i.task === task.id && i.stop?.active)
  )
    return

  const workers = new Map(uniqueById(p.workers).map((w) => [w.id, w]))
  const from = workers.get(task.worker)
  const parent = unique(p.tasks, task.parent)
  if (
    !snapshot?.projects ||
    unique(snapshot.projects, p.id) !== p ||
    unique(p.tasks, task.id) !== task ||
    !Array.isArray(task.deps) ||
    typeof task.assignmentVersion !== 'string' ||
    !task.assignmentVersion.trim() ||
    !versionedAgent(from) ||
    (task.parent !== undefined && (!parent || !workers.has(parent.worker))) ||
    workers.size !== p.workers.length ||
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
  for (const [account, candidates] of roster.byAccount) {
    roster.byAccount.set(
      account,
      candidates.filter((w) => w !== from && w.id !== parent?.worker && versionedAgent(w)),
    )
  }
  const { matches, suggestedId } = agentAvailability(p, snapshot, from, checks, roster, {
    steps: [{ ...task, files: task.files ?? '', review: !!task.review, codeDeps: task.codeDeps ?? [] }],
    stages: [1],
  })

  // Bind the assignment and source once for all choices. The destination
  // also binds its recommendation status so a click can't silently promote
  // or demote a reviewed alternative. Keep chat and task content out.
  const accounts = snapshot.accounts ?? []
  const accountLabel = labels(accounts)
  const rowLabel = labels(checks)
  const sourceId = from.accountId ?? 'default'
  const source = unique(accounts, sourceId)
  const review = JSON.stringify([
    p.id,
    p.cwd,
    p.branch,
    prefs,
    task.id,
    task.assignmentVersion,
    task.status,
    task.attempts?.at(-1)?.id,
    task.parent,
    parent?.worker,
    identity(from),
    source && accountLabel(sourceId, source.name),
  ])

  const role = from.lead ? 'lead' : 'worker'
  const advice: MoveAdvice = { rows: [] }
  for (const check of checks) {
    const { id, name, until } = check
    if (until !== undefined && Number.isFinite(until))
      advice.until = Math.min(until, advice.until ?? Infinity)
    const agents: Agent[] = []
    if (check.match) {
      const account = accountLabel(id, name)
      const preference = preferred === check ? ' · Preferred account' : ''
      const reason = 'Idle ' + role + preference + ' · ' + check.reason + ' · Provider permissions unknown'
      for (const match of matches.get(id) ?? []) {
        const to = workers.get(match.id)
        if (!to || (to.accountId ?? 'default') !== id) continue
        if (match.reason) {
          agents.push({ to, wait: currentWait(match.reason) })
          continue
        }
        const recommended = to.id === suggestedId
        const stamp = review + '\n' + JSON.stringify([identity(to), account, reason, until, recommended])
        const choice = { to, account, reason, stamp }
        agents.push({ to, choice })
        if (recommended) advice.suggestion = choice
      }
    }
    const detail = !check.match
      ? check.reason
      : agents.some((a) => a.choice)
        ? 'Idle ' + role
        : agents[0]?.wait || 'No other compatible ' + role
    advice.rows.push({ id, name: rowLabel(id, name), detail, agents })
  }
  return advice
}
