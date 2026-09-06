import type { Pair } from './connections'
import { clamp, type Point } from './layout'

type Size = { width: number; height: number }
type Node = Point & { id: string }

// Position never depends on message count or filter. Leave room between
// rows for the direction, relation and receipt, even on a phone.
export function mapLayout(ids: string[], size: Size) {
  const n = ids.length
  const compact = size.width < 438 && n > 2
  const width = Math.max(size.width, 300)
  const w = compact ? clamp((width - 36) / 2, 134, 186) : clamp(width * 0.25, 192, 226)
  const h = compact ? 130 : 150
  const hub = n === 5 || n === 3
  const margin = clamp(width * 0.12, 22, 126)
  const cols =
    n < 2 || (n === 2 && width - margin < w * 2 + 144)
      ? 1
      : n <= 5 || width < 793
        ? 2
        : Math.min(Math.floor(width / (w + 70)), 4)
  const rows = hub ? (n + 1) / 2 : Math.ceil(n / cols)
  const gap = n > 5 ? 62 : 48
  const min = rows * h + (rows - 1) * gap
  const height = Math.max(size.height, min + (n > 5 ? 98 : 28))
  const dy =
    rows === 1
      ? 0
      : Math.min(358, (height - h - (n > 5 ? 98 : clamp((height - min) * 0.55, 28, 210))) / (rows - 1))
  const dx = cols === 1 ? 0 : Math.min(645, (width - w - margin) / (cols - 1))
  const step = cols === 1 ? 0 : Math.max(dx, Math.min(w + 22, (width - w - 18) / (cols - 1)))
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
  return { width, height, w, h, compact, nodes, step, dy }
}

type Layout = ReturnType<typeof mapLayout>

function path(a: Point, b: Point, { w, h, step, dy: pitch, width, nodes }: Layout) {
  const dx = Math.sign(b.x - a.x),
    dy = Math.sign(b.y - a.y)
  const x = (a.x + b.x) / 2,
    y = (a.y + b.y) / 2
  // Adjacent workers in a row have a horizontal route if the label fits.
  if (!dy && Math.abs(a.x - b.x) <= step + 1 && step - w >= 144) {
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
  const bend = Math.min(w * 0.29, Math.abs(b.x - a.x) * 0.28)
  const startX = a.x + dx * bend,
    endX = b.x - dx * bend
  if (Math.abs(b.y - a.y) <= pitch + 1) {
    return { d: `M${startX} ${startY} C${startX} ${y} ${endX} ${y} ${endX} ${endY}`, x, y }
  }
  // A clear column can span several rows. Offset the ports away from
  // the lead in a compact, five-person diamond.
  const diamond = nodes.length === 5
  if (!dx && diamond) {
    const lane = x + Math.sign(x - width / 2) * Math.max(0, (w + 96 - step) / 2)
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
  }
}

export function mapRoutes(pairs: Pair[], layout: Layout) {
  const nodes = new Map(layout.nodes.map((n) => [n.id, n]))
  const reserved: (Point & { half: number })[] = []
  return pairs.map((pair) => {
    const [first] = pair.links
    const route = path(nodes.get(first.a)!, nodes.get(first.b)!, layout)
    // A dense graph can have more links than available label positions.
    // Prefer an icon to covering a card. The inspector always lists all.
    function badge() {
      const narrow = !layout.compact && layout.width >= 600 ? 71 : 63
      const vertical = layout.nodes.length === 5 && nodes.get(first.a)?.x === nodes.get(first.b)?.x
      for (const half of vertical ? [narrow, 45, 19] : [narrow, 19]) {
        for (const offset of [0, -38, 38, -76, 76]) {
          const gap =
            layout.nodes.length === 5 && !vertical
              ? Math.max(0, half + 3 - Math.abs(route.x - layout.width / 2))
              : 0
          const x = route.x + Math.sign(route.x - layout.width / 2) * gap + offset,
            y = route.y
          if (x < half || x > layout.width - half || y < 18 || y > layout.height - 18) continue
          if (
            layout.nodes.some(
              (n) => Math.abs(n.x - x) < layout.w / 2 + half && Math.abs(n.y - y) < layout.h / 2 + 19,
            )
          )
            continue
          if (reserved.some((b) => Math.abs(b.x - x) < half + b.half && Math.abs(b.y - y) < 36)) continue
          const spot = { x, y, half }
          reserved.push(spot)
          return spot
        }
      }
    }
    return { ...pair, route, badge: badge() }
  })
}
