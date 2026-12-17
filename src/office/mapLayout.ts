import { mapBadges } from './mapBadges'
import { arrangedPaths, type Route } from './mapPaths'
import type { Pair } from './connections'
import { clamp, type Point } from './layout'

type Size = { width: number; height: number }
type Node = Point & { id: string }

// Position never depends on message count or filter. Leave room between
// rows for the direction, relation and receipt, even on a phone.
export function mapLayout(ids: string[], size: Size, compactCards = false) {
  const n = ids.length
  const packed = compactCards && size.width >= 438
  const compact = packed || (size.width < 438 && n > 2)
  const width = Math.max(size.width, 300)
  const w = packed ? 176 : compact ? clamp((width - 36) / 2, 134, 186) : clamp(width * 0.25, 192, 226)
  const h = compact ? 130 : 150
  const hub = n === 5 || n === 3
  const margin = clamp(width * 0.12, 22, 126)
  const regular =
    n < 2 || (n === 2 && width - margin < w * 2 + 144)
      ? 1
      : n <= 5 || width < 793
        ? 2
        : Math.min(Math.floor(width / (w + 70)), 4)
  // Leave 12px along each edge and an aisle for a 38px label between
  // columns. A balanced last row avoids leaving a lone card on a wide board.
  const gapX = packed ? 46 : 22
  const capacity = Math.min(5, Math.floor((width + gapX - 24) / (w + gapX)))
  const cols = packed && n > 5 ? Math.ceil(n / Math.ceil(n / capacity)) : regular
  const rows = hub ? (n + 1) / 2 : Math.ceil(n / cols)
  const gap = n > 5 ? 62 : 48
  const min = rows * h + (rows - 1) * gap
  const height = Math.max(size.height, min + (n > 5 ? 98 : 28))
  const dy =
    rows === 1
      ? 0
      : Math.min(358, (height - h - (n > 5 ? 98 : clamp((height - min) * 0.55, 28, 210))) / (rows - 1))
  const dx = cols === 1 ? 0 : Math.min(645, (width - w - margin) / (cols - 1))
  const step = cols === 1 ? 0 : Math.max(dx, Math.min(w + gapX, (width - w - 18) / (cols - 1)))
  const nodes: Node[] = ids.map((id, i) => {
    if (hub && i === 0) return { id, x: width / 2, y: height / 2 - (n === 3 ? dy / 2 : 0) }
    const slot = hub ? i - 1 : i
    const row = hub ? (n === 3 || slot >= 2 ? rows - 1 : 0) : Math.floor(slot / cols)
    return {
      id,
      x: width / 2 + ((slot % cols) - (cols - 1) / 2) * step,
      y: height / 2 + (row - (rows - 1) / 2) * dy,
    }
  })
  return { width, height, w, h, compact, packed, nodes, step, dy, arranged: false }
}

type Layout = ReturnType<typeof mapLayout>

// The replay canvas has no grips or saved positions. Prefer normal cards
// and a full receipt label, including a stacked pair on tall phones. A short
// pane instead uses compact cards and reserves space for the one active edge.
export function replayPairLayout(ids: string[], size: Size, compact = false): Layout {
  // One row or two, with 28px of margins and a separate 70px lane for
  // the receipt and direction marker when the cards stack vertically.
  const regularHeight = size.width >= 600 ? 150 + 28 : 2 * 150 + 28 + 70
  if (ids.length !== 2 || size.height >= regularHeight) {
    const base = mapLayout(ids, size, compact)
    if (!base.step && !base.compact) base.w = clamp(base.width - 56, 192, 266)
    return base
  }
  const h = 130
  // Route over the pair if both compact cards and a 126px caption won't
  // fit across. In the shortest view keep a straight 64px icon lane.
  const margin = 18
  const above = size.width < 2 * 176 + margin + 126 && size.height >= h + 66
  const gutter = above ? 20 : 64
  const width = Math.max(size.width, 2 * 134 + margin + gutter)
  const height = Math.max(size.height, h + 18)
  const w = Math.min(176, (width - margin - gutter) / 2)
  const step = Math.min(width - w - margin, w + 260)
  const y = height / 2 + (above ? 24 : 0)
  const nodes = ids.map((id, i) => ({ id, x: width / 2 + (i - 0.5) * step, y }))
  return {
    width,
    height,
    w,
    h,
    compact: true,
    packed: true,
    nodes,
    step,
    dy: above ? h + 62 : 0,
    arranged: false,
  }
}

