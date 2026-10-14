import { loginChange } from '../work/loginChange.mjs'
import { resolveTurnPlan } from '../../server/turn-settings.mjs'
import { unique } from '../records'
import type { Account, Project, Snapshot, Worker } from '../types'
import { accountMismatch, missionRestriction, type capacityPreview } from './capacityPreview.mjs'
import { observedQuota } from '../usage/quotaObservation'

type Info = ReturnType<typeof capacityPreview>
type Candidate = Pick<Account, 'id' | 'name'>
type Check = { reason: string; match?: boolean; until?: number }

// Compare the same model for the same role. A different account's default
// must never make an incompatible choice look like a match.
function compare(
  p: Project,
  worker: Worker,
  model: string,
  accounts: Account[],
  choice: Candidate,
  now: number,
): Check {
  const account = unique(accounts, choice.id)
  if (!account || account.name !== choice.name) return { reason: 'Missing or renamed' }
  if (account.accountChanged === true) return { reason: loginChange.label }
  if (account.online === false) return { reason: 'Offline' }
  if (account.signedIn === false) return { reason: 'Signed out' }
  if (!account.online || !account.signedIn) return { reason: 'Connection unknown' }
  const restriction = missionRestriction(account)
  if (restriction) return { reason: restriction }
  // Resolve from the real profile. Injecting nextSettings.model would turn
  // an inherited model into an explicit override and mask a different role
  // choice or account default. Never propose that implicit model change.
  const plan = resolveTurnPlan(p, { ...worker, accountId: account.id }, { ...account, accounts: [account] })
  const matches = account.models?.filter((m) => m.id === model) ?? []
  if (!account.models?.length || matches.length > 1) return { reason: 'Model support unknown' }
  if (plan.settings.model !== model)
    return {
      reason: plan.settings.model
        ? 'Would use ' + plan.settings.model + ' instead of ' + model
        : 'Next model unknown',
    }
  if (!matches.length) return { reason: model + ' not listed' }
  const managed = !!p.effortPolicy && p.effortPolicy !== 'off'
  const current = (worker.accountId ?? 'default') === account.id
  if (current && worker.effortHold) return { reason: worker.effortHold }
  if (plan.hold) return { reason: plan.hold }
  const effort = plan.settings.effort
  const expected = worker.nextSettings?.effort
  if (!matches[0].efforts?.length) return { reason: 'Reasoning support unknown' }
  if (!managed && expected && !matches[0].efforts.includes(expected))
    return { reason: expected + ' reasoning not listed' }
  if (!effort || (!managed && !expected)) return { reason: 'Reasoning support unknown' }
  if (!managed && effort !== expected)
    return { reason: 'Would use ' + effort + ' instead of ' + expected + ' reasoning' }
  if (!matches[0].efforts.includes(effort)) return { reason: effort + ' reasoning not listed' }
  const quota = observedQuota(account, now)
  const level = managed ? (worker.lead ? 'lead policy' : 'worker policy') : 'listed'
  return {
    match: !quota.skip,
    until: quota.until,
    reason: model + ' · ' + effort + ' reasoning (' + level + ') · ' + quota.text,
  }
}

export function accountAdvice(p: Project, worker: Worker, snapshot: Snapshot | undefined, now: number) {
  if (p.activityStale || p.storageHold) return { wait: 'Wait for a current, writable project snapshot.' }
  const issue =
    accountMismatch(worker, unique(snapshot?.accounts ?? [], worker.accountId ?? 'default')) ||
    missionRestriction(worker)
  if (issue) return { wait: issue + '. Review the selected agent’s account.' }
  if (!snapshot?.accounts?.length && snapshot?.accountChanged === true)
    return { wait: loginChange.label + '. ' + loginChange.help }
  const model = worker.nextSettings?.model
  if (!model) return { wait: 'Next model unknown. Review the selected agent’s model.' }
  if (!snapshot || snapshot.online === false || snapshot.signedIn === false)
    return { wait: 'Wait for a signed-in Codex connection.' }
  // A role or catalog change can arrive while the owner is under review.
  // A held owner still has a target model we can compare on other accounts.
  const selected = resolveTurnPlan(p, worker, snapshot)
  if (
    selected.settings.model !== model ||
    (!selected.hold && selected.settings.effort !== worker.nextSettings?.effort)
  )
    return { wait: 'Next settings changed. Refresh the selected agent before comparing accounts.' }
  const { order = [], rolePreferences } = p.accountRecommendations ?? {}
  const checks = order.map((choice) => ({
    ...choice,
    ...compare(p, worker, model, snapshot.accounts ?? [], choice, now),
  }))
  // Only promote an approved, eligible profile. Keep every other comparison
  // in project order and retain a failed preference to explain the fallback.
  const preferredId = rolePreferences?.[worker.lead === true ? 'lead' : 'worker']
  const preferred = checks.find((c) => c.id === preferredId)
  const ranked = preferred?.match ? [preferred, ...checks.filter((c) => c !== preferred)] : checks
  return { checks: ranked, preferred, first: ranked.find((c) => c.match) }
}

export function capacityEvidence(info: Info) {
  const project =
    info.limit === 0
      ? 'No project slot cap'
      : info.free === undefined
        ? 'Project slots unknown'
        : info.free + (info.free === 1 ? ' project slot free' : ' project slots free')
  const workspace =
    info.workspace?.limit === 0
      ? 'no workspace slot cap'
      : info.workspace?.free === undefined
        ? 'workspace slots unknown'
        : info.workspace.free + (info.workspace.free === 1 ? ' workspace slot free' : ' workspace slots free')
  return (info.paused ? 'Project paused · ' : '') + project + ' · ' + workspace
}
