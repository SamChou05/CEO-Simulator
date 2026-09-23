import { resolveTurnPlan } from '../../server/turn-settings.mjs'
import type { Project, Snapshot, Worker } from '../types'
import { unique } from '../records'
import { capacityPreview } from './capacityPreview.mjs'
import { launchQueue } from './firstTurns.mjs'
import type { Step } from './plan'
import { assignmentScopes } from './scopePreview.mjs'

type Profile = { id: string; name: string; match?: boolean }
type Agent = { id: string; name: string; reason?: string }
type Comparison = { steps: Step[]; stages: number[] }

// Read current queues only. Trial limits and speculative stage placement
// belong to the forecast, and cannot establish that an agent will start.
export function agentRoster(p: Project, snapshot: Snapshot) {
  const info = capacityPreview(p, [], snapshot)
  const queue = new Map(launchQueue(p, snapshot.projects).map((row) => [row.id, row]))
  const shared = info.paused
    ? 'Project paused'
    : info.workspace?.free === 0
      ? 'Needs a workspace slot'
      : info.free === 0
        ? 'Needs a free slot'
        : info.active === undefined ||
            info.limit === undefined ||
            info.workspace === null ||
            info.connection !== 'online'
          ? 'Capacity unknown'
          : undefined
  const ids = new Set<string>()
  const ambiguous = new Set<string>()
  for (const w of p.workers) {
    if (ids.has(w.id)) ambiguous.add(w.id)
    ids.add(w.id)
  }
  const byAccount = new Map<string, Worker[]>()
  const checking = new Set<string>()
  for (const agent of p.workers) {
    if (agent.archived) continue
    if (agent.run?.checking && agent.run.task) checking.add(agent.run.task)
    const id = agent.accountId ?? 'default'
    const list = byAccount.get(id) ?? []
    list.push(agent)
    byAccount.set(id, list)
  }
  return {
    byAccount,
    // Keep project history out of each hypothetical checkout comparison.
    scopes: {
      ...p,
      tasks: p.tasks.filter(
        (t) => t.files && (t.status === 'working' || t.status === 'blocked' || checking.has(t.id)),
      ),
    },
    reason(w: Worker) {
      const q = queue.get(w.id)
      if (!q || !w.id || ambiguous.has(w.id)) return 'Agent status unknown'
      return info.accountHolds.get(w.id) || q.wait || q.hold || q.ahead || shared
    },
  }
}

// Move all unpinned stages together for the comparison only. Pinned stages
// stay with their current owners and can still overlap an independent stage.
function compareScopes(p: Project, owner: Worker, { steps, stages }: Comparison) {
  const moving = new Set(stages)
  if (!moving.size || stages.some((stage) => steps[stage - 1]?.worker !== owner.id))
    return () => 'Stage ownership changed'
  const { conflicts, missing } = assignmentScopes(p, steps, moving)
  return (agent: Worker) => {
    const checkout = agent.cwd || p.cwd
    if (typeof checkout !== 'string' || !checkout.trim()) return 'Checkout unknown'
    const overlap = conflicts.find((row) => row.checkout === checkout && row.worker !== agent.id)
    if (!overlap) return missing ? 'Stage ' + missing + ' · Scope unknown' : undefined
    const { stage, otherStage, checking } = overlap
    if (otherStage) return 'Stage ' + stage + ' overlaps stage ' + otherStage
    return (
      'Stage ' + stage + ' · ' + (checking ? 'Checkout check in progress' : 'Files in use · overlap review')
    )
  }
}

// Checks are already in the approved order. A compatible profile may
// have no agent with the same lead/worker policy, model and effort.
export function agentAvailability(
  p: Project,
  snapshot: Snapshot,
  owner: Worker,
  checks: readonly Profile[],
  roster = agentRoster(p, snapshot),
  comparison?: Comparison,
) {
  const matches = new Map<string, Agent[]>()
  const scope = comparison && compareScopes(roster.scopes, owner, comparison)
  let conflict: Agent | undefined
  for (const account of checks) {
    if (!account.match) continue
    const catalog = unique(snapshot.accounts ?? [], account.id)
    if (!catalog || catalog.name !== account.name) continue
    const target = resolveTurnPlan(
      p,
      { ...owner, accountId: account.id },
      { ...catalog, accounts: [catalog] },
    )
    if (target.hold || !target.settings.model || !target.settings.effort) continue
    const agents: Agent[] = []
    for (const agent of roster.byAccount.get(account.id) ?? []) {
      if (!!agent.lead !== !!owner.lead) continue
      const { settings, hold } = resolveTurnPlan(p, agent, snapshot)
      if (settings.model !== target.settings.model) continue
      if (settings.effort && settings.effort !== target.settings.effort) continue
      const uncertain =
        !settings.effort ||
        agent.nextSettings?.model !== settings.model ||
        agent.nextSettings?.effort !== settings.effort
      const wait = agent.effortHold || hold || (uncertain ? 'Next settings unknown' : roster.reason(agent))
      const reason = wait || scope?.(agent)
      const row = { id: agent.id, name: agent.name, reason }
      if (!wait && reason) conflict ??= row
      agents.push(row)
    }
    matches.set(account.id, agents)
  }
  const first = checks.find((c) => c.match)
  const preferred = first && matches.get(first.id)
  // Keep a selected agent’s wait visible even if the same account also
  // has an idle agent. Search only the already approved matches.
  const primary =
    preferred?.find((a) => a.id === owner.id) ?? preferred?.find((a) => !a.reason) ?? preferred?.[0]
  if (!primary || primary.reason) {
    for (const profile of checks) {
      const idle = matches.get(profile.id)?.find((a) => !a.reason)
      if (idle)
        return {
          matches,
          primary,
          suggestedId: idle.id,
          alternative: { agent: idle.name, account: profile.name },
        }
    }
  }
  return {
    matches,
    primary,
    suggestedId: !primary?.reason ? primary?.id : undefined,
    conflict: (!primary || primary.reason) && conflict !== primary ? conflict : undefined,
  }
}
