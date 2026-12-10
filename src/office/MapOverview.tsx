import {
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
} from 'react'
import { Activity, LocateFixed, Map as MapIcon, X } from 'lucide-react'
import { useLocalText } from '../localDrafts'
import { blocksWorker } from '../model'
import { uniqueById } from '../records'
import type { Project, Worker } from '../types'
import { MapAccounts } from './MapCard'
import { accentStyle, useMapAccents } from './mapAccents'
import type { mapLayout } from './mapLayout'
import './map-overview.css'

type Props = {
  viewport: RefObject<HTMLDivElement | null>
  layout: ReturnType<typeof mapLayout>
  workers?: Worker[]
  selected?: string
}
type Drag = { id: number; x: number; y: number; dx: number; dy: number; moved: boolean }

// Count running turns, including standalone message reviews. A past event,
// queued assignment or turn still connecting is not evidence of activity.
function hotspots(p: Project, workers: Worker[], layout: Props['layout'], editable: (id: string) => boolean) {
  const blocked = new Set(p.issues.filter(blocksWorker).map((issue) => issue.worker))
  const tasks = new Map(uniqueById(p.tasks).map((task) => [task.id, task]))
  const nodes = new Map(layout.nodes.map((node) => [node.id, node]))
  return workers.flatMap(({ id, name, run }) => {
    if (!run?.turn || run.stop || run.stopIssue || run.checking || run.checkingStop || run.finishing)
      return []
    if (blocked.has(id) || !editable(id)) return []
    if (run.task) {
      const task = tasks.get(run.task)
      if (task?.worker !== id || task.status !== 'working') return []
    }
    const node = nodes.get(id)
    return node ? [{ ...node, name }] : []
  })
}

