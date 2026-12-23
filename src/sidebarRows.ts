import { outline, threadTopics } from './threadOutline'
import { agentLabels } from './agentLabel'
import { attentionScope, threadKey } from './attention/signals.mjs'
import type { AttentionState } from './attention/useAttention'
import { currentTask, live, priorityIssue, statuses } from './model'
import { unreadAt } from './office/unread'
import type { Prefs } from './preferences'
import { projectTags } from './projectLabels'
import { uniqueById } from './records'
import type { Account, Panel, Project, Task } from './types'
import { accountLabels } from './work/threadAccount'

// Index the bounded activity log and the full task history once per project.
// Event eviction must not make a completed assignment look like a new thread.
function activity(p: Project) {
  const times = new Map<string, number>()
  const tasks = new Map<string, Task[]>()
  const pending = new Set<string>()
  function touch(id: string | undefined, at: number) {
    if (id && Number.isFinite(at) && at > (times.get(id) ?? 0)) times.set(id, at)
  }
  for (const e of p.events) touch(e.worker, e.at)
  for (const i of p.issues) touch(i.worker, i.at)
  for (const m of p.messages) {
    const at = Math.max(m.at, m.receivedAt ?? 0, m.actedAt ?? 0)
    touch(m.from, at)
    touch(m.to, at)
    if (!m.dismissed && m.state !== 'acted') {
      pending.add(m.to)
      if (m.kind === 'question' && m.from) pending.add(m.from)
    }
  }
  for (const task of p.tasks) {
    const list = tasks.get(task.worker) ?? []
    list.push(task)
    tasks.set(task.worker, list)
    touch(task.worker, task.at)
    touch(task.worker, task.attempts?.at(-1)?.endedAt ?? 0)
  }
  return { times, tasks, pending }
}

export function sidebarRows(
  projects: Project[],
  current: Project,
  accounts: Account[],
  prefs: Prefs,
  focus: AttentionState,
  saved: Record<string, string> = {},
) {
  const scope = attentionScope(uniqueById(projects), current, focus)
  const tags = projectTags(scope.projects)
  const rows = scope.projects.flatMap((project) => {
    const { times, tasks, pending } = activity(project)
    const workers = uniqueById(project.workers).filter((w) => !w.archived)
    const names = agentLabels(workers)
    const topics = threadTopics(project, saved)
    const { parents } = outline(workers)
    const repo = [project.name, tags.get(project.id)].filter(Boolean).join(' · ')
    const profiles = accountLabels(project, accounts)
    const pins = new Set(prefs.projectViews[project.id]?.pins)
    const issues = uniqueById(project.issues).filter((i) => !i.closed)
    return workers.map((worker) => {
      const key = threadKey(project, worker.id)
      const name = names.get(worker.id) ?? worker.name
      const profile = profiles.get(worker)
      const topic = topics.get(worker.id)
      const parent = parents.get(worker)
      const under = parent && (topics.get(parent.id) || names.get(parent.id) || parent.name)
      const checkout =
        worker.provider === 'claude'
          ? 'Text only'
          : worker.cwd
            ? worker.branch || 'Isolated worktree'
            : 'Shared · ' + (project.branch || 'No branch')
      const owned = tasks.get(worker.id) ?? []
      const task = currentTask({ ...project, tasks: owned }, worker)
      const latest = owned.reduce<Task | undefined>(
        (last, t) => (!last || t.at > last.at ? t : last),
        undefined,
      )
      const quiet = focus.quiet.get(key)
      const reason = focus.reason(project, worker)
      const unread = unreadAt(project, worker)
      const at = Math.max(unread ?? 0, times.get(worker.id) ?? 0, worker.chat.at(-1)?.at ?? 0)
      const running = !project.activityStale && !!worker.run
      const done =
        !project.activityStale && !worker.run && latest?.status === 'completed' && !owned.some(live)
      const state = project.activityStale
        ? 'Last known'
        : reason ||
          (quiet
            ? quiet.until
              ? 'Snoozed'
              : 'Settled'
            : running
              ? 'Working'
              : done
                ? 'Completed'
                : task
                  ? statuses[task.status]
                  : 'Idle')
      const issue = reason && priorityIssue(issues.filter((i) => i.worker === worker.id))
      const review: Panel | undefined = issue
        ? { kind: 'issue', id: issue.id }
        : reason
          ? scope.urgent.find((u) => u.project === project && u.worker === worker.id)?.panel
          : undefined
      const title = task?.title || latest?.title || worker.role
      const detail = { status: '', task: title, account: profile.text, checkout }[prefs.threadDetail]
      const pinned = pins.has(worker.id)
      const canBatch =
        done &&
        !project.storageHold &&
        !reason &&
        !quiet &&
        !pending.has(worker.id) &&
        unread === undefined &&
        !pinned
      const selection = canBatch
        ? JSON.stringify([
            key,
            worker.accountId,
            worker.provider,
            worker.codex,
            latest.id,
            latest.at,
            latest.attempts?.at(-1)?.id,
            at,
            worker.chat.at(-1)?.id,
          ])
        : undefined
      const search = [name, topic, under, worker.role, repo, state, profile.text, checkout, title]
        .join(' ')
        .toLowerCase()
      return {
        key,
        project,
        worker,
        name,
        topic,
        under,
        repo,
        state,
        at,
        detail,
        search,
        quiet,
        reason,
        unread,
        running,
        done,
        pinned,
        review,
        selection,
      }
    })
  })
  return rows.sort((a, b) => {
    if (prefs.threadOrder === 'attention') {
      const rank = (r: typeof a) => (r.reason ? 0 : r.unread !== undefined ? 1 : r.running ? 2 : 3)
      if (rank(a) !== rank(b)) return rank(a) - rank(b)
    }
    if (prefs.threadOrder === 'oldest' && a.at && b.at && a.at !== b.at) return a.at - b.at
    return b.at - a.at || a.key.localeCompare(b.key)
  })
}
