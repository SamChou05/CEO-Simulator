import { attemptAccount } from '../../server/accounts/routing.mjs'
import { agentLabels } from '../agentLabel'
import { displayId, unique } from '../records'
import type { Account, Project, Task } from '../types'
import { accountLabels } from '../work/threadAccount'

// Resolve against the entire roster, including archived owners. The handoff
// records the worker ID. Only the current roster can supply a nickname.
export function resultIdentity(project: Project, accounts: Account[]) {
  const names = agentLabels(project.workers)
  const profiles = accountLabels(project, accounts)
  const stale = project.activityStale || project.storageHold
  let shortId: ReturnType<typeof displayId> | undefined
  return (task: Task, inbound: boolean) => {
    const agent = unique(project.workers, task.worker)
    const repeated =
      task.handoff &&
      project.tasks.some((t) => t !== task && t.handoff && t.worker === task.worker && t.title === task.title)
    if (repeated) shortId ??= displayId(project.tasks.map((t) => t.id))
    const owner = [
      task.handoff?.to && task.handoff.to !== task.worker && 'Reassigned',
      agent ? names.get(agent.id) || agent.name : 'Agent unavailable',
      agent?.archived && 'Archived',
      repeated && '#' + shortId!(task.id),
    ]
      .filter(Boolean)
      .join(' · ')
    const last = task.attempts?.at(-1)
    const profileWarning =
      agent &&
      last?.turn &&
      last.worker === agent.id &&
      (!attemptAccount(last, agent) || (last.provider ?? 'codex') !== (agent.provider ?? 'codex')) &&
      (inbound ? 'Result profile differs from current profile' : 'Last turn used a different profile')
    const profile =
      agent && (profiles.visible || profileWarning)
        ? (stale ? '' : 'Current profile · ') + profiles.get(agent).text
        : stale && 'Last known'
    return { agent, owner, profile, profileWarning }
  }
}
