import { displayId } from './records'
import type { Project } from './types'

const fold = (name: string) => name.normalize().trim().replace(/\s+/gu, ' ').toLowerCase()

// Qualify the display roster before narrowing it to open decisions. Checkouts
// can contain private paths, so use only the project's own Relay ID.
export function projectTags(projects: Project[]) {
  const groups = new Map<string, string[]>()
  for (const p of projects) {
    if (p.demo || typeof p.name !== 'string' || !p.id) continue
    const key = fold(p.name)
    const ids = groups.get(key) ?? []
    ids.push(p.id)
    groups.set(key, ids)
  }
  const tags = new Map<string, string>()
  for (const [name, ids] of groups) {
    if (ids.length < 2) continue
    const identify = displayId(ids)
    for (const id of ids) {
      // A local alias can already contain a generated qualifier.
      const short = identify(id)
      let tag = short
      let index = 2
      while (groups.has(name + ' · ' + fold(tag))) tag = short + ' (' + index++ + ')'
      tags.set(id, tag)
    }
  }
  return tags
}
