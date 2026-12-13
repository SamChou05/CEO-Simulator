import { taskMissionNames } from '../missions/taskMissionNames'
import { displayId, uniqueById } from '../records'
import type { Project } from '../types'

const fold = (title: string) => title.normalize().trim().replace(/\s+/gu, ' ').toLowerCase()

// Match the requesting assignment across surfaces, even after the specialist
// moves on. Count duplicates across the whole project before filtering.
export function assignmentLabels(p: Project) {
  const missions = taskMissionNames(p)
  const titles = new Map<string, string>()
  const counts = new Map<string, number>()
  for (const task of uniqueById(p.tasks)) {
    if (typeof task.title !== 'string') continue
    titles.set(task.id, task.title)
    const key = fold(task.title)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const identify = displayId([...titles.keys()])
  return (id?: string) => {
    const title = id && titles.get(id)
    if (!id || !title) return
    const tag = (counts.get(fold(title)) ?? 0) > 1 ? identify(id) : undefined
    return { mission: missions.get(id), tag, label: tag ? '#' + tag + ' · ' + title : title }
  }
}
