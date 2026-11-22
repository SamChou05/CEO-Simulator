import { descendants, layers, type Step } from './plan'

export const card = { w: 206, h: 116 }
export const margin = 48
export type Point = { x: number; y: number }
export type Positions = Map<string, Point>
export type Layout = { vertical: boolean; pins: Positions }

export function readLayout(key: string): Layout {
  const pins: Positions = new Map()
  try {
    const { vertical, nodes } = JSON.parse(localStorage.getItem(key) || '{}')
    if (Array.isArray(nodes) && nodes.length <= 50) {
      for (const [id, x, y] of nodes) {
        if (typeof id === 'string' && [x, y].every((n) => Number.isInteger(n) && n >= margin && n <= 24000))
          pins.set(id, { x, y })
      }
    }
    return { vertical: vertical === true, pins }
  } catch {
    return { vertical: false, pins: new Map() }
  }
}

export function saveLayout(key: string, { vertical, pins }: Layout, steps: Step[]) {
  const nodes = steps.flatMap(({ id }) => {
    const pos = pins.get(id)
    return pos ? [[id, pos.x, pos.y]] : []
  })
  try {
    localStorage.setItem(key, JSON.stringify({ vertical, nodes }))
    return true
  } catch {
    return false
  }
}

export function snapped(pos: Point) {
  const snap = (n: number) => Math.max(margin, Math.min(16000, Math.round(n / 8) * 8))
  return { x: snap(pos.x), y: snap(pos.y) }
}

export function overlaps(points: Positions, id: string, pt: Point) {
  for (const [other, p] of points)
    if (other !== id && Math.abs(p.x - pt.x) < card.w + 28 && Math.abs(p.y - pt.y) < card.h + 24) return true
  return false
}

export function arrange(steps: Step[], { vertical, pins }: Layout) {
  const columns = layers(steps) || [steps]
  const widest = Math.max(...columns.map((c) => c.length))
  const points: Positions = new Map()
  for (const s of steps) {
    const pt = pins.get(s.id)
    if (pt && !overlaps(points, s.id, pt)) points.set(s.id, pt)
  }
  columns.forEach((nodes, i) =>
    nodes.forEach((node, j) => {
      if (points.has(node.id)) return
      const offset = j + (widest - nodes.length) / 2
      const p = vertical
        ? { x: margin + offset * (card.w + 56), y: margin + i * (card.h + 72) }
        : { x: margin + i * (card.w + 76), y: margin + offset * (card.h + 56) }
      while (overlaps(points, node.id, p)) {
        if (vertical) p.x += card.w + 56
        else p.y += card.h + 56
      }
      points.set(node.id, p)
    }),
  )
  return points
}

export function port(p: Point, out: boolean, vertical: boolean) {
  return vertical
    ? { x: p.x + card.w / 2, y: p.y + (out ? card.h : 0) }
    : { x: p.x + (out ? card.w : 0), y: p.y + card.h / 2 }
}

// Keep long edges out of intervening stages. Use the same geometry rotated for a vertical layout.
export function route(a: Point, b: Point, vertical: boolean, detour: number, curved = true) {
  const xy = (u: number, v: number) => (vertical ? v + ' ' + u : u + ' ' + v)
  const [x, y, t, s] = vertical ? [a.y, a.x, b.y, b.x] : [a.x, a.y, b.x, b.y]
  const dx = t - x
  const start = 'M' + xy(x, y)
  if (dx > 0 && dx <= 120) {
    if (!curved) {
      const mid = x + dx / 2
      const r = Math.min(10, Math.abs(s - y) / 2, dx / 4)
      const turn = Math.sign(s - y) * r
      return (
        start +
        ' L' +
        xy(mid - r, y) +
        ' Q' +
        xy(mid, y) +
        ' ' +
        xy(mid, y + turn) +
        ' L' +
        xy(mid, s - turn) +
        ' Q' +
        xy(mid, s) +
        ' ' +
        xy(mid + r, s) +
        ' L' +
        xy(t, s)
      )
    }
    const mid = x + dx * 0.55
    return start + ' C' + xy(mid, y) + ' ' + xy(t - dx * 0.55, s) + ' ' + xy(t, s)
  }
  // Travel in the clear outer lane on a backwards or skip connection.
  const dir = dx > 0 ? 1 : -1
  const pad = dx >= 28 ? 12 : 18
  const r = Math.min(7, Math.abs(dx - 2 * pad) / 2)
  const u = x + pad,
    v = t - pad,
    h = detour
  return (
    start +
    ' L' +
    xy(u - 7, y) +
    ' Q' +
    xy(u, y) +
    ' ' +
    xy(u, y - 7) +
    ' L' +
    xy(u, h + r) +
    ' Q' +
    xy(u, h) +
    ' ' +
    xy(u + r * dir, h) +
    ' L' +
    xy(v - r * dir, h) +
    ' Q' +
    xy(v, h) +
    ' ' +
    xy(v, h + r) +
    ' L' +
    xy(v, s - 7) +
    ' Q' +
    xy(v, s) +
    ' ' +
    xy(v + 7, s) +
    ' L' +
    xy(t, s)
  )
}

export function edgeIssue(steps: Step[], from: string, to: string) {
  const target = steps.find((s) => s.id === to)
  if (!target || !steps.some((s) => s.id === from)) return 'A stage changed. Choose both stages again.'
  if (from === to) return 'Choose another stage.'
  if (target.deps.includes(from)) return 'Already connected. Select the line to change this handoff.'
  if (descendants(steps, to).has(from)) return 'That handoff would create a cycle.'
}

export function linkSteps(steps: Step[], from: string, to: string, mode: 'result' | 'code' | 'remove') {
  return steps.map((s) => {
    if (s.id !== to) return s
    const deps =
      mode === 'remove'
        ? s.deps.filter((id) => id !== from)
        : s.deps.includes(from)
          ? s.deps
          : [...s.deps, from]
    const codeDeps = s.codeDeps.filter((id) => id !== from)
    if (mode === 'code') codeDeps.push(from)
    return { ...s, deps, codeDeps }
  })
}
