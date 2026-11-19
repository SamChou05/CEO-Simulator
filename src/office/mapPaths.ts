import { clamp, type Point } from './layout'
import type { mapLayout } from './mapLayout'

type Board = ReturnType<typeof mapLayout>
type Box = { left: number; right: number; top: number; bottom: number }
export type Route = Point & { d: string; anchors?: Point[] }

// Keep the buffers disjoint even at the minimum drag spacing (10px across,
// 30px down). The extra space above a card protects both corner controls.
function cardBoxes(layout: Board) {
  const { w, h } = layout
  return layout.nodes.map((node) => ({
    node,
    left: node.x - w / 2 - 5,
    right: node.x + w / 2 + 5,
    top: node.y - h / 2 - 13,
    bottom: node.y + h / 2 + 8,
  }))
}

// Merge just the occupied intervals surrounding the preferred coordinate.
// Boxes are ordered once per board. A lane is always available at the edge.
function aisle(boxes: Box[], center: number) {
  let left = -Infinity,
    right = -Infinity
  for (const box of boxes) {
    if (box.left >= right) {
      if (box.left >= center) break
      left = box.left
    }
    right = Math.max(right, box.right)
  }
  // Avoid flipping the entire route on subpixel rounding of a centered card.
  return center >= right ? center : center - left < right - center + 0.5 ? left : right
}

// A card may also sit across the short leg between a port and the aisle.
// Walk the nearer edge of its buffer. These turns cannot enter another box.
function join(boxes: Box[], y: number, start: number, end: number) {
  const points = [{ x: Math.min(start, end), y }]
  for (const box of boxes) {
    if (
      box.top >= y ||
      box.bottom <= y ||
      box.left < Math.min(start, end) ||
      box.right > Math.max(start, end)
    )
      continue
    const edge = y - box.top < box.bottom - y ? box.top : box.bottom
    points.push({ x: box.left, y }, { x: box.left, y: edge }, { x: box.right, y: edge }, { x: box.right, y })
  }
  points.push({ x: Math.max(start, end), y })
  return start < end ? points : points.reverse()
}

function detour(
  boxes: Box[],
  a: Point,
  b: Point,
  from: number,
  start: number,
  to: number,
  end: number,
  horizontal: boolean,
  mid: number,
): Route {
  const lane = aisle(boxes, (from + to) / 2)
  const points = [...join(boxes, start, from, lane), ...join(boxes, end, lane, to)]
  const center = { x: lane, y: mid }
  // In a narrow column the middle of the aisle may have no room for a
  // badge. Also offer points on the way into and out of the aisle.
  const anchors = points.map(({ x, y }) => (horizontal ? { x: y, y: x } : { x, y }))
  // A long straight section can provide another clear attachment point
  // without extending a leader across a neighboring card or badge.
  const along = (fraction: number) => {
    const value = start + fraction * (end - start)
    return horizontal ? { x: value, y: lane } : { x: lane, y: value }
  }
  return {
    d: [a, ...anchors, b].map(({ x, y }, i) => (i ? 'L' : 'M') + x + ' ' + y).join(' '),
    ...(horizontal ? { x: center.y, y: center.x } : center),
    anchors: [...anchors, along(0.25), along(0.75)],
  }
}

// Reuse the same vertical routing logic for rows by transposing the boxes.
export function arrangedPaths(layout: Board) {
  const { w, h } = layout
  const byX = cardBoxes(layout).sort((a, b) => a.left - b.left)
  const byY = byX
    .map(({ left, right, top, bottom }) => ({ left: top, right: bottom, top: left, bottom: right }))
    .sort((a, b) => a.left - b.left)
  return (a: Point, b: Point): Route => {
    const rowGap = Math.abs(b.y - a.y) - h
    // In a Flow cycle, keep the return path off the horizontal ports
    // used by each adjacent pair. Prefer the lane below their cards.
    const acrossRow =
      'columns' in layout &&
      a.y === b.y &&
      byX.some(({ node }) => node.y === a.y && node.x > Math.min(a.x, b.x) && node.x < Math.max(a.x, b.x))
    // On compact boards a short horizontal arrow can be only a few
    // pixels long. Go over or under the pair if a clear row is available.
    if (acrossRow || (rowGap < 0 && Math.abs(b.x - a.x) - w < 48)) {
      const offset = (Math.sign(b.x - a.x) * w) / 6
      const x1 = a.x + offset,
        x2 = b.x - offset
      for (const side of acrossRow ? [1, -1] : [-1, 1]) {
        const lane = side < 0 ? Math.min(a.y, b.y) - h / 2 - 30 : Math.max(a.y, b.y) + h / 2 + 20
        const y1 = a.y + side * (h / 2 + 3),
          y2 = b.y + side * (h / 2 + 4)
        if (lane < 18 || lane > layout.height - 18) continue
        if (
          byX.some(
            (box) =>
              box.node !== a &&
              box.node !== b &&
              // The two bends stay within the endpoint cards' widths.
              // A middle card on that row meets only the clear lane.
              !(acrossRow && box.node.y === a.y) &&
              box.left < Math.max(x1, x2) &&
              box.right > Math.min(x1, x2) &&
              box.top < Math.max(lane, y1, y2) &&
              box.bottom > Math.min(lane, y1, y2),
          )
        )
          continue
        return {
          d: `M${x1} ${y1} C${x1} ${lane} ${x1} ${lane} ${x1 + offset} ${lane} L${x2 - offset} ${lane} C${x2} ${lane} ${x2} ${lane} ${x2} ${y2}`,
          x: (x1 + x2) / 2,
          y: lane,
        }
      }
    }
    const horizontal = rowGap < 22 || Math.abs(b.x - a.x) - w > rowGap
    const along = horizontal ? 'x' : 'y',
      across = horizontal ? 'y' : 'x'
    const extent = (horizontal ? w : h) / 2
    const limit = (horizontal ? h : w) / 6
    const sign = Math.sign(b[along] - a[along])
    const mid = (a[along] + b[along]) / 2
    const inset = clamp((b[across] - a[across]) / 4, -limit, limit)
    const from = a[across] + inset,
      to = b[across] - inset
    const port = (u: number, v: number) => (horizontal ? { x: u, y: v } : { x: v, y: u })
    const first = port(a[along] + sign * (extent + 3), from)
    const last = port(b[along] - sign * (extent + 4), to)
    const start = a[along] + sign * (extent + (horizontal ? 5 : sign > 0 ? 8 : 13))
    const end = b[along] - sign * (extent + (horizontal ? 5 : sign > 0 ? 13 : 8))
    const boxes = (horizontal ? byY : byX).filter(
      (box) => box.top < Math.max(start, end) && box.bottom > Math.min(start, end),
    )
    // Both controls of the direct curve lie in the rectangle spanning its
    // ports. A clear rectangle gives us a smooth path at no extra turns.
    if (boxes.some((box) => box.left < Math.max(from, to) && box.right > Math.min(from, to))) {
      return detour(boxes, first, last, from, start, to, end, horizontal, mid)
    }
    const p = port(mid, from),
      q = port(mid, to)
    const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    // In a short diagonal gap the curve could pass under a top handle.
    // Finish the horizontal crossing before approaching the card.
    if (!horizontal && rowGap < 50) {
      const lane = (start + end) / 2
      return {
        d: `M${first.x} ${first.y} L${from} ${lane} L${to} ${lane} L${last.x} ${last.y}`,
        x: center.x,
        y: lane,
      }
    }
    return { d: `M${first.x} ${first.y} C${p.x} ${p.y} ${q.x} ${q.y} ${last.x} ${last.y}`, ...center }
  }
}
