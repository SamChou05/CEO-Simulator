import type { Point } from './layout'
import type { mapLayout } from './mapLayout'
import type { Route } from './mapPaths'

type Badge = Point & { half: number }
type Board = ReturnType<typeof mapLayout>

function offsets(ys: number[]) {
  return ys.flatMap((y) => [0, -38, 38, -76, 76].map((x) => ({ x, y })))
}
const captionSpots = offsets([0, -5, -18, 18])
const iconSpots = offsets([0, -5, -18, 18, -38, 38, -76, 76, -112, 112])
const iconHalf = 19
// In a crowded aisle a label farther than one target width away looks
// attached to a different line. Try another point on the same route.
const nearby = iconSpots.filter(({ x, y }) => Math.hypot(x, y) <= 2 * iconHalf)

export function mapBadges(routes: Route[], board: Board) {
  const { width, height, w, h, nodes } = board
  const wide = width >= 600 ? 71 : 63
  const dense = routes.length > Math.max(nodes.length, 6)

  // The map grows vertically with the team. Check only nearby rows, even
  // when a line spans many screens and most of the board is already full.
  const rows = new Map<number, Point[]>()
  const taken = new Map<number, Badge[]>()
  function reserve<T>(index: Map<number, T[]>, item: T, top: number, bottom: number) {
    for (let i = Math.floor(top / 36); i <= Math.floor(bottom / 36); i++) {
      const row = index.get(i)
      if (row) row.push(item)
      else index.set(i, [item])
    }
  }
  for (const node of nodes) reserve(rows, node, node.y - h / 2 - 130, node.y + h / 2 + 130)

  function free(x: number, y: number, half: number, anchor: Point, self?: Badge) {
    if (x < half || x > width - half || y < 18 || y > height - 18) return false
    const row = Math.floor(y / 36)
    for (const b of taken.get(row) ?? []) {
      if (b !== self && Math.abs(b.x - x) < half + b.half && Math.abs(b.y - y) < 36) return false
    }
    for (const n of rows.get(row) ?? []) {
      // Keep both the badge and its short leader clear of cards and grips.
      if (Math.abs(n.x - x) < w / 2 + half && Math.abs(n.y - y) < h / 2 + 17) return false
      if (Math.abs(y - n.y + h / 2 - 1) < 29 && Math.abs(Math.abs(x - n.x) - (w / 2 - 22)) < half + 14)
        return false
      if (
        Math.min(x, anchor.x) < n.x + w / 2 &&
        Math.max(x, anchor.x) > n.x - w / 2 &&
        Math.min(y, anchor.y) < n.y + h / 2 &&
        Math.max(y, anchor.y) > n.y - h / 2 - 12
      )
        return false
    }
    return true
  }

  // Many routes share an aisle or endpoint. Once every candidate around
  // that point has failed, adding more badges can only leave less room.
  // Keep this cache local to one board pass and compare exact coordinates.
  const exhausted = new Map<number, Set<number>>()
  // A single horizontal pair can fit a caption between the cards but
  // still cover its direction marker. Leave 18px at each end for arrows.
  const aisle = !board.arranged && nodes.length === 2 && !board.dy ? board.step - w : Infinity
  const sizes = dense ? [iconHalf] : [...[wide, 45].filter((half) => half * 2 + 36 <= aisle), iconHalf]
  function place(route: Route) {
    // Prefer a nearby icon to a full label on the other side of a card.
    for (const anchor of [route, ...(route.anchors ?? [])]) {
      const blocked = exhausted.get(anchor.x)
      if (blocked?.has(anchor.y)) continue
      for (const half of sizes) {
        const offset = anchor.x - width / 2
        const center =
          nodes.length === 5 && !board.arranged && !dense
            ? anchor.x + Math.sign(offset) * Math.max(0, half + 3 - Math.abs(offset))
            : anchor.x
        const candidates = dense ? nearby : half === iconHalf ? iconSpots : captionSpots
        for (const delta of candidates) {
          const x = center + delta.x,
            y = anchor.y + delta.y
          if (!free(x, y, half, anchor)) continue
          const spot = { x, y, half }
          reserve(taken, spot, spot.y - 36, spot.y + 36)
          route.x = anchor.x
          route.y = anchor.y
          return spot
        }
      }
      if (blocked) blocked.add(anchor.y)
      else exhausted.set(anchor.x, new Set([anchor.y]))
    }
  }

  // When pairs outnumber agents, reserve the clickable targets first.
  // Only spend space on captions once every connection has had a turn.
  const result = routes.map(place)
  if (dense)
    result.forEach((badge, i) => {
      if (!badge) return
      if (free(badge.x, badge.y, wide, routes[i], badge)) badge.half = wide
      else if (free(badge.x, badge.y, 45, routes[i], badge)) badge.half = 45
    })
  return result
}
