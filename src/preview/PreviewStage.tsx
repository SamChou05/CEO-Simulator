import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { Maximize2, Minimize2, ShieldCheck } from 'lucide-react'
import { pointInViewport, rectangle, type Point, type Rect, type Viewport } from './annotations'
import type { Feedback } from './Feedback'

// The wrapper's frame-src restricts links and redirects inside the app frame.
// Both frames have opaque origins. The outer Relay page never reads app content.
const sandbox = 'allow-scripts allow-forms'
function frameDocument(url: string) {
  const frame = document.createElement('iframe')
  frame.title = 'Local app'
  frame.setAttribute('sandbox', sandbox)
  frame.setAttribute('credentialless', '')
  frame.referrerPolicy = 'no-referrer'
  frame.src = url
  return `<!doctype html>
    <meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; frame-src ${new URL(url).origin}; base-uri 'none'; style-src 'unsafe-inline'">
    <style>body { margin: 0 } iframe { display: block; width: 100vw; height: 100vh; border: 0 }</style>
    ${frame.outerHTML}`
}

function position(rect: Rect, viewport: Viewport) {
  return {
    left: (rect.x / viewport.width) * 100 + '%',
    top: (rect.y / viewport.height) * 100 + '%',
    width: (rect.width / viewport.width) * 100 + '%',
    height: (rect.height / viewport.height) * 100 + '%',
  }
}

function AnnotationLayer({ viewport, feedback }: { viewport: Viewport; feedback: Feedback }) {
  const [drag, setDrag] = useState<{ id: number; start: Point; area: Rect }>()
  function point(event: PointerEvent<HTMLDivElement>) {
    return pointInViewport(
      { x: event.clientX, y: event.clientY },
      event.currentTarget.getBoundingClientRect(),
      viewport,
    )
  }
  const area = drag?.area ?? feedback.draft?.rect
  return (
    <div
      className="pv-layer"
      role="group"
      aria-label="Draw an annotation"
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        const start = point(event)
        setDrag({ id: event.pointerId, start, area: rectangle(start, start) })
      }}
      onPointerMove={(event) => {
        if (drag?.id === event.pointerId) setDrag({ ...drag, area: rectangle(drag.start, point(event)) })
      }}
      onPointerUp={(event) => {
        if (drag?.id !== event.pointerId) return
        const rect = rectangle(drag.start, point(event))
        if (rect.width && rect.height) feedback.mark(rect)
        setDrag(undefined)
      }}
      onLostPointerCapture={() => setDrag(undefined)}
    >
      {feedback.visible.map((n) => (
        <button
          key={n.id}
          className="pv-box"
          style={position(n.rect, viewport)}
          title={n.label + ' · ' + n.note}
          aria-label={'Select area ' + n.id + ' ' + n.label}
          aria-pressed={n.selected}
          disabled={!!feedback.draft}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => feedback.toggle(n.id)}
        >
          <span style={n.rect.x > viewport.width / 2 ? { right: 0 } : { left: 0 }}>
            #{n.id} {n.label}
          </span>
        </button>
      ))}
      {area && <div className="pv-box pv-drawing" style={position(area, viewport)} />}
    </div>
  )
}

type StageProps = {
  url: string
  revision: number
  onLoad: (revision: number) => void
  viewport: Viewport
  feedback?: Feedback
  highlight?: Rect
}

export function PreviewStage({ url, revision, onLoad, viewport, feedback, highlight }: StageProps) {
  const space = useRef<HTMLDivElement>(null)
  const [full, setFull] = useState(false)
  const [fit, setFit] = useState(1)
  const { width, height } = viewport
  const annotating = !!feedback
  const srcDoc = useMemo(() => frameDocument(url), [url])
  // Start each observation with the whole marked area visible, even after
  // scrolling an earlier page at actual size. Zoom remains available.
  useLayoutEffect(() => {
    if (!highlight) return
    setFull(false)
    // On phones the previous review can leave the entire canvas above the notes.
    space.current?.scrollIntoView({ block: 'nearest' })
  }, [highlight])
  useLayoutEffect(() => {
    const container = space.current!
    function measure() {
      const scale = Math.min(container.clientWidth / width, container.clientHeight / height, 1)
      if (scale > 0) setFit(scale)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => observer.disconnect()
  }, [width, height, annotating])
  const scale = full ? 1 : fit
  const Zoom = full ? Minimize2 : Maximize2
  return (
    <div className="pv-stage">
      <div className="pv-canvas">
        <div className="pv-space" ref={space}>
          <div className="pv-screen" style={{ width: width * scale, height: height * scale }}>
            <iframe
              key={revision}
              onLoad={() => onLoad(revision)}
              title="Sandboxed app preview"
              sandbox={sandbox}
              referrerPolicy="no-referrer"
              srcDoc={srcDoc}
              inert={annotating}
              style={{ width, height, transform: 'scale(' + scale + ')' }}
            />
            {feedback && (
              <AnnotationLayer key={revision + viewport.name} viewport={viewport} feedback={feedback} />
            )}
            {highlight && (
              <div className="pv-highlight" aria-hidden="true" style={position(highlight, viewport)} />
            )}
          </div>
        </div>
      </div>
      <div className="pv-status">
        <ShieldCheck size={15} />
        <span>Sandboxed · Start URL only</span>
        <span className="pv-size">
          {width} × {height} · {Math.round(scale * 100)}%
        </span>
        <button className="pv-text-button" onClick={() => setFull(!full)}>
          <Zoom size={13} />
          {full ? 'Fit to window' : 'Actual size'}
        </button>
      </div>
    </div>
  )
}
