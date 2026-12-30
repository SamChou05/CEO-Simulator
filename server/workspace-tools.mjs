import { liveActivity } from './live-items.mjs'
import { reviewIntegration } from './integration-review.mjs'
import { replyDismissals } from './reply-dismissal.mjs'
import { recipientReview } from './recipient-resume.mjs'
import { presentMessages } from './withdraw-message.mjs'
import { withSeparateDeliveries } from './separate-delivery.mjs'
import { answerVersion } from './answer-version.mjs'
import { assignmentVersion } from './assignment-version.mjs'
import { dependencyReview } from './dependency-review.mjs'
import { delegatedWaits } from './delegation-scope.mjs'
import { checkAlerts, pendingReportChecks } from './checks/requirements.mjs'
import { decisionWaitReason, proposalReviewReason } from './decision-gates.mjs'
import { peerGuardIssues } from './peer-guard.mjs'
import { moveBriefAlerts } from './move-brief-gate.mjs'
import { decisionAlerts, reviewChanges } from './project-notes.mjs'
import { resolveTurnPlan } from './turn-settings.mjs'
import { effortAlerts } from './effort-alerts.mjs'
import { readRecovery } from './recovery/index.mjs'
import { readQuota } from './usage/quota.mjs'
import { directoryIdentity, filesAction } from './files/index.mjs'
import { createHash } from 'node:crypto'
import { githubAction } from './github/index.mjs'
import { demoChanges, demoDiff } from './demo.mjs'
import { changes, diff } from './git.mjs'
import { owner } from './scheduling.mjs'
import { usageSnapshot } from './usage/index.mjs'
import { workspaceWaits } from './usage/workspace.mjs'

async function gitReader(p, a) {
  const worker = a.worker ? owner(p, a.worker) : undefined
  if (p.demo && (a.base || a.target)) throw new Error('Branch comparison requires a local repository.')
  if (p.demo) return a.type === 'changes' ? demoChanges() : demoDiff(a.path)
  const cwd = worker?.cwd || p.cwd
  // Unlike a Files capability, this local recovery label has to survive a
  // restart. Replacing either the project or a worktree retires its label.
  async function identity() {
    const roots = [...new Set([p.cwd, cwd])]
    const ids = await Promise.all(roots.map(directoryIdentity))
    return createHash('sha256')
      .update(JSON.stringify([p.id, roots, ids]))
      .digest('base64url')
  }
  const reviewRoot = await identity()
  const moved = 'The checkout changed. Refresh Git changes before continuing.'
  if (a.reviewRoot !== undefined && a.reviewRoot !== reviewRoot) throw new Error(moved)
  const value =
    a.type === 'changes' ? await changes(cwd, a.base, a.target) : await diff(cwd, a.path, a.base, a.target)
  if (reviewRoot !== (await identity()) || (worker?.cwd || p.cwd) !== cwd) throw new Error(moved)
  return a.type === 'changes' ? { ...value, reviewRoot } : value
}

// Reads bypass both in-flight mutations and the persisted request log. They can
// contain local source code, patches or details from private remote repositories.
export function createReaders(client) {
  return new Map([
    ['reviewIntegration', reviewIntegration],
    ['changes', gitReader],
    ['diff', gitReader],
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
export function presentProject(
  { calls, ...project },
  modelDefaults,
  available,
  capacity,
  dispatchAfter,
  mismatch,
  textHold,
  reportedSpeed,
) {
  const usage = usageSnapshot(project)
  workspaceWaits(project, usage, capacity, available)
  const waits = delegatedWaits(project, available)
  const pendingChecks = pendingReportChecks(project)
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
  const { queues, messages, taskVersions } = recipientReview(
    project,
    withSeparateDeliveries(project, presentMessages(project), modelDefaults, mismatch),
    modelDefaults,
    mismatch,
  )
  const dismissal = replyDismissals(project)
  const workers = project.demo
    ? project.workers
    : project.workers.map((worker) => {
        const { settings: nextSettings, hold } = resolveTurnPlan(project, worker, modelDefaults)
        const { textAssignmentHold, ...row } = worker
        if (worker.provider === 'claude') {
          const reason = textHold?.(worker) ?? (hold && 'unverified')
          if (reason) row.textAssignmentHold = reason
        }
        if (worker.run) {
          row.run = { ...worker.run, activity: liveActivity(worker.run) }
          const speed = worker.provider !== 'claude' && !worker.run.modelTeam && reportedSpeed?.(worker)
          if (speed) row.run.settings = { ...worker.run.settings, speed }
        }
        row.nextSettings = nextSettings
        if (queues.has(worker)) row.resumeQueue = queues.get(worker)
        if (mismatch?.(worker)) row.threadAccountMismatch = true
        if (hold) row.effortHold = hold
        return row
      })
  let tasksById
  const issues = project.issues.map((issue) => {
    if (issue.closed) return issue
    if (issue.kind === 'question') {
      // Attention and Overview use this summary. Names saved at escalation
      // can now point to other workers. The Inbox resolves the current IDs.
      return {
        ...issue,
        ...(issue.peerQuestion && {
          reason: 'No linked answer was recorded. Review the exchange before replying.',
        }),
        answerVersion: answerVersion(project, issue),
      }
    }
    if (issue.kind === 'dependency') {
      tasksById ??= new Map(project.tasks.map((t) => [t.id, t]))
      const task = tasksById.get(issue.task)
      return task ? { ...issue, ...dependencyReview(task, (id) => tasksById.get(id)) } : issue
    }
    if (issue.kind !== 'review') return issue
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
    ...(dispatchAfter && { dispatchAfter }),
    messages,
    tasks: project.tasks.map((task) => {
      const { delegatedWait, resumeQueueVersion, pendingReplyVersion, ...row } = task
      row.assignmentVersion = assignmentVersion(task)
      const version = dismissal(task)
      if (version) row.pendingReplyVersion = version
      if (taskVersions.has(task.id)) row.resumeQueueVersion = taskVersions.get(task.id)
      if (pendingChecks.has(task.id)) row.checkWaitingForReports = true
      if (waits.has(task)) row.delegatedWait = waits.get(task)
      return row
    }),
    workers,
    usage,
    issues: [
      ...holds.values(),
      ...effortAlerts(project, workers, usage),
      ...decisionAlerts(project),
      ...moveBriefAlerts(project),
      ...peerGuardIssues(project),
      ...checkAlerts(project, pendingChecks),
      ...issues,
    ],
  }
}
