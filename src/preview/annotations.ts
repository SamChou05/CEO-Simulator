export type Point = { x: number; y: number }
export type Rect = Point & { width: number; height: number }
export type Viewport = { name: string; width: number; height: number }
export type Annotation = {
  id: number
  url: string
  viewport: Viewport
  rect: Rect
  label: string
  note: string
}

// Use the displayed overlay bounds so a scaled preview still reports CSS pixels in the app.
export function pointInViewport(client: Point, bounds: Rect, viewport: Viewport): Point {
  function project(offset: number, displayed: number, actual: number) {
    if (displayed <= 0) return 0
    return Math.max(0, Math.min(actual, Math.round((offset / displayed) * actual)))
  }
  return {
    x: project(client.x - bounds.x, bounds.width, viewport.width),
    y: project(client.y - bounds.y, bounds.height, viewport.height),
  }
}

export function rectangle(start: Point, end: Point): Rect {
  const x = Math.round(Math.min(start.x, end.x))
  const y = Math.round(Math.min(start.y, end.y))
  return {
    x,
    y,
    width: Math.round(Math.max(start.x, end.x)) - x,
    height: Math.round(Math.max(start.y, end.y)) - y,
  }
}

export function feedbackContext(annotations: Annotation[]): string {
  if (!annotations.length) return ''
  const groups = new Map<string, string[]>()
  for (const { url, viewport, id, rect, label, note } of annotations) {
    const heading = `Open ${url}\n${viewport.name} · ${viewport.width} × ${viewport.height} px`
    const entries = groups.get(heading) ?? []
    const { x, y, width, height } = rect
    const area = `x=${x}, y=${y}, width=${width}, height=${height}`
    const title = [`#${id}`, label.trim(), `(${area})`].filter(Boolean).join(' ')
    entries.push([title, note.trim()].filter(Boolean).join('\n'))
    groups.set(heading, entries)
  }
  const sections = Array.from(groups, ([heading, entries]) => [heading, ...entries].join('\n\n'))
  return ['Preview feedback · CSS pixels from the top left of each viewport', ...sections].join('\n\n')
}
