import { clamp, type Point } from './layout'
import { mapLayout } from './mapLayout'
import type { MapPosition } from './mapArrangeStore'

type Layout = ReturnType<typeof mapLayout> & { rows?: number; columns?: number }

// A link across a third card in a cycle needs a return lane below the row.
const margin = (columns?: number) => (columns && columns >= 3 ? 40 : 14)

// A lead row or a column of pairs can require more vertical space than
// the automatic grid. Keep this minimum with the saved card coordinates,
// including when a user nudges a card or restores a named layout.
export function roomForRows(base: Layout, rows?: number, columns?: number): Layout {
  if (!rows || rows > base.nodes.length) return base
  const height = Math.max(base.height, rows * base.h + (rows - 1) * 54 + 2 * margin(columns))
  if (!columns || columns > base.nodes.length) return { ...base, rows, height }
  // Flow keeps reciprocal links side by side. A large cycle can pan or
  // fit to the viewport without splitting its agents across ranks.
  const width = Math.max(base.width, columns * (base.w + 12))
  return { ...base, rows, height, columns, width }
}

// Store positions in the space where the center of a card can travel.
// At either extreme its controls and outline must still be reachable.
function bounds({ w, h, width, height, columns, rows }: Layout, flow = false) {
  let dx = width - w - 12
  let dy = height - h - 28
  // Center the saved ranks without stretching short branches across a
  // wide screen. A manual edit can still use the whole board.
  if (flow && columns && rows) {
    dx = Math.min(dx, (columns - 1) * (w + 200))
    dy = Math.min(height - h - 2 * margin(columns), (rows - 1) * (h + 92))
  }
  return { left: (width - dx) / 2, top: (height - dy) / 2, dx, dy }
}

export function positions(layout: Layout): MapPosition[] {
  const { left, top, dx, dy } = bounds(layout)
  return layout.nodes.map(({ id, x, y }) => ({
    id,
    ...(layout.rows && { rows: layout.rows }),
    ...(layout.columns && { columns: layout.columns }),
    x: dx ? clamp((x - left) / dx, 0, 1) : 0.5,
    y: dy ? clamp((y - top) / dy, 0, 1) : 0.5,
  }))
}

const overlaps = (a: Point, b: Point, { w, h }: Layout) =>
  Math.abs(a.x - b.x) < w + 10 && Math.abs(a.y - b.y) < h + 30

export function arrangedLayout(base: Layout, saved: MapPosition[]): Layout {
  if (!saved.length) return base
  const result = restore(base, saved)
  if (result.arranged || !base.packed) return result
  // Compact rows can make the automatic board shorter than a user's
  // hand-arranged map. Try the original height before falling back to auto.
  const { height } = mapLayout(
    base.nodes.map((n) => n.id),
    base,
  )
  if (height <= base.height) return base
  const taller = restore({ ...base, height }, saved)
  return taller.arranged ? taller : base
}

function restore(base: Layout, saved: MapPosition[]): Layout {
  const room = roomForRows(base, saved[0].rows, saved[0].columns)
  const { left, top, dx, dy } = bounds(room, saved[0].flow)
  const stored = new Map(saved.map((p) => [p.id, p]))
  if (!base.nodes.some((n) => stored.has(n.id))) return base
  const nodes = base.nodes.map((n) => {
    const p = stored.get(n.id)
    return p ? { id: n.id, x: left + dx * p.x, y: top + dy * p.y } : n
  })
  // A narrower board or a new teammate may leave too little space. Keep
  // the saved arrangement intact and switch back to it once it fits again.
  for (let i = 1; i < nodes.length; i++)
    for (let j = 0; j < i; j++) if (overlaps(nodes[i], nodes[j], base)) return base
  return { ...room, nodes, arranged: true }
}

export function nudgeCard(layout: Layout, id: string, dx: number, dy: number, large: boolean) {
  const node = layout.nodes.find((n) => n.id === id)
  if (!node) return layout
  const step = large ? 48 : 12
  const next = moveCard(layout, id, { x: node.x + dx * step, y: node.y + dy * step })
  if (next !== layout || !large) return next
  // A full row can leave no room for a nudge. Shift and an arrow can
  // still perform the same swap as a pointer dropped on another card.
  const along = dx ? 'x' : 'y'
  const across = dx ? 'y' : 'x'
  const limit = dx ? layout.h : layout.w
  const distance = (n: Point) => (n[along] - node[along]) * (dx || dy)
  const peer = layout.nodes
    .filter((n) => distance(n) > 0 && Math.abs(n[across] - node[across]) < limit)
    .sort((a, b) => distance(a) - distance(b))[0]
  return peer ? moveCard(layout, id, peer) : layout
}

export function moveCard(layout: Layout, id: string, point: Point): Layout {
  const origin = layout.nodes.find((n) => n.id === id)
  if (!origin) return layout
  const { left, top, dx, dy } = bounds(layout)
  const x = clamp(point.x, left, left + dx)
  const y = clamp(point.y, top, top + dy)
  const { w, h } = layout
  const others = layout.nodes.filter((n) => n !== origin)
  // Dropping on another card swaps the two, even on a packed phone screen.
  const target = others.find((n) => Math.abs(n.x - x) < w / 2 && Math.abs(n.y - y) < h / 2)
  let next = target ?? { x, y }
  if (!target && others.some((n) => overlaps(n, next, layout))) {
    // At a partial collision slide alongside the neighbor. The old location
    // is always a safe fallback if no closer position is available.
    next = origin
    let closest = Math.hypot(origin.x - x, origin.y - y)
    const xs = [x],
      ys = [y]
    for (const n of others) {
      xs.push(n.x - w - 12, n.x + w + 12)
      ys.push(n.y - h - 42, n.y + h + 42)
    }
    for (const px of xs) {
      if (px < left || px > left + dx || Math.abs(px - x) >= closest) continue
      for (const py of ys) {
        if (py < top || py > top + dy) continue
        const distance = Math.hypot(px - x, py - y)
        if (distance >= closest || others.some((n) => overlaps(n, { x: px, y: py }, layout))) continue
        next = { x: px, y: py }
        closest = distance
      }
    }
  }
  if (next.x === origin.x && next.y === origin.y) return layout
  const nodes = layout.nodes.map((n) => {
    if (n === origin) return { id, x: next.x, y: next.y }
    if (n === target) return { id: n.id, x: origin.x, y: origin.y }
    return n
  })
  return { ...layout, nodes, arranged: true }
}
