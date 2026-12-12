import { isPermission } from './attention/signals.mjs'
import { missionChoices, uniqueById } from './missions/missionChoices'
import type { MissionProject } from './missions/plan'
import { statuses } from './model'
import type { Issue, Panel, Task, Worker } from './types'

type Match = {
  key: string
  title: string
  goalTitle?: string
  detail: string
  context: string
  source: string
  state: string
  timestamp?: string
  priority: number
  panel: Panel
}

// Summarize direct stage state here. Progress handles the more expensive
// dependency and budget checks when the developer opens the run.
function stageState(
  task: Task | undefined,
  owner: Worker | undefined,
  issue: Issue | undefined,
  paused?: boolean,
) {
  if (!task) return { state: 'Unavailable', priority: 0 }
  const { status } = task
  if (status === 'completed') return { state: 'Completed', priority: 6 }
  if (status === 'cancelled') return { state: 'Cancelled', priority: 5 }
  if (issue && isPermission(issue)) return { state: 'Permission', priority: 0 }
  if (status === 'failed' || status === 'interrupted') return { state: statuses[status], priority: 0 }
  if (issue || status === 'blocked' || task.waitReason)
    return {
      state: issue?.kind === 'review' ? 'Review' : issue?.kind === 'check' ? 'Check' : 'Needs you',
      priority: 0,
    }
  if (status === 'working') return { state: 'Working', priority: 1 }
  if ((paused || owner?.queuePaused) && owner?.run?.task !== task.id) return { state: 'Paused', priority: 2 }
  return { state: statuses[status], priority: status === 'queued' ? 3 : 4 }
}

// Preserve a match deep inside a compacted goal or a long stage title.
function excerpt(text: string, word: string) {
  const index = word ? text.toLowerCase().indexOf(word) : 0
  if (index < 24 && text.length <= 80) return text
  const chars = Array.from(text)
  let first = 0,
    offset = 0
  // Folded offsets can differ from the source. Clip at a character boundary.
  while (first < chars.length && offset < index) offset += chars[first++].toLowerCase().length
  const start = first < 24 ? 0 : first - 12
  const end = start + 80
  return (start ? '…' : '') + chars.slice(start, end).join('') + (chars.length > end ? '…' : '')
}

export function quickMissions(p: MissionProject, terms: string[], now = Date.now(), projectName = p.name) {
  const rows: Match[] = []
  const project = projectName + (p.demo ? ' · Demo' : '')
  // Only use public calendar metadata. Resolve the local workflow inside
  // ScheduledReview after the user chooses this exact schedule revision.
  if (!p.demo) {
    for (const { id, revision, state, next, rule } of uniqueById(p.missionSchedules ?? [])) {
      if (
        state !== 'active' ||
        !Number.isSafeInteger(revision) ||
        revision < 1 ||
        !next ||
        !Number.isFinite(next.instant) ||
        next.instant > now ||
        !rule
      )
        continue
      const cadence = { once: 'Once', daily: 'Daily', weekly: 'Weekly' }[rule.frequency]
      const detail = project + ' · ' + cadence + ' · ' + rule.time + ' ' + rule.timeZone
      const context = 'Schedule ' + id.slice(0, 8) + ' · Revision ' + revision
      rows.push({
        key: JSON.stringify(['scheduled', id, revision]),
        title: 'Scheduled review · ' + next.date,
        detail,
        context,
        source: ['mission scheduled review due', detail, context].join(' '),
        state: 'Due',
        priority: 0,
        panel: { kind: 'missions', tab: 'scheduled', id, scheduleRevision: revision },
      })
    }
  }
  if (!p.missions?.length) return rows

  const tasks = new Map(uniqueById(p.tasks).map((t) => [t.id, t]))
  const owners = new Map(uniqueById(p.workers).map((w) => [w.id, w]))
  const issues = new Map<string, Issue>()
  for (const i of p.issues ?? []) {
    if (i.closed || !i.task || tasks.get(i.task)?.worker !== i.worker) continue
    if (!issues.has(i.task) || isPermission(i)) issues.set(i.task, i)
  }
  for (const { mission, name, timestamp } of missionChoices(p.missions)) {
    if (!Array.isArray(mission.steps) || !mission.steps.length || mission.steps.some((s) => !s?.task))
      continue
    const stages = mission.steps.map(({ task: id }) => {
      const task = tasks.get(id)
      const owner = task && owners.get(task.worker)
      const { state, priority } = stageState(task, owner, issues.get(id), p.paused)
      const text = task ? [owner?.name, task.title].filter(Boolean).join(' · ') : 'Task unavailable'
      const source = [text, task?.status, state].join(' ')
      const lower = source.toLowerCase()
      const hits = terms.filter((word) => word && lower.includes(word)).length
      return { text, state, priority, hits, source, status: task?.status }
    })
    const focus = stages.reduce((a, b) => (a.priority <= b.priority ? a : b))
    const match = stages.reduce((a, b) =>
      b.hits > a.hits || (b.hits === a.hits && b.priority < a.priority) ? b : a,
    )
    const completed = stages.filter((s) => s.status === 'completed').length
    const cancelled = stages.filter((s) => s.status === 'cancelled').length
    const goal = typeof mission.goal === 'string' ? mission.goal : ''
    const count = completed + '/' + stages.length
    const progress = count + ' completed' + (cancelled ? ' · ' + cancelled + ' cancelled' : '')
    const hidden = terms.find(
      (word) => word && !name.toLowerCase().includes(word) && goal.toLowerCase().includes(word),
    )
    const hit = terms.find((word) => word && match.text.toLowerCase().includes(word))
    const context = hidden
      ? 'Goal · ' + excerpt(goal, hidden)
      : excerpt(match.text, hit || '') + (match.state === focus.state ? '' : ' · ' + match.state)
    rows.push({
      key: JSON.stringify(['run', mission.id]),
      title: name,
      goalTitle: goal,
      detail: project + ' · ' + progress,
      timestamp,
      context,
      // A "0/3 completed" counter alone must not match a completed-stage search.
      source: [
        'mission run',
        project,
        goal,
        count,
        timestamp,
        focus.priority === 0 ? 'needs attention' : '',
        ...stages.map((s) => s.source),
      ].join(' '),
      state: focus.state,
      priority: focus.priority,
      panel: { kind: 'missions', id: mission.id },
    })
  }
  return rows
}
