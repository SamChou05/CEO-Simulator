import { clamp, type Point } from './layout'

// The outer frame has the scaled dimensions. Compensate on smaller maps
// until a larger handle would obscure the card's other controls.
export function sizePorts(svg: SVGSVGElement | null) {
  const stage = svg?.parentElement
  const frame = stage?.parentElement
  if (!stage || !frame) return
  function size() {
    if (!stage) return
    const width = stage.getBoundingClientRect().width
    if (width) stage.style.setProperty('--wire-size', String(clamp(stage.offsetWidth / width, 1, 2.2)))
  }
  size()
  const observer = new ResizeObserver(size)
  observer.observe(frame)
  observer.observe(stage)
  return () => observer.disconnect()
}

// Test visible cards first. Only a deliberate drag can snap across empty
// canvas. Measure the extra reach in screen pixels, even on a fitted map.
export function dropTarget(view: HTMLElement | null, at: Point, from?: string) {
  const hit = document.elementFromPoint(at.x, at.y)
  if (!view || !hit || !view.contains(hit)) return
  const direct = hit.closest<HTMLElement>('.team-map-node')
  if (direct) {
    const id = direct.dataset.worker
    if (id !== from && direct.querySelector('.map-connect-port')) return id
    return
  }
  if (!from) return
  const bounds = view.getBoundingClientRect()
  let best = Infinity
  let recipient: string | undefined
  for (const port of view.querySelectorAll<HTMLElement>('.map-connect-port')) {
    const node = port.parentElement
    if (!node || node.dataset.worker === from) continue
    const card = node.getBoundingClientRect()
    if (
      card.right <= bounds.left ||
      card.left >= bounds.right ||
      card.bottom <= bounds.top ||
      card.top >= bounds.bottom
    )
      continue
    const edge = Math.hypot(
      Math.max(card.left - at.x, 0, at.x - card.right),
      Math.max(card.top - at.y, 0, at.y - card.bottom),
    )
    const box = port.getBoundingClientRect()
    const distance = Math.hypot(at.x - box.left - box.width / 2, at.y - box.top - box.height / 2)
    const gap = Math.min(edge / 9, distance / (box.width / 2 + 12))
    if (gap <= 1 && gap < best) {
      best = gap
      recipient = node.dataset.worker
    }
  }
  return recipient
}

// Route a snapped preview around the top card, leaving its text readable
// regardless of which end is the sender.
type Handle = Point & { radius: number }
function snapped(a: Handle, b: Handle, height: number) {
  if (Math.abs(b.y - a.y) < height + 20) {
    const side = Math.sign(b.x - a.x)
    const y = Math.max(5, Math.min(a.y, b.y) - 40)
    return `M${a.x + a.radius * side} ${a.y} C${a.x + 65 * side} ${y} ${b.x - 65 * side} ${y} ${b.x - b.radius * side} ${b.y}`
  }
  const down = a.y < b.y
  const [top, bottom] = down ? [a, b] : [b, a]
  const x = top.x + Math.max(34, top.radius + 14)
  const y = (top.y + height + bottom.y) / 2
  const start = `${top.x + top.radius} ${top.y}`
  const end = `${bottom.x} ${bottom.y - bottom.radius}`
  return down
    ? `M${start} Q${x} ${top.y} ${x} ${top.y + 16} V${y - 22} C${x} ${y} ${bottom.x} ${y - 12} ${end}`
    : `M${end} C${bottom.x} ${y - 12} ${x} ${y} ${x} ${y - 22} V${top.y + 16} Q${x} ${top.y} ${start}`
}

export function drawWire(path: SVGPathElement, source: HTMLElement, target: HTMLElement | null, at?: Point) {
  const matrix = path.getScreenCTM()?.inverse()
  if (!matrix || (!target && !at)) return path.removeAttribute('d')
  const center = (node: Element) => {
    const box = node.getBoundingClientRect()
    const { x, y } = new DOMPoint(box.left + box.width / 2, box.top + box.height / 2).matrixTransform(matrix)
    return { x, y, radius: (box.width * matrix.a) / 2 + (node === source ? 1 : 4) }
  }
  const a = center(source)
  if (target && source.parentElement)
    return path.setAttribute('d', snapped(a, center(target), source.parentElement.offsetHeight))
  if (!at) return
  const b = new DOMPoint(at.x, at.y).matrixTransform(matrix)
  const length = Math.hypot(b.x - a.x, b.y - a.y)
  if (length < a.radius + 6) return path.removeAttribute('d')
  const dx = (b.x - a.x) / length
  const dy = (b.y - a.y) / length
  path.setAttribute('d', `M${a.x + a.radius * dx} ${a.y + a.radius * dy} L${b.x - 3 * dx} ${b.y - 3 * dy}`)
}

// The label sits outside the transformed stage. Keep both names at reading
// size, beside the recipient and inside the visible portion of the canvas.
export function placePair(view: HTMLElement, port: HTMLElement, label: HTMLElement) {
  const bounds = view.getBoundingClientRect()
  const card = port.parentElement!.getBoundingClientRect()
  const above = port.getBoundingClientRect().top - bounds.top - label.offsetHeight - 8
  const below = card.bottom - bounds.top + 10
  const x = card.left - bounds.left + (card.width - label.offsetWidth) / 2
  label.style.left = view.scrollLeft + clamp(x, 6, view.clientWidth - label.offsetWidth - 6) + 'px'
  label.style.top =
    view.scrollTop + clamp(above >= 6 ? above : below, 6, view.clientHeight - label.offsetHeight - 6) + 'px'
}
