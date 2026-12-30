import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { ComponentView } from './ComponentView'
import { ComponentCheckError, componentHost, type ComponentSource } from './componentData'

type Location = ComponentSource['location']

// Draw a redacted layout image from measured boxes. Never serialize DOM,
// rasterize media, copy pixels from the app, or read text and field contents.
// All colors go through Canvas's color parser, never CSS or an image loader.
function layoutImage(area: Element, boxes: Iterable<Element>) {
  try {
    const frame = area.getBoundingClientRect()
    if (frame.width < 1 || frame.height < 1) return
    const height = Math.min(frame.height, 1600)
    const scale = Math.min(1, 1280 / frame.width, 960 / height)
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(frame.width * scale)
    canvas.height = Math.ceil(height * scale)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.scale(scale, scale)
    ctx.fillStyle = '#ffffff'
    ctx.fillStyle = getComputedStyle(document.documentElement).backgroundColor
    ctx.fillRect(0, 0, frame.width, height)
    for (const el of boxes) {
      const { left, top, width, height: h } = el.getBoundingClientRect()
      const x = left - frame.left
      const y = top - frame.top
      if (!width || !h || x > frame.width || x + width < 0 || y > height || y + h < 0) continue
      const style = getComputedStyle(el)
      ctx.beginPath()
      ctx.roundRect(x, y, width, h, parseFloat(style.borderTopLeftRadius) || 0)
      ctx.fillStyle = style.backgroundColor
      ctx.fill()
      ctx.strokeStyle = style.color
      ctx.globalAlpha = 0.18
      ctx.stroke()
      // Fixed-size redaction marks. Even an input's redaction is independent
      // of the length of the user's text.
      if (el.matches('button, input, select, .brand, .cv-text, h3')) {
        const size = Math.min(90, width * 0.56)
        ctx.globalAlpha = 0.5
        ctx.fillStyle = style.color
        ctx.fillRect(x + (width - size) / 2, y + h / 2 - 3, size, 6)
      }
      ctx.globalAlpha = 1
    }
    const image = canvas.toDataURL('image/png')
    if (image.startsWith('data:image/png;base64,') && image.length < 530000) return image
  } catch {
    // Browser privacy restrictions on Canvas must not block local previews.
  }
}

const chrome = [
  '> main',
  '> main > header',
  '> main > header .seg.view',
  '> main > header .seg.view button',
  '> main > header button.new',
  '> main .office',
  '> main .team-map',
  '> main .work',
  '> main .first-assignment',
  '> main .first-toolbar',
  '> main .first-send',
  '> main .feed',
  '> .panel-thread .rd-drawer',
  '> .panel-thread .rd-head',
  '> .panel-thread .rd-composer',
  '> .sidebar',
  '> .sidebar > .brand',
  '> .sidebar > .open-search',
  '> .sidebar > nav button',
  '> .sidebar > .projects-title',
  '> .sidebar > .side-bottom > button',
]
  .map((s) => ':scope ' + s)
  .join(',')

// Resolve each capture from its exact host, including when another workspace
// has been retained in a hidden tree. Never send a desk's record/card geometry.
function deskRoot(space: string) {
  return document.querySelector('.desk-home[data-design-space="' + CSS.escape(space) + '"]')
}
export function captureWorkspace(space?: string) {
  const app =
    space === undefined
      ? document.querySelector('#root > .app, [data-workspace-host] > .app')
      : deskRoot(space)
  if (!app) return
  const selectors =
    space === undefined
      ? chrome
      : '.desk-side, .desk-side > .brand, .desk-side .space-links > button, .desk-stage, .desk-top, .desk-controls, .desk-compose'
  const boxes = Array.from(app.querySelectorAll(selectors)).filter(
    (box) => !box.closest('.design-slot, .panel-settings'),
  )
  return layoutImage(app, boxes)
}

export class VisualCheckError extends ComponentCheckError {
  constructor(
    message: string,
    readonly image?: string,
  ) {
    super(message)
  }
}

const slots = {
  workspace: ['.app > main', 1024, 320],
  sidebar: ['.app > .sidebar > nav', 204, 170],
  chat: ['.app > .panel-thread .rd-drawer', 430, 320],
  abovePrompt: ['.app > main .first-composer', 640, 260],
} as const

