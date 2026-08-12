import { Fragment, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, Pin } from 'lucide-react'
import type { ProjectView, WorkspacePrefs } from './preferences'
import type { Project } from './types'

export function groupName(view?: ProjectView) {
  return typeof view?.group === 'string' ? view.group.trim() : ''
}

export function groupId(view?: ProjectView) {
  if (view?.pin) return 'pinned'
  const name = groupName(view)
  return name ? 'group:' + name : 'other'
}

type Section = {
  id: string
  title: string
  projects: Project[]
}

function sections(projects: Project[], ui: WorkspacePrefs): Section[] {
  const pinned: Project[] = []
  const other: Project[] = []
  const groups = new Map<string, Project[]>()
  for (const project of projects) {
    const id = groupId(ui.prefs.projectViews[project.id])
    if (id === 'pinned') pinned.push(project)
    else if (id === 'other') other.push(project)
    else {
      if (!groups.has(id)) groups.set(id, [])
      groups.get(id)!.push(project)
    }
  }
  if (!groups.size) return []
  const result = [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, projects]) => ({ id, title: id.slice('group:'.length), projects }))
  if (pinned.length) result.unshift({ id: 'pinned', title: 'Pinned', projects: pinned })
  if (other.length) result.push({ id: 'other', title: 'Other projects', projects: other })
  return result
}

type Props = {
  projects: Project[]
  current: Project
  ui: WorkspacePrefs
  children: (project: Project) => ReactNode
}

export function ProjectGroups({ projects, current, ui, children }: Props) {
  const grouped = sections(projects, ui)
  const folded = ui.prefs.foldedGroups ?? []
  const active = grouped.find((group) => group.projects.some((p) => p.id === current.id))
  if (!grouped.length) return projects.map(children)
  return grouped.map((group) => {
    const closed = folded.includes(group.id)
    const needs = group.projects.reduce((count, p) => count + p.issues.filter((i) => !i.closed).length, 0)
    const Chevron = closed ? ChevronRight : ChevronDown
    const label = (closed ? 'Expand' : 'Collapse') + ' project group ' + group.title
    const counts =
      group.projects.length +
      (group.projects.length === 1 ? ' project' : ' projects') +
      ' · ' +
      needs +
      (needs === 1 ? ' open issue' : ' open issues')
    function toggle() {
      const next = folded.filter((id) => id !== group.id && grouped.some((g) => g.id === id))
      if (!closed) next.push(group.id)
      ui.update({ foldedGroups: next })
    }
    return (
      <Fragment key={group.id}>
        <button
          className="project-group"
          aria-label={label}
          title={label + ' · ' + counts}
          aria-expanded={!closed}
          aria-description={counts}
          data-current={closed && group === active}
          onClick={toggle}
        >
          <Chevron size={14} />
          {group.id === 'pinned' && <Pin size={12} />}
          <span>{group.title}</span>
          {closed && needs > 0 && <b>{needs}</b>}
          <small>{group.projects.length}</small>
        </button>
        {!closed && group.projects.map(children)}
      </Fragment>
    )
  })
}
