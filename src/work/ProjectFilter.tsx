import { projectTags } from '../projectLabels'
import { groupName } from '../ProjectGroups'
import type { ProjectView } from '../preferences'
import type { Project } from '../types'
import './project-filter.css'

// Existing views store a project UUID or "all". Prefix group names so even
// names like "all" or "projects:pinned" are unambiguous without parsing them.
const prefix = 'projects:group:'
const pins = 'projects:pinned'

export function projectFilter(
  projects: Project[],
  views: Record<string, ProjectView> = {},
  value: string,
  change: (value: string) => void,
  menu: React.Ref<HTMLSelectElement>,
) {
  const groups = new Set<string>()
  const names = new Map<string, number>()
  let hasPins = false
  for (const p of projects) {
    const view = views[p.id]
    if (view?.pin) hasPins = true
    // Pinning affects sidebar placement, not membership in the named group.
    const name = groupName(view)
    if (name) groups.add(name)
    names.set(p.name, (names.get(p.name) ?? 0) + 1)
  }

  const pinned = value === pins
  const group = value.startsWith(prefix) ? value.slice(prefix.length) : undefined
  const members = projects.filter((p) => {
    if (pinned) return views[p.id]?.pin
    if (group !== undefined) return !!group && groupName(views[p.id]) === group
    return value === 'all' || p.id === value
  })
  const subject = pinned ? 'the pinned projects' : group ? 'this project group' : 'this project'
  const unavailable =
    value !== 'all' && !members.length
      ? pinned
        ? 'No projects are pinned.'
        : group
          ? 'Project group “' + group + '” is unavailable.'
          : 'The selected project is unavailable.'
      : undefined
  // Use the same checkout label for duplicate names in project, agent and
  // mission options and matching rows. Scheduled reviews show their own path.
  const tags = projectTags(projects)
  const display = (p: Project) => {
    // An alias can differ only by spaces or case. Give it the same tag
    // as the receipt without making a new checkout path visible.
    const qualifier = names.get(p.name)! > 1 ? p.cwd || p.id : tags.get(p.id)
    return qualifier ? { ...p, name: p.name + ' · ' + qualifier } : p
  }
  const catalog = projects.map(display)
  const set = value === 'all' ? catalog : members.map(display)
  const grouped = groups.size > 0 || hasPins
  const options = catalog.map((p) => (
    <option key={p.id} value={p.id}>
      {p.name}
    </option>
  ))
  const selected = value === 'all' ? 'All projects' : set[0]?.name
  const title = pinned ? 'Pinned projects' : group ? 'Project group · ' + group : selected
  const control = (grouped || projects.length > 1 || value !== 'all') && (
    <select
      ref={menu}
      className={grouped || group || pinned ? 'project-group-filter' : undefined}
      data-active={!!group || pinned}
      aria-label="Filter by project"
      title={unavailable || title}
      aria-keyshortcuts="Home"
      aria-description={
        value !== 'all' ? 'Press Home to show all projects and clear the agent filter.' : undefined
      }
      onKeyDown={(e) => {
        if (value !== 'all' && e.key === 'Home' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
          e.preventDefault()
          change('all')
        }
      }}
      value={value}
      onChange={(e) => change(e.target.value)}
    >
      <option value="all">All projects</option>
      {unavailable && (
        <option value={value} disabled>
          {pinned ? 'No pinned projects' : group ? 'Missing group · ' + group : 'Missing project'}
        </option>
      )}
      {grouped && (
        <optgroup label="Project groups">
          {hasPins && <option value={pins}>Pinned projects</option>}
          {[...groups]
            .sort((a, b) => a.localeCompare(b))
            .map((name) => (
              <option key={name} value={prefix + name}>
                {name} · group
              </option>
            ))}
        </optgroup>
      )}
      {grouped ? <optgroup label="Projects">{options}</optgroup> : options}
    </select>
  )
  return { set, members, catalog, subject, unavailable, control, tags }
}