const deskSlots = {
  workspace: '.desk-body',
  sidebar: '.desk-side .space-links',
  chat: '.desk-assist',
  abovePrompt: '.desk-compose',
}
function sizes(location: Location, space?: string) {
  const [selector, fallback, narrow] = slots[location]
  const targets =
    space === undefined
      ? document.querySelectorAll(selector)
      : deskRoot(space)?.querySelectorAll(deskSlots[location])
  const actual = targets && Array.from(targets, (el) => el.clientWidth).find((w) => w >= 100)
  return new Set([actual ?? fallback, narrow])
}

// Vertical scrolling is part of the slot's contract. Horizontal clipping and
// overlapping controls, however, make real actions hard or impossible to use.
function issue(surface: HTMLElement) {
  const root = surface.querySelector<HTMLElement>('.component-view')
  if (!root || !root.clientHeight) return 'The component has no visible content.'
  const bounds = root.getBoundingClientRect()
  if (root.scrollWidth > root.clientWidth + 2)
    return 'Content overflows horizontally. Wrap rows or use flexible grid columns.'
  const rects: DOMRect[] = []
  for (const el of root.querySelectorAll('button,input,select')) {
    const box = el.getBoundingClientRect()
    if (box.width < 12 || box.height < 12 || box.left < bounds.left - 2 || box.right > bounds.right + 2)
      return 'A control is collapsed or clipped. Put controls in wrapping rows.'
    if (
      rects.some(
        (r) =>
          r.left < box.right - 2 &&
          r.right > box.left + 2 &&
          r.top < box.bottom - 2 &&
          r.bottom > box.top + 2,
      )
    )
      return 'Two controls overlap. Use separate grid cells or wrapping rows.'
    rects.push(box)
  }
}

// Render the actual React component in an inert, independently sized root.
// Nothing is mounted in the user's forms or connected to permission handlers.
function measure(view: unknown, width: number, location: Location, image = false) {
  const host = document.createElement('div')
  host.className = 'design-slot'
  host.dataset.location = location
  host.inert = true
  host.style.cssText =
    'position:fixed;inset:0 auto auto 0;visibility:hidden;pointer-events:none;z-index:-1;max-height:none;overflow:hidden;contain:layout paint;'
  host.style.width = width + 'px'
  document.body.append(host)
  const root = createRoot(host)
  try {
    flushSync(() =>
      root.render(
        <section className="live-component">
          <ComponentView view={view} onEvent={() => {}} onNavigate={() => {}} />
        </section>,
      ),
    )
    return {
      issue: issue(host),
      image: image
        ? layoutImage(
            host,
            host.querySelectorAll(
              '.component-view, .component-view :is(div,button,input,select,h3,.cv-text)',
            ),
          )
        : undefined,
    }
  } finally {
    root.unmount()
    host.remove()
  }
}

// Never send a rendering of the real view. Even drawing its shape could
// expose private state via code-dependent geometry. A repair gets a second
// layout rendered from synthetic data, an empty state and no user event.
async function diagnostic(
  source: string,
  width: number,
  location: Location,
  signal: AbortSignal,
  space?: string,
) {
  const [{ createComponentRuntime }, { evaluate }] = await Promise.all([
    import('./runtime'),
    import('./evaluate'),
  ])
  signal.throwIfAborted()
  const runtime = createComponentRuntime()
  const cancel = () => runtime.dispose()
  signal.addEventListener('abort', cancel)
  try {
    const { view } = await evaluate(
      runtime,
      source,
      space === undefined
        ? {
            name: 'Example',
            branch: 'main',
            agents: [],
            tasks: [],
            openIssues: 0,
            stale: false,
            truncated: false,
          }
        : componentHost(undefined, space).data,
      '{}',
      null,
    )
    signal.throwIfAborted()
    return measure(view, width, location, true).image
  } finally {
    signal.removeEventListener('abort', cancel)
    runtime.dispose()
  }
}

export async function captureCandidate(
  source: string,
  location: Location,
  signal: AbortSignal,
  space?: string,
) {
  const [width] = sizes(location, space)
  const image = await diagnostic(source, width, location, signal, space).catch(() => undefined)
  signal.throwIfAborted()
  return image
}

export async function checkVisual(
  view: unknown,
  location: Location,
  signal: AbortSignal,
  source?: string,
  space?: string,
) {
  signal.throwIfAborted()
  for (const width of sizes(location, space)) {
    const { issue } = measure(view, width, location)
    if (!issue) continue
    const image = source
      ? await diagnostic(source, width, location, signal, space).catch(() => undefined)
      : undefined
    signal.throwIfAborted()
    throw new VisualCheckError('Layout check failed in ' + location + ' at ' + width + 'px. ' + issue, image)
  }
}
