import type { Pair } from './connections'

export type Point = { x: number; y: number }
type Size = { width: number; height: number }
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(n, min))

// Size the furniture separately from the type. Text and controls stay readable
// when fitting more rows than would otherwise fit on a phone.
export function fittedRoom(size: Size, count: number, both: boolean) {
  const top = Math.min(180, size.height * 0.18)
  // Give small teams wider task labels if the phone can fit the extra row.
  const portrait = count <= 6 && size.width < 585 && (size.height - top - 68) / Math.ceil(count / 2) >= 142
  const cols = Math.min(count, portrait ? 2 : clamp(Math.floor(size.width / 210), 3, 5))
  const rows = Math.ceil(count / cols)
  const pitchX = size.width / cols
  const pitchY = Math.max(108, (size.height - top - 68) / rows)
  const w = Math.min(198, Math.max(66, pitchX - 44))
  const narrow = w < 156
  const h = Math.min(193, pitchY - 43)
  const detail = !narrow || h >= 98
  const tag = narrow ? (detail ? 60 : 44) : both ? 72 : 55
  const deskWidth = Math.min(169, w - 4, Math.max(33, ((h - tag - 4) * 72) / 52))
  return {
    w,
    h: tag + 4 + (deskWidth * 52) / 72,
    narrow,
    detail,
    deskWidth,
    tag,
    space: { width: size.width, height: Math.ceil(top + rows * pitchY + 68) },
    position(i: number) {
      const point = (column: number, row: number) => ({
        x: (column + 0.5) * pitchX,
        y: top + (row + 0.5) * pitchY,
      })
      if (portrait && (count === 3 || count === 5)) {
        if (!i) return point(0.5, count === 5 ? 1 : 0)
        return point((i - 1) % 2, i > count - 3 ? rows - 1 : 0)
      }
      return point(i % cols, Math.floor(i / cols))
    },
  }
}

function path(a: Point, b: Point, w: number, h: number, desks: Point[], size: Size) {
  const x = b.x - a.x,
    y = b.y - a.y
  const dx = Math.sign(x),
    dy = Math.sign(y)
  const midX = (a.x + b.x) / 2,
    midY = (a.y + b.y) / 2
  // Long straight lines would run through another desk. Move to the
  // adjacent aisle and curve back to the destination.
  if (Math.abs(x) < w * 0.76) {
    const ay = a.y + dy * (h / 2 - 2),
      by = b.y - dy * (h / 2 - 3)
    const obstacle = desks.some(
      (c) => Math.abs(c.x - midX) < w / 2 && Math.abs(c.y - midY) < Math.abs(y) / 2 - 4,
    )
    if (obstacle) {
      const lane = midX + (midX > size.width / 2 ? -1 : 1) * (w / 2 + 22)
      return {
        d: `M${a.x} ${ay} V${ay + dy * 16} H${lane} V${by - dy * 16} H${b.x} V${by}`,
        x: lane,
        y: midY,
        vertical: true,
      }
    }
    return {
      d: `M${a.x} ${ay} C${a.x} ${midY} ${b.x} ${midY} ${b.x} ${by}`,
      x: midX,
      y: midY,
      vertical: true,
    }
  }
  const ax = a.x + dx * w * 0.32,
    bx = b.x - dx * w * 0.32,
    ay = a.y - h * 0.055,
    by = b.y - h * 0.055
  const mid = (ay + by) / 2
  if (Math.abs(y) < 25) {
    const obstacle = desks.some(
      (c) => Math.abs(c.y - mid) < h / 2 && Math.abs(c.x - midX) < Math.abs(x) / 2 - 4,
    )
    if (obstacle) {
      const lane = midY - h / 2 - 21.5
      return {
        d: `M${a.x} ${a.y - h / 2} V${lane} H${b.x} V${b.y - h / 2}`,
        x: midX,
        y: lane,
        vertical: false,
      }
    }
    return { d: `M ${ax} ${ay} L ${bx} ${by}`, x: midX, y: mid, vertical: false }
  }
  const r = Math.min(24, Math.abs(ax - bx) * 0.4, Math.abs(ay - by) * 0.45)
  const blocked = desks.some(
    (c) => Math.abs(c.x - midX) < w / 2 && Math.abs(c.y - mid) < Math.abs(y) / 2 + h / 2,
  )
  const lane = blocked && Math.abs(bx - ax) > w + 44 ? midX + dx * (w / 2 + 22) : midX
  const d = `M${ax} ${ay} H${lane - r * dx} Q${lane} ${ay} ${lane} ${ay + dy * r} V${by - dy * r} Q${lane} ${by} ${lane + r * dx} ${by} H${bx}`
  return { x: lane, y: mid, d, vertical: true }
}

export function routeLayout(pairs: Pair[], coords: Map<string, Point>, w: number, h: number, space: Size) {
  const desks = Array.from(coords.values())
  const reserved: Point[] = []
  function available(x: number, y: number) {
    return (
      x >= 18 &&
      y >= 20 &&
      x <= space.width - 20 &&
      y <= space.height - 68 &&
      !desks.some((c) => Math.abs(c.x - x) < w / 2 + 20 && Math.abs(c.y - y) < h / 2 + 20) &&
      !reserved.some((c) => Math.hypot(c.x - x, c.y - y) < 40)
    )
  }
  return pairs.map(({ key, links }) => {
    const [first] = links
    const route = path(coords.get(first.a)!, coords.get(first.b)!, w, h, desks, space)
    // Try along the path first. If an aisle is full, keep a short leader
    // to the closest free badge. All routes remain in the connection list.
    let badge: Point | undefined
    for (const vertical of [route.vertical, !route.vertical]) {
      for (let d = 0; d <= 120 && !badge; d += 2) {
        for (const delta of [d, -d]) {
          const x = route.x + (vertical ? 0 : delta),
            y = route.y + (vertical ? delta : 0)
          if (available(x, y)) {
            badge = { x, y }
            break
          }
        }
      }
    }
    if (badge) reserved.push(badge)
    return { key, links, route, badge }
  })
}
