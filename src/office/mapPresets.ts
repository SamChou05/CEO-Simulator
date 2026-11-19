import type { Pair } from './connections'
import { clamp } from './layout'
import type { mapLayout } from './mapLayout'
import { positions, roomForRows } from './mapArrangeLayout'
import { flowRows } from './mapFlow'

export type Arrangement = 'rows' | 'lead' | 'pairs' | 'flow'

// Use only links in the current layer. Break ties in the roster's order
// so changing the direction of a message cannot flip a pair.
function paired(ids: string[], pairs: Pair[]) {
  const order = new Map(ids.map((id, index) => [id, index]))
  const ranked = pairs
    .flatMap(({ links }) => {
      const a = order.get(links[0]?.a),
        b = order.get(links[0]?.b)
      if (a === undefined || b === undefined || a === b) return []
      return [{ left: Math.min(a, b), right: Math.max(a, b), weight: links.length }]
    })
    .sort((a, b) => b.weight - a.weight || a.left - b.left || a.right - b.right)
  const used = new Set<string>()
  for (const { left, right } of ranked) {
    if (used.has(ids[left]) || used.has(ids[right])) continue
    used.add(ids[left])
    used.add(ids[right])
  }
  if (!used.size) return
  return [...used, ...ids.filter((id) => !used.has(id))]
}

export function presetPositions(
  base: ReturnType<typeof mapLayout>,
  kind: Arrangement,
  lead: string | undefined,
  pairs: Pair[],
) {
  const ids = base.nodes.map((n) => n.id)
  if (ids.length < 2 || new Set(ids).size !== ids.length) return
  const { w, h } = base
  const capacity = Math.min(
    kind === 'pairs' ? 2 : base.packed ? 5 : 4,
    Math.max(1, Math.floor(base.width / (w + 12))),
  )
  if (kind === 'flow') {
    const lines = flowRows(ids, pairs, capacity)
    if (!lines) return
    const rows = lines.length
    const columns = Math.max(...lines.map((line) => line.length))
    // Store the chosen ranks directly. Margins on a tall desktop must
    // not shrink the distance between rows when restored on a phone.
    return lines.flatMap((line, row) =>
      line.map((id, i) => ({
        id,
        rows,
        columns,
        flow: true as const,
        x: columns === 1 ? 0.5 : (i + (columns - line.length) / 2) / (columns - 1),
        y: rows === 1 ? 0.5 : row / (rows - 1),
      })),
    )
  }
  const first = kind === 'lead' ? lead : undefined
  if (kind === 'lead' && (!first || !ids.includes(first))) return
  const team = kind === 'pairs' ? paired(ids, pairs) : ids.filter((id) => id !== first)
  if (!team) return
  const width = base.width
  const teamRows = Math.ceil(team.length / capacity)
  // Use two even rows of two, for example, instead of three then one.
  const cols = Math.ceil(team.length / teamRows)
  const rows = teamRows + Number(!!first)
  const room = roomForRows(base, rows)
  const stepX = cols > 1 ? Math.min(w + (kind === 'pairs' ? 145 : 88), (width - w - 12) / (cols - 1)) : 0
  const available = room.height - h
  // Avoid starting a tall map with a blank screen above its first row.
  const span = clamp((rows - 1) * (h + 92), rows > 3 ? available - 84 : 0, available - 28)
  const stepY = rows > 1 ? span / (rows - 1) : 0
  const y = (row: number) => room.height / 2 + (row - (rows - 1) / 2) * stepY
  const nodes = team.map((id, i) => {
    const row = Math.floor(i / cols)
    const inRow = Math.min(cols, team.length - row * cols)
    return { id, x: width / 2 + ((i % cols) - (inRow - 1) / 2) * stepX, y: y(row + Number(!!first)) }
  })
  if (first) nodes.unshift({ id: first, x: width / 2, y: y(0) })
  return positions({ ...room, nodes })
}
