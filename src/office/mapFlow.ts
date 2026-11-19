import type { Link, Pair } from './connections'

// A shared checkout alone has no sender or recipient. Read the actual
// arrows, including a return link that is not the first item on its pair.
export function directedLink(link: Link) {
  if (link.a === link.b || !['message', 'handoff', 'dependency', 'delegation', 'planned'].includes(link.kind))
    return false
  return !link.waits?.length || link.waits.some((wait) => wait.relation !== 'Shared files')
}

type Group = { members: number[]; parents: Set<Group>; level: number; center: number }

// Kosaraju's two passes collapse cycles into indivisible groups. Visit the
// reversed graph in finishing order so every external parent is ranked first.
function levels(outgoing: Set<number>[], incoming: Set<number>[]) {
  const edges = outgoing.map((row) => row.values())
  const seen = new Set<number>()
  const order: number[] = []
  for (const [id, row] of outgoing.entries()) {
    if (seen.has(id) || (!row.size && !incoming[id].size)) continue
    const stack = [id]
    seen.add(id)
    while (stack.length) {
      const next = edges[stack[stack.length - 1]].next()
      if (next.done) order.push(stack.pop()!)
      else if (!seen.has(next.value)) {
        seen.add(next.value)
        stack.push(next.value)
      }
    }
  }

  const owner = new Map<number, Group>()
  const ranks: Group[][] = []
  for (const id of order.reverse()) {
    if (owner.has(id)) continue
    const group: Group = { members: [id], parents: new Set(), level: 0, center: 0 }
    owner.set(id, group)
    for (const member of group.members) {
      for (const source of incoming[member]) {
        const parent = owner.get(source)
        if (!parent) {
          owner.set(source, group)
          group.members.push(source)
        } else if (parent !== group) {
          group.parents.add(parent)
          group.level = Math.max(group.level, parent.level + 1)
        }
      }
    }
    group.members.sort((a, b) => a - b)
    ;(ranks[group.level] ??= []).push(group)
  }
  return ranks
}

export function flowRows(ids: string[], pairs: Pair[], capacity: number) {
  const order = new Map(ids.map((id, i) => [id, i]))
  const outgoing = ids.map(() => new Set<number>())
  const incoming = ids.map(() => new Set<number>())
  for (const { links } of pairs) {
    for (const link of links) {
      const a = order.get(link.a)
      const b = order.get(link.b)
      if (a === undefined || b === undefined || !directedLink(link)) continue
      outgoing[a].add(b)
      incoming[b].add(a)
    }
  }

  const rows: string[][] = []
  for (const rank of levels(outgoing, incoming)) {
    // Align branches with their parents, using roster order to break ties.
    // Repeated messages and changes in link priority cannot flip a branch.
    let width = 0
    for (const group of rank) {
      width += group.members.length
      for (const parent of group.parents) group.center += parent.center
      if (group.parents.size) group.center /= group.parents.size
    }
    rank.sort((a, b) => a.center - b.center || a.members[0] - b.members[0])
    let offset = -width / 2
    let row: string[] = []
    for (const group of rank) {
      group.center = offset + group.members.length / 2
      offset += group.members.length
      if (row.length && row.length + group.members.length > capacity) {
        rows.push(row)
        row = []
      }
      for (const i of group.members) row.push(ids[i])
    }
    rows.push(row)
  }
  if (!rows.length) return
  const idle = ids.filter((_, i) => !outgoing[i].size && !incoming[i].size)
  for (let i = 0; i < idle.length; i += capacity) rows.push(idle.slice(i, i + capacity))
  return rows
}
