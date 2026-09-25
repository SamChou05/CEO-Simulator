import type { Pair } from './connections'

export type Point = { x: number; y: number }
type Size = { width: number; height: number }
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(n, min))

// Size the furniture separately from the type. Text and controls stay readable
// when fitting more rows than would otherwise fit on a phone.
export function fittedRoom(size: Size, count: number, both: boolean) {
  const wall = Math.min(180, size.height * 0.18)
  // Give small teams wider task labels if the phone can fit the extra row.
  const portrait = count <= 6 && size.width < 585 && (size.height - wall - 68) / Math.ceil(count / 2) >= 142
  const cols = Math.min(count, portrait ? 2 : clamp(Math.floor(size.width / 210), 3, 5))
  const rows = Math.ceil(count / cols)
  const pitchX = size.width / cols
  const pitchY = Math.max(108, (size.height - wall - 68) / rows)
  const w = Math.min(198, Math.max(66, pitchX - 44))
  const narrow = w < 156
  const h = Math.min(193, pitchY - 43)
  const detail = !narrow || h >= 98
  const tag = narrow ? (detail ? 60 : 44) : both ? 72 : 55
  const deskWidth = Math.min(169, w - 4, Math.max(33, ((h - tag - 4) * 72) / 52))
  const height = tag + 4 + (deskWidth * 52) / 72
  // Spend unused wall space before scrolling a row behind the toolbar.
  const lastEdge = (rows - 0.5) * pitchY + height / 2
  const top = clamp(size.height - lastEdge - 68, 0, wall)
  return {
    w,
    h: height,
    narrow,
    detail,
    deskWidth,
    tag,
    space: { width: size.width, height: Math.max(size.height, Math.ceil(lastEdge + 68)) },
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

type DeskOptions = {
  size: Size
  space: Size
  scale: number
  fitting: boolean
  both: boolean
  position: (index: number, count: number) => Point
  drag?: { id: string; pos: Point } | null
}

// Fit reserves the whole clickable station, including the label. On narrow
// desks the mission mark and review button extend 3px to either side and
// up to 5px above it. Keep the same bottom aisle as the fitted grid.
export function deskLayout(
  workers: readonly { id: string; pos?: Point }[],
  { size, space, scale, fitting, both, position, drag }: DeskOptions,
) {
  const count = workers.length
  const dense = count > 6 || space.width > size.width || space.height > size.height
  const grid = fitting && count && dense ? fittedRoom(size, count, both) : undefined

  function place(compact: typeof grid, useSaved: boolean) {
    const stage = compact?.space ?? space
    const w = compact?.w ?? 198 * scale
    const h = compact?.h ?? (both ? 215 : 194) * scale
    const halfWidth = w / 2 + (compact?.narrow ? 3 : 0)
    const above = fitting ? 5 : 0
    const toPixels = ({ x, y }: Point) => ({
      x: clamp((stage.width * x) / 100, halfWidth, stage.width - halfWidth),
      y: clamp((stage.height * y) / 100, h / 2 + above, stage.height - h / 2 - (fitting ? 68 : 0)),
    })
    const coords = new Map<string, Point>()
    const saved: Point[] = []
    for (const [index, worker] of workers.entries()) {
      const custom = useSaved && worker.pos
      const center = compact && !custom ? compact.position(index) : toPixels(custom || position(index, count))
      coords.set(worker.id, center)
      if (custom && fitting) saved.push(center)
    }
    const overlap = saved.some((a) => {
      for (const b of coords.values()) {
        if (a !== b && Math.abs(a.x - b.x) < 2 * halfWidth && Math.abs(a.y - b.y) < h + above) return true
      }
      return false
    })
    return { compact, stage, w, h, coords, overlap, toPixels }
  }

  let layout = place(grid, true)
  if (layout.overlap) layout = place(grid ?? fittedRoom(size, count, both), false)
  const { compact, stage, w, h, coords } = layout
  // Keep the rest of the room stable while a drag crosses another desk.
  if (drag && coords.has(drag.id)) coords.set(drag.id, layout.toPixels(drag.pos))
  return { compact, stage, w, h, coords }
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
  const paths = pairs.map(({ key, links }) => {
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
    return { key, links, route, badge, caption: undefined as string | undefined }
  })
  // Reserve every clickable connection before spending spare room on text.
  // In a narrow horizontal aisle a short vertical leader can carry a receipt
  // above the two desks. Crowded routes keep their compact status icons.
  const dense = paths.length > 6
  const labels: { x: number; y: number; half: number }[] = []
  for (const path of paths) {
    const {
      badge,
      links: [first],
      route,
    } = path
    const receipt = first.receipt
    if (!badge || !receipt || (paths.length > 1 && receipt.state === 'acted')) continue
    if (dense && !first.queuePaused && receipt.state !== 'reply' && receipt.state !== 'failed') continue
    const a = coords.get(first.a)!,
      b = coords.get(first.b)!
    const dx = b.x - a.x,
      dy = b.y - a.y
    const arrow = Math.abs(dy) < 25 ? (dx > 0 ? '→' : '←') : Math.abs(dx) < 25 ? (dy > 0 ? '↓' : '↑') : ''
    const caption = (first.queuePaused ? 'Queue paused' : receipt.text) + (arrow && ' ' + arrow)
    // The chip uses 36px for icon, gap and padding, plus 11px Inter text.
    const half = 26 + Math.ceil(caption.length * 3.5)
    const x = badge.x
    if (x < half || x > space.width - half) continue
    const rise = !dense && !route.vertical && badge.y === route.y && badge.x === route.x ? h / 2 + 22 : 0
    for (const y of rise ? [badge.y, badge.y - rise] : [badge.y]) {
      if (y < 24 || desks.some((c) => Math.abs(c.x - x) < w / 2 + half && Math.abs(c.y - y) < h / 2 + 23))
        continue
      if (
        reserved.some(
          (c) => c !== badge && Math.abs(c.x - x) < half + 20 && c.y > y - 40 && c.y < badge.y + 40,
        )
      )
        continue
      if (labels.some((c) => Math.abs(c.x - x) < half + c.half && Math.abs(c.y - y) < 40)) continue
      path.caption = caption
      path.badge = { x, y }
      labels.push({ x, y, half })
      break
    }
  }
  return paths
}
