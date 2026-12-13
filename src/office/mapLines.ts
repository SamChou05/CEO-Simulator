import { connectionOrder, type Link, type Pair } from './connections'
import type { MapLook } from './mapAppearanceStore'

// Project only the arrows that explain why a line is on the canvas. A
// delivered message in the other direction shouldn't look pending too.
function priorityPairs(pairs: Pair[], pending?: ReadonlyMap<Link, Link>) {
  const result: Pair[] = []
  for (const { key, links } of pairs) {
    const matches: Link[] = []
    for (const link of links) {
      // Filtered Messages already carries the classified receipt.
      const message = link.pending ? link : pending?.get(link)
      if (message) matches.push(message)
      else if (
        link.kind === 'dependency' ||
        link.rule === 'review' ||
        // Delegation alone isn't a blocker. Only gates and shared-file
        // waits receive an explicit priority in connections().
        (link.kind === 'delegation' && link.priority !== undefined)
      )
        matches.push(link)
    }
    if (matches.length) result.push({ key, links: matches.sort(connectionOrder) })
  }
  return result.sort((a, b) => connectionOrder(a.links[0], b.links[0]))
}

// Keep the selected records intact and first in line for badge space.
// The inspector, Matrix, Replay and arrangement tools use the original pairs.
export function mapLines(
  pairs: Pair[],
  selected: Pair[] | undefined,
  { focusConnections = true, priorityLines }: Pick<MapLook, 'focusConnections' | 'priorityLines'>,
  pending?: ReadonlyMap<Link, Link>,
): { pairs: Pair[]; direct?: Set<string> } {
  if (selected && focusConnections) return { pairs: selected }
  const direct = selected && new Set(selected.map((pair) => pair.key))
  const rest = direct ? pairs.filter((pair) => !direct.has(pair.key)) : pairs
  const background = priorityLines ? priorityPairs(rest, pending) : rest
  return { direct, pairs: selected ? [...selected, ...background] : background }
}
