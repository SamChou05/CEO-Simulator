import { uniqueById } from '../records'
import { startedRuns } from './startedRuns'
import { agentLabels } from '../agentLabel'
import type { Log, Project } from '../types'
import { assignmentLabels } from './assignmentLabels'

// The project filter may supply copies with checkout paths. Use the original
// roster for the visible name and tag, even after filtering to one project.
export function activityLabels(projects: Project[], tags: Map<string, string>) {
  const names = new Map(
    uniqueById(projects).map(({ id, name }) => {
      const tag = tags.get(id)
      return [id, { name, tag, display: tag ? name + ' · ' + tag : name }]
    }),
  )
  // Project and worker filters rebuild their display copies on each keystroke.
  // Their underlying records belong to this one immutable projects snapshot.
  const agents = new Map<string, Map<string, string>>()
  const tasks = new Map<string, ReturnType<typeof taskCaptions>>()
  return {
    project: (p: Project) => names.get(p.id),
    worker(p: Project, id?: string) {
      if (!id || !names.has(p.id)) return
      if (!agents.has(p.id)) agents.set(p.id, agentLabels(p.workers))
      return agents.get(p.id)?.get(id)
    },
    assignment(p: Project, e: Log) {
      if (e.kind !== 'task' || !e.ref || !names.has(p.id)) return
      if (!tasks.has(p.id)) tasks.set(p.id, taskCaptions(p))
      return tasks.get(p.id)!(e.ref, e)
    },
  }
}

// destination() prefers a message or issue over a same-ID task. Never add
// a task cue to those rows. Index once per project, including long histories.
function taskCaptions(p: Project) {
  const label = assignmentLabels(p)
  const other = new Set(p.messages.map((m) => m.id))
  for (const i of p.issues) other.add(i.id)
  const captions = new Map<string, string>()
  let starts: ReturnType<typeof startedRuns> | undefined
  return (id: string, e: Log) => {
    if (other.has(id)) return
    if (!captions.has(id)) {
      const work = label(id)
      if (!work) return
      captions.set(id, [work.mission, work.tag && 'Task #' + work.tag].filter(Boolean).join(' · '))
    }
    const caption = captions.get(id)
    if (!e.startedAttempt) return caption
    const run = (starts ??= startedRuns(p))(e)
    return run && (run.task.attempts?.length ?? 0) > 1
      ? [caption, 'Task run ' + (run.index + 1)].filter(Boolean).join(' · ')
      : caption
  }
}