export function MapOverview({ viewport, layout, workers, selected }: Props) {
  const { get, editable } = useMapAccents()
  const { project } = useContext(MapAccounts)
  const { text, setText } = useLocalText('relay:map-overview:activity')
  const activity = text === 'on'
  const id = useId()
  const [open, setOpen] = useState(false)
  const [hover, setHover] = useState<string>()
  const [jump, setJump] = useState<string>()
  const drag = useRef<Drag | null>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const frame = useRef<HTMLSpanElement>(null)
  const unavailable = project?.demo
    ? 'Demo'
    : project?.activityStale
      ? 'Offline'
      : project?.storageHold
        ? 'On hold'
        : undefined
  const active = useMemo(
    () =>
      open && activity && !unavailable && project && workers
        ? hotspots(project, workers, layout, editable)
        : [],
    [open, activity, unavailable, project, workers, layout, editable],
  )
  const current = active.findIndex((w) => w.id === jump)
  const next = active.length ? active[(current + 1) % active.length] : undefined

  function locate() {
    const el = viewport.current
    if (!el || !next) return
    setJump(next.id)
    el.scrollTo(
      (next.x / layout.width) * el.scrollWidth - el.clientWidth / 2,
      (next.y / layout.height) * el.scrollHeight - el.clientHeight / 2,
    )
  }

  function close() {
    setOpen(false)
    toggle.current?.focus({ preventScroll: true })
  }

  // Follow native scrolling as well as zoom and keyboard navigation. Only
  // the rectangle changes on a scroll, even with hundreds of cards.
  useLayoutEffect(() => {
    const el = viewport.current
    const rect = frame.current
    if (!el || !rect) return
    const draw = () => {
      rect.style.left = (100 * el.scrollLeft) / el.scrollWidth + '%'
      rect.style.top = (100 * el.scrollTop) / el.scrollHeight + '%'
      rect.style.width = (100 * el.clientWidth) / el.scrollWidth + '%'
      rect.style.height = (100 * el.clientHeight) / el.scrollHeight + '%'
    }
    draw()
    el.addEventListener('scroll', draw)
    return () => el.removeEventListener('scroll', draw)
  })
  useLayoutEffect(() => {
    if (!open) return
    const outside = (event: Event) => {
      if (event.target instanceof Node && !toggle.current?.closest('.map-zoom')?.contains(event.target))
        setOpen(false)
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
      drag.current = null
      setHover(undefined)
      setJump(undefined)
    }
  }, [open])

  function move(event: PointerEvent<HTMLButtonElement>, finish: boolean) {
    const el = viewport.current
    const start = drag.current
    if (!el || start?.id !== event.pointerId) return
    if (finish) drag.current = null
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 2) start.moved = true
    if (!start.moved && !finish) return
    const box = event.currentTarget.getBoundingClientRect()
    // A click centers the chosen point. A drag preserves where the pointer
    // grabbed the viewport rectangle, so the map does not jump.
    const x = event.clientX - (start.moved ? start.dx : 0)
    const y = event.clientY - (start.moved ? start.dy : 0)
    el.scrollTo(
      ((x - box.left) / box.width) * el.scrollWidth - el.clientWidth / 2,
      ((y - box.top) / box.height) * el.scrollHeight - el.clientHeight / 2,
    )
  }
  const title = workers?.find((w) => w.id === hover)?.name ?? active[current]?.name
  const count = layout.nodes.length
  return (
    <div
      className="map-overview"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return
        event.preventDefault()
        event.stopPropagation()
        close()
      }}
    >
      <button
        type="button"
        aria-label="Map overview"
        title="Map overview"
        ref={toggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        <MapIcon size={15} aria-hidden />
      </button>
      {open && (
        <div id={id} className="map-overview-panel" role="dialog" aria-label="Map overview">
          <div>
            <bdi aria-live="polite" title={title}>
              {title ?? count + (count === 1 ? ' agent' : ' agents')}
            </bdi>
            <button type="button" aria-label="Close overview" onClick={close}>
              <X size={14} aria-hidden />
            </button>
          </div>
          <button
            type="button"
            autoFocus
            className="map-overview-pan"
            aria-label="Pan map"
            aria-description="Drag or press the arrow keys to pan. Home and End jump to the corners. Enter centers the map."
            style={{
              width: Math.max(176, Math.min(212, (136 * layout.width) / layout.height)),
              height: Math.max(80, Math.min(136, (212 * layout.height) / layout.width)),
            }}
            onPointerDown={(event) => {
              if (!event.isPrimary || event.button !== 0 || !frame.current) return
              setJump(undefined)
              const rect = frame.current.getBoundingClientRect()
              event.currentTarget.setPointerCapture(event.pointerId)
              const x = event.clientX - rect.left
              const y = event.clientY - rect.top
              const inside = x >= 0 && y >= 0 && x <= rect.width && y <= rect.height
              drag.current = {
                id: event.pointerId,
                x: event.clientX,
                y: event.clientY,
                dx: inside ? x - rect.width / 2 : 0,
                dy: inside ? y - rect.height / 2 : 0,
                moved: false,
              }
            }}
            onPointerMove={(event) => move(event, false)}
            onPointerUp={(event) => move(event, true)}
            onLostPointerCapture={() => {
              drag.current = null
            }}
            onClick={(event) => {
              const el = viewport.current
              if (event.detail || !el) return
              setJump(undefined)
              el.scrollTo((el.scrollWidth - el.clientWidth) / 2, (el.scrollHeight - el.clientHeight) / 2)
            }}
            onKeyDown={(event) => {
              const el = viewport.current
              if (!el || event.ctrlKey || event.altKey || event.metaKey) return
              const dx = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft')
              const dy = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp')
              if (dx || dy) el.scrollBy((dx * el.clientWidth) / 2, (dy * el.clientHeight) / 2)
              else if (event.key === 'Home') el.scrollTo(0, 0)
              else if (event.key === 'End') el.scrollTo(el.scrollWidth, el.scrollHeight)
              else return
              setJump(undefined)
              event.preventDefault()
            }}
          >
            <svg aria-hidden viewBox={'0 0 ' + layout.width + ' ' + layout.height} preserveAspectRatio="none">
              {layout.nodes.map(({ id, x, y }) => {
                const accent = get(id)
                return (
                  <rect
                    key={id}
                    x={x - layout.w / 2}
                    y={y - layout.h / 2}
                    width={layout.w}
                    height={layout.h}
                    rx="18"
                    style={accent && accentStyle(accent.color)}
                    data-selected={selected === id}
                    onPointerEnter={() => setHover(id)}
                    onPointerLeave={() => setHover(undefined)}
                  />
                )
              })}
            </svg>
            <span ref={frame} aria-hidden />
            {active.map(({ id, x, y }) => (
              <i
                key={id}
                className="map-overview-hotspot"
                aria-hidden
                data-located={id === jump}
                style={{ left: (100 * x) / layout.width + '%', top: (100 * y) / layout.height + '%' }}
              />
            ))}
          </button>
          <div className="map-overview-tools">
            <button
              type="button"
              aria-pressed={activity}
              aria-label="Live activity"
              title="Mark agents with active turns"
              onClick={() => {
                setJump(undefined)
                setText(activity ? '' : 'on')
              }}
            >
              <Activity size={14} aria-hidden /> Activity
            </button>
            {activity ? (
              <button
                type="button"
                aria-label="Next active agent"
                aria-disabled={!next}
                aria-description={
                  next ? active.length + ' active. Pan to ' + next.name : (unavailable ?? 'No active agents')
                }
                title={next ? 'Pan to ' + next.name : (unavailable ?? 'No active agents')}
                onClick={locate}
              >
                {unavailable ?? active.length + ' active'}
                {next && <LocateFixed size={14} aria-hidden />}
              </button>
            ) : (
              <small>Drag to pan</small>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
