import { unique, uniqueById } from '../records'
import type { Project, Snapshot, Worker } from '../types'
import { agentAvailability } from './agentAvailability'
import { accountAdvice } from './compareAccounts'
import { validWorkflow, type Step } from './plan'
import { accountPinKey } from './useDraftAccountPins'

export type OwnerSuggestion = {
  from: Worker
  to: Worker
  fromAccount: string
  toAccount: string
  stages: number[]
  stamp: string
}

type Comparison = {
  checks: NonNullable<ReturnType<typeof accountAdvice>['checks']>
  availability: ReturnType<typeof agentAvailability>
}

function versioned(w?: Worker): w is Worker {
  return !!w && !w.archived && typeof w.missionVersion === 'string' && !!w.missionVersion.trim()
}

function identity(w: Worker) {
  return [
    w.id,
    w.missionVersion,
    w.scheduleVersion,
    w.threadAccountMismatch,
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

// All rows share one immutable step list while rendering. Validate its graph
// and serialize the draft text once. Applying a suggestion always reads anew.
const renderedSteps = new WeakMap<Step[], string>()
function stepStamp(steps: Step[], rendering: boolean) {
  const cached = rendering && renderedSteps.get(steps)
  if (cached) return cached
  if (!validWorkflow({ goal: '', steps })) return
  const stamp = JSON.stringify(
    steps.map((s) => [s.id, s.worker, s.title, s.context, s.expected, s.files, s.review, s.deps, s.codeDeps]),
  )
  if (rendering) renderedSteps.set(steps, stamp)
  return stamp
}

export function ownerSuggestion(
  p: Project,
  snapshot: Snapshot,
  worker: Worker,
  steps: Step[],
  stages: number[],
  pinned: string[],
  now: number,
  { comparison, turnLimit }: { comparison?: Comparison; turnLimit?: number | string } = {},
): OwnerSuggestion | undefined {
  const prefs = p.accountRecommendations
  if (
    p.demo ||
    p.activityStale ||
    p.storageHold ||
    !snapshot?.online ||
    !snapshot.signedIn ||
    !Number.isFinite(now) ||
    !prefs?.order?.length ||
    uniqueById(prefs.order).length !== prefs.order.length
  )
    return
  const layout = stepStamp(steps, !!comparison)
  if (!layout) return
  // Launch previews can release a proposal hold on a shallow project copy.
  // The immutable agent roster must still belong to this snapshot.
  if (snapshot.projects) {
    const current = unique(snapshot.projects, p.id)
    if (current?.workers !== p.workers || current.demo || current.activityStale || current.storageHold) return
  }
  const owners = new Map(uniqueById(p.workers).map((w) => [w.id, w]))
  if (owners.size !== p.workers.length) return
  const from = owners.get(worker.id)
  if (
    !versioned(from) ||
    !versioned(worker) ||
    JSON.stringify(identity(from)) !== JSON.stringify(identity(worker))
  )
    return

  // Every pin must still belong to its original stage, owner and account.
  // Require the complete ordered set of this owner's stages, including pins.
  const remaining = new Set(pinned)
  if (remaining.size !== pinned.length) return
  const moving: number[] = []
  let seen = 0
  for (const [index, step] of steps.entries()) {
    const owner = owners.get(step.worker)
    const fixed = owner && !owner.archived && remaining.delete(accountPinKey(p.id, step.id, owner))
    if (step.worker !== from.id) continue
    if (stages[seen] !== index + 1) return
    seen++
    if (!fixed) moving.push(index + 1)
  }
  if (remaining.size || seen !== stages.length || !moving.length) return

  const checks = comparison?.checks ?? accountAdvice(p, from, snapshot, now).checks
  if (!checks?.some((c) => c.match)) return
  const { suggestedId } =
    comparison?.availability ??
    agentAvailability(p, snapshot, from, checks, undefined, { steps, stages: moving, turnLimit })
  if (!suggestedId || suggestedId === from.id) return
  const to = owners.get(suggestedId)
  if (!versioned(to)) return
  const accounts = snapshot.accounts ?? []
  const fromAccount = unique(accounts, from.accountId ?? 'default')?.name
  const target = unique(accounts, to.accountId ?? 'default')
  if (
    !fromAccount ||
    !target?.name ||
    !checks.some((c) => c.match && c.id === target.id && c.name === target.name)
  )
    return

  // Local comparison only. Do not include clock ticks, chat, or unrelated activity.
  const stamp =
    JSON.stringify([
      p.id,
      p.cwd,
      p.branch,
      p.model,
      p.effort,
      p.effortPolicy,
      p.workerModel,
      p.leadModel,
      prefs,
      identity(from),
      fromAccount,
      identity(to),
      target.name,
      turnLimit ?? 0,
      [...pinned].sort(),
      moving,
    ]) +
    '\n' +
    layout
  const label = (name: string, id: string) =>
    accounts.some((a) => a.id !== id && a.name === name) ? name + ' (' + id + ')' : name
  return {
    from,
    to,
    fromAccount: label(fromAccount, from.accountId ?? 'default'),
    toAccount: label(target.name, target.id),
    stages: moving,
    stamp,
  }
}