function path(a: Point, b: Point, { w, h, step, dy: pitch, width, nodes }: Layout) {
  const dx = Math.sign(b.x - a.x),
    dy = Math.sign(b.y - a.y)
  const x = (a.x + b.x) / 2,
    y = (a.y + b.y) / 2
  // Adjacent workers in a row have a horizontal route if the label fits.
  if (!dy && Math.abs(a.x - b.x) <= step + 1 && (nodes.length === 2 ? !pitch : step - w >= 144)) {
    return { d: `M${a.x + dx * (w / 2 + 3)} ${y} H${b.x - dx * (w / 2 + 5)}`, x, y }
  }
  if (!dy) {
    const side = a.y < h / 2 + 49 ? 1 : -1
    const lane = a.y + side * (h / 2 + Math.min(31, (pitch - h) / 2))
    const start = a.x + dx * w * 0.2,
      end = b.x - dx * w * 0.2
    return {
      d: `M${start} ${a.y + side * (h / 2 + 3)} Q${start} ${lane} ${start + dx * 24} ${lane} H${end - dx * 24} Q${end} ${lane} ${end} ${b.y + side * (h / 2 + 5)}`,
      x,
      y: lane,
    }
  }

  const startY = a.y + dy * (h / 2 + 3),
    endY = b.y - dy * (h / 2 + 5)
  const bend = Math.min(w / 2 - 42, w * 0.29, Math.abs(b.x - a.x) * 0.28)
  const startX = a.x + dx * bend,
    endX = b.x - dx * bend
  if (Math.abs(b.y - a.y) <= pitch + 1) {
    return { d: `M${startX} ${startY} C${startX} ${y} ${endX} ${y} ${endX} ${endY}`, x, y }
  }
  // A clear column can span several rows. Offset the ports away from
  // the lead in a compact, five-person diamond.
  const diamond = nodes.length === 5
  if (!dx && diamond) {
    const lane = x + Math.sign(x - width / 2) * clamp((w + 96 - step) / 2, 0, w / 2 - 42)
    return { d: `M${lane} ${startY} V${endY}`, x: lane, y }
  }
  // Route distant connections through the aisle beside the source.
  const side = dx || (a.x < width / 2 ? 1 : -1)
  const lane = diamond ? (a.x + width / 2) / 2 : a.x + (side * step) / 2
  const enter = a.y + (dy * pitch) / 2,
    leave = b.y - (dy * pitch) / 2
  const laneX = diamond && width < 3 * w + 85 ? (a.x < width / 2 ? 6 : width - 6) : lane
  return {
    d: `M${startX} ${startY} V${enter} H${laneX} V${leave} H${endX} V${endY}`,
    x: (laneX + endX) / 2,
    y: leave,
    anchors: [
      { x: (laneX + startX) / 2, y: enter },
      { x: laneX, y },
      { x: laneX, y: leave },
      { x: laneX, y: (enter + y) / 2 },
      { x: laneX, y: (leave + y) / 2 },
    ],
  }
}

export function mapRoutes(pairs: Pair[], layout: Layout) {
  const nodes = new Map(layout.nodes.map((n) => [n.id, n]))
  const routeFor = layout.arranged ? arrangedPaths(layout) : path
  const routes: Route[] = pairs.map(({ links: [first] }) =>
    routeFor(nodes.get(first.a)!, nodes.get(first.b)!, layout),
  )
  const badges = mapBadges(routes, layout)
  return pairs.map((pair, i) => ({
    ...pair,
    route: routes[i],
    badge: badges[i],
    source: nodes.get(pair.links[0].a)!,
    target: nodes.get(pair.links[0].b)!,
  }))
}
