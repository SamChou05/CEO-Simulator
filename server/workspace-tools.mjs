import { assignmentVersion } from './assignment-version.mjs'
import { checkAlerts } from './checks/requirements.mjs'
import { decisionWaitReason, proposalReviewReason } from './decision-gates.mjs'
import { peerGuardIssues } from './peer-guard.mjs'
import { decisionAlerts, reviewChanges } from './project-notes.mjs'
import { resolveTurnSettings } from './turn-settings.mjs'
import { readRecovery } from './recovery/index.mjs'
import { readQuota } from './usage/quota.mjs'
import { filesAction } from './files/index.mjs'
import { githubAction } from './github/index.mjs'
import { usageSnapshot } from './usage/index.mjs'

// Reads are deliberately excluded from the persisted request log. They can
// contain local source code, patches or details from private remote repositories.
export function createReaders(client) {
  return new Map([
    ['listFiles', filesAction],
    ['readFile', filesAction],
    ['searchFiles', filesAction],
    ['readQuota', (p, a) => readQuota(client, p, a)],
    ['readRecovery', (p, a) => readRecovery(client, p, a)],
    ['githubList', githubAction],
    ['githubDetail', githubAction],
  ])
}

// A limit is derived from the current queue. Present it in the same inbox as
// other blockers without adding a second, stale source of truth in p.issues.
export function presentProject({ calls, ...project }, modelDefaults) {
  const usage = usageSnapshot(project)
  const holds = new Map()
  for (const wait of usage.waits) {
    if (wait.kind === 'capacity' || holds.has(wait.root)) continue
    const owner = project.workers.find((w) => w.id === wait.worker)
    const source =
      project.tasks.find((t) => t.id === wait.task) || project.messages.find((m) => m.id === wait.message)
    const mission = wait.kind === 'mission' && usage.missions?.find((m) => m.id === wait.mission)
    holds.set(wait.root, {
      id: 'budget:' + wait.root,
      kind: 'budget',
      worker: wait.worker,
      task: wait.task,
      title: mission
        ? 'Review the mission limit for “' + mission.goal.slice(0, 100) + '”'
        : 'Review the turn limit for ' + (owner?.name || 'this assignment'),
      reason: wait.reason,
      at: source?.at || usage.since || 0,
    })
  }
  const workers = project.demo
    ? project.workers
    : project.workers.map((worker) => ({
        ...worker,
        nextSettings: resolveTurnSettings(project, worker, modelDefaults),
      }))
  const issues = project.issues.map((issue) => {
    if (issue.closed || issue.kind !== 'review') return issue
    const task = project.tasks.find((t) => t.id === issue.task)
    if (!task?.decisionRefs?.length) return issue
    return {
      ...issue,
      reviewChanges: reviewChanges(project, task),
      reason:
        task.planOnly && task.proposal
          ? proposalReviewReason(project, task)
          : [decisionWaitReason(project, task), task.expected].filter(Boolean).join(' '),
    }
  })
  const { peerGuards, peerGuardSequence, ...visible } = project
  return {
    ...visible,
    tasks: project.tasks.map((task) => ({ ...task, assignmentVersion: assignmentVersion(task) })),
    workers,
    usage,
    issues: [
      ...holds.values(),
      ...decisionAlerts(project),
      ...peerGuardIssues(project),
      ...checkAlerts(project),
      ...issues,
    ],
  }
}
