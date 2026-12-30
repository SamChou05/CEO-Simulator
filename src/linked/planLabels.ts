import type { Project } from './model'

const nameKey = (name: string) => name.normalize().trim().replace(/\s+/gu, ' ').toLowerCase()

// Derive a compact reference from the local UUID, independent of the plan's
// contents, revision and position. A later import must never take an old
// reference simply because it sorts first.
function reference(id: string) {
  return BigInt('0x' + id.replaceAll('-', ''))
    .toString(36)
    .padStart(25, '0')
    .toUpperCase()
}

export function planLabels(projects: Pick<Project, 'id' | 'name'>[]) {
  const groups = new Map<string, typeof projects>()
  for (const project of projects) {
    const key = nameKey(project.name)
    const group = groups.get(key)
    if (group) group.push(project)
    else groups.set(key, [project])
  }
  const labels = new Map<string, string>()
  // A literal title may be another plan's qualified label. Process shorter
  // names first so that import gets its own code instead of taking the label.
  const used = new Set<string>()
  for (const [key, group] of [...groups].sort(([a], [b]) => a.length - b.length)) {
    if (group.length < 2 && !used.has(key)) continue
    const codes = group.map(({ id }) => reference(id))
    group.forEach(({ id, name }, index) => {
      const code = codes[index]
      // Extend both sides of a collision. Put the reference first so it's
      // visible even when the workspace heading has to truncate the name.
      let width = 4
      while (codes.some((other) => other !== code && other.endsWith(code.slice(-width)))) width++
      const label = `${code.slice(-width)} · ${name}`
      used.add(nameKey(label))
      labels.set(id, label)
    })
  }
  return labels
}
