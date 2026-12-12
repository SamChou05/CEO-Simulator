import { uniqueById } from '../missions/missionChoices'
import type { Project } from '../types'
import { projectLabel } from './Review'
import { threadKey } from './signals.mjs'
import type { Change } from './catchup.mjs'

export const allUpdates = { project: '', agent: '', kind: '', query: '' }
type Agent = { project: string; worker: string; label: string; archived?: boolean }

function duplicates(values: string[]) {
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const value of values) {
    if (seen.has(value)) repeated.add(value)
    seen.add(value)
  }
  return repeated
}

// Keep the full scoped roster available as results change. A worker ID
// is local to its project, even when two checkouts look identical.
export function reportDirectory(projects: Project[]) {
  const labels = new Map<string, string>()
  const agents = new Map<string, Agent>()
  const live = uniqueById(projects)
  const projectNames = duplicates(live.map((p) => p.name))
  const paths = duplicates(live.map((p) => p.cwd ?? ''))
  for (const p of live) {
    const path = p.cwd && !paths.has(p.cwd) ? p.cwd : p.id
    const qualify = projectNames.has(p.name) || p.name === 'All projects'
    labels.set(p.id, projectLabel(p) + (qualify ? ' · ' + path : ''))
    const names = duplicates(p.workers.map((w) => w.name))
    for (const w of uniqueById(p.workers)) {
      const duplicate = names.has(w.name) || w.name === 'All agents'
      agents.set(threadKey(p, w.id), {
        project: p.id,
        worker: w.id,
        archived: w.archived,
        label: w.name + (duplicate ? ' · ' + w.id : '') + (w.archived ? ' · Archived' : ''),
      })
    }
  }

  function origin(row: Change) {
    const name = labels.get(row.project.id) ?? projectLabel(row.project)
    if (!row.worker) return name
    const worker = agents.get(threadKey(row.project, row.worker))
    return name + ' · ' + (worker?.label ?? 'Unknown agent')
  }
  return { labels, agents, origin }
}

export function filterUpdates(
  rows: Change[],
  since: number,
  filters: typeof allUpdates,
  directory: ReturnType<typeof reportDirectory>,
) {
  const { project, agent, query, kind } = filters
  const picked = directory.agents.get(agent)
  const target = project || picked?.project
  let unavailable = ''
  if (project && !directory.labels.has(project)) unavailable = 'Project unavailable'
  else if (agent && picked?.archived) unavailable = 'Agent archived'
  else if (agent && (!picked || picked.project !== target)) unavailable = 'Agent unavailable'

  // Limit search to the excerpts and labels already on each update. Never
  // read extra evidence, raw messages, chat or other project fields here.
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const matching = unavailable
    ? []
    : rows.filter((row) => {
        if (row.at <= since || (kind && kind !== row.kind)) return false
        if (target && target !== row.project.id) return false
        if (picked && picked.worker !== row.worker) return false
        if (!words.length) return true
        const text = [row.kind, directory.origin(row), row.title, row.detail].join(' ').toLowerCase()
        return words.every((word) => text.includes(word))
      })
  const scope = target && [directory.labels.get(target), picked?.label].filter(Boolean).join(' · ')
  return { matching, unavailable, target, scope, filtering: !!(project || agent || kind || query) }
}
