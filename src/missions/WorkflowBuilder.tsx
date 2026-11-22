import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type PointerEvent as Pointer,
} from 'react'
import {
  ArrowDown,
  ArrowRight,
  Check,
  ChevronRight,
  CornerDownRight,
  Focus,
  GitBranch,
  GripVertical,
  Link2,
  Minus,
  Plus,
  Redo2,
  ShieldCheck,
  Undo2,
  UserRound,
  Waypoints,
  X,
} from 'lucide-react'
import type { Project } from '../types'
import { agentLabel } from '../agentLabel'
import { Avatar } from '../Avatar'
import { pairPlan } from '../pairPlan'
import { uniqueById } from '../records'
import { blankStep, stageLimit, type Step } from './plan'
import { BuilderStyle } from './BuilderAppearance'
import { readBuilderLook } from './builderStyleStore'
import { buildReview } from './buildReview'
import {
  arrange,
  card,
  edgeIssue,
  linkSteps,
  margin,
  overlaps,
  port,
  readLayout,
  route,
  saveLayout,
  snapped,
  type Layout,
  type Point,
} from './builderLayout'
import type { Edge } from './BuilderInspector'
import './workflowBuilder.css'

type Props = {
  p: Project
  slot: string
  revision: string
  steps: Step[]
  selected: Step
  choose: (id: string) => void
  commit: (steps: Step[]) => boolean
  edge?: Edge
  inspect: (edge: Edge | undefined) => void
  undo?: () => void
  redo?: () => void
  review?: ReactNode
  starter: boolean
  edit: (id: string) => void
}
type Gesture = {
  pointer: number
  id: string
  start: Point
  origin: Point
  type: 'move' | 'wire' | 'pan'
  moved?: boolean
}
type Drag = Pick<Gesture, 'id' | 'type'> & { pos: Point; target?: string }

const limit = (z: number) => Math.min(1.6, Math.max(0.35, z))
const palette = ['#9072e9', '#588de9', '#e3854a', '#33ac8e', '#ce6c9e', '#c19a35']

export default function WorkflowBuilder({
  p,
  slot,
  revision,
  steps,
  selected,
  choose,
  commit,
  inspect,
  edge,
  undo,
  redo,
  starter,
  review,
  edit,
}: Props) {
  const key = 'relay:builder:positions:v1:' + slot
  const [look, setLook] = useState(readBuilderLook)
  const [layout, setLayout] = useState(() => readLayout(key))
  const [size, resize] = useState({ width: 0, height: 0 })
  const [scale, zoom] = useState<number>()
  const [notice, say] = useState('')
  const [wire, connect] = useState<string>()
  const [drag, preview] = useState<Drag>()
  const suppressClick = useRef(false)
  const gesture = useRef<Gesture | undefined>(undefined)
  const viewport = useRef<HTMLDivElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const assignment = useRef<string | undefined>(undefined)
  const marker = useId()
  const { vertical } = layout
  const points = arrange(steps, layout)
  const team = uniqueById(p.workers).filter((w) => !w.archived)
  const colors = new Map(
    steps.map((s) => {
      const agent = team.find((w) => w.id === s.worker)
      return [s.id, agent ? palette[agent.skin % palette.length] : 'var(--secondary)']
    }),
  )
  const active = wire && points.has(wire) ? wire : undefined
  const at = (id: string) => steps.findIndex((s) => s.id === id) + 1
  const full = steps.length >= stageLimit
  const width = Math.max(...Array.from(points.values(), (pt) => pt.x)) + card.w + margin
  const height = Math.max(...Array.from(points.values(), (pt) => pt.y)) + card.h + margin
  const fit = Math.min(1, size.width / width, size.height / height)
  const z = scale ?? Math.max(0.73, fit)
  // On the first manual drag, include the centered canvas gutters in
  // world coordinates. Freeze these positions and the scale at drop so
  // selecting a point left of the first card is just as precise.
  const manual = steps.some((s) => layout.pins.has(s.id))
  if (!manual) {
    const x = Math.max(0, Math.round((size.width / z - width) / 2))
    const y = Math.max(0, Math.round((size.height / z - height) / 2))
    for (const [id, pt] of points) points.set(id, { x: pt.x + x, y: pt.y + y })
  }
  const previous = useRef('')
  const connectionCount = steps.reduce((n, s) => n + s.deps.length, 0)
  const current = points.get(selected.id)!
  useLayoutEffect(() => {
    // Discard any pointer or keyboard connection begun against an older draft.
    if (gesture.current || assignment.current || wire) {
      assignment.current = undefined
      cancel()
    }
  }, [revision])
  useLayoutEffect(() => {
    const planner = viewport.current?.closest('.modal') || viewport.current?.closest('.ms-plan')
    if (!planner) return
    function escape(event: Event) {
      if (
        event instanceof KeyboardEvent &&
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        (wire || gesture.current)
      ) {
        event.preventDefault()
        cancel()
      }
    }
    planner.addEventListener('keydown', escape)
    return () => planner.removeEventListener('keydown', escape)
  }, [wire])
  useLayoutEffect(() => {
    const el = viewport.current!
    const measure = () => resize({ width: el.clientWidth, height: el.clientHeight })
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    measure()
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const el = viewport.current!
    const s = surface.current!
    const target = selected.id
    if (target === previous.current && gesture.current) return
    previous.current = target
    const x = s.offsetLeft + current.x * z,
      y = s.offsetTop + current.y * z
    const reveal = (offset: number, start: number, length: number, available: number) =>
      start < offset + 14 || start + length > offset + available - 14
        ? Math.max(0, start - (available - length) / 2)
        : offset
    el.scrollLeft = reveal(el.scrollLeft, x, card.w * z, el.clientWidth)
    el.scrollTop = reveal(el.scrollTop, y, card.h * z, el.clientHeight)
  }, [selected.id, current.x, current.y, z, vertical, size.width, size.height])
  if (drag?.type === 'move' && points.has(drag.id)) points.set(drag.id, drag.pos)
  function remember(next: Layout) {
    setLayout(next)
    if (!saveLayout(key, next, steps)) say('Positions stay here until you close the builder.')
  }
  function move(id: string, position: Point) {
    const pos = snapped(position)
    if (overlaps(points, id, pos)) {
      say('Drop on an open spot or choose Arrange.')
      return
    }
    say('')
    zoom(z)
    remember({ vertical, pins: new Map(points).set(id, pos) })
  }
  function organize(direction = vertical) {
    say('')
    remember({ vertical: direction, pins: new Map() })
    zoom(undefined)
    viewport.current?.scrollTo(0, 0)
  }
  function show(id: string) {
    choose(id)
    inspect(undefined)
    say('')
  }
  function finish(from: string, to: string) {
    const problem = edgeIssue(steps, from, to)
    if (problem) {
      say(problem)
      connect(undefined)
      return
    }
    if (commit(linkSteps(steps, from, to, 'result'))) {
      choose(to)
      inspect({ from, to })
      say('Connected stages ' + at(from) + ' and ' + at(to) + '.')
    }
    connect(undefined)
  }
  function pick(id: string) {
    if (active) finish(active, id)
    else show(id)
  }
  function toggle(id: string) {
    say('')
    connect(active === id ? undefined : id)
  }
  function world(e: { clientX: number; clientY: number }) {
    const box = surface.current!.getBoundingClientRect()
    return { x: (e.clientX - box.left) / z, y: (e.clientY - box.top) / z }
  }
  function begin(e: Pointer, type: Gesture['type'], id = '') {
    if (e.button !== 0 || !e.isPrimary || gesture.current) return
    e.stopPropagation()
    suppressClick.current = false
    const el = viewport.current!
    const origin = type === 'pan' ? { x: el.scrollLeft, y: el.scrollTop } : points.get(id)!
    gesture.current = { type, pointer: e.pointerId, id, start: { x: e.clientX, y: e.clientY }, origin }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  function motion(e: Pointer) {
    const g = gesture.current
    if (!g || g.pointer !== e.pointerId) return
    const dx = e.clientX - g.start.x,
      dy = e.clientY - g.start.y
    if (!g.moved && Math.hypot(dx, dy) < 5) return
    g.moved = true
    const el = viewport.current!
    if (g.type === 'pan') {
      el.scrollTo(g.origin.x - dx, g.origin.y - dy)
      return
    }
    const pt = world(e)
    const target = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-wb-stage]')
      ?.dataset.wbStage
    const d: Drag = {
      type: g.type,
      id: g.id,
      target,
      pos: g.type === 'wire' ? pt : snapped({ x: g.origin.x + dx / z, y: g.origin.y + dy / z }),
    }
    preview(d)
    return d
  }
  function end(e: Pointer) {
    const g = gesture.current
    if (!g || g.pointer !== e.pointerId) return
    const d = motion(e)
    gesture.current = undefined
    preview(undefined)
    if (!d) return
    suppressClick.current = true
    if (d.type === 'wire') {
      if (d.target) finish(d.id, d.target)
      else {
        connect(d.id)
        say('')
      }
    } else {
      show(d.id)
      move(d.id, d.pos)
    }
  }
  function cancel() {
    if (gesture.current) suppressClick.current = true
    gesture.current = undefined
    preview(undefined)
    connect(undefined)
    say('')
  }
  function assign(id: string, worker: string) {
    const target = steps.find((s) => s.id === id)
    if (!target || !team.some((w) => w.id === worker)) return
    if (target.worker === worker) return show(id)
    if (commit(steps.map((s) => (s.id === id ? { ...s, worker } : s)))) show(id)
  }
  function drop(worker: string, pos: Point) {
    if (full || !team.some((w) => w.id === worker)) return
    const step = blankStep(p, worker)
    const pt = snapped({ x: pos.x - card.w / 2, y: pos.y - card.h / 2 })
    const next = [...steps, step]
    if (commit(next)) {
      if (!overlaps(points, step.id, pt)) {
        const nextLayout = { vertical, pins: new Map(points).set(step.id, pt) }
        zoom(z)
        setLayout(nextLayout)
        saveLayout(key, nextLayout, next)
      }
      inspect(undefined)
      edit(step.id)
    }
  }
  const eligible = team.filter((w) => w.provider !== 'claude' && !w.threadAccountMismatch)
  const pair = eligible.length >= 2 && pairPlan(p, eligible[0].id, eligible[1].id)?.pairPlan
  function start(parallel: boolean) {
    if (!pair) return
    const [a, b] = buildReview(p, pair).steps
    let next = [a, b]
    if (parallel) {
      const c = blankStep(p, eligible[2]?.id || pair.from)
      next = [
        { ...a, title: 'Investigate the approach', expected: 'Outline the approach and tradeoffs.' },
        {
          ...b,
          title: 'Identify risks',
          expected: 'List likely failure modes and needed checks.',
          context: '',
          review: !!p.defaultReview,
          deps: [],
          codeDeps: [],
        },
        {
          ...c,
          title: 'Combine findings',
          deps: [a.id, b.id],
          expected: 'Recommend one approach and a verification plan.',
          review: true,
        },
      ]
    }
    if (commit(next)) {
      show(a.id)
      organize(false)
    }
  }
  const source = drag?.type === 'wire' ? drag.id : active
  const startPoint = source && points.has(source) ? port(points.get(source)!, true, vertical) : undefined
  const hint = active
    ? 'Choose a receiving stage for stage ' + at(active)
    : notice ||
      (steps.length === 1
        ? 'Drag an agent onto the canvas to add a stage.'
        : 'Drag from a port to connect. Select a line to inspect a handoff.')
  return (
    <div className="wb">
      <div className="wb-team">
        <span>Agents</span>
        <div className="wb-roster">
          {team.map((w) => {
            const name = agentLabel(p.workers, w)
            return (
              <button
                key={w.id}
                draggable
                aria-label={'Assign stage ' + at(selected.id) + ' to ' + name}
                title={name + ' · Click to assign, or drag to a stage or empty space'}
                aria-pressed={selected.worker === w.id}
                onDragStart={(e) => {
                  assignment.current = w.id
                  e.dataTransfer.effectAllowed = 'copy'
                  e.dataTransfer.setData('application/x-relay-owner', 'agent')
                }}
                onDragEnd={() => (assignment.current = undefined)}
                onClick={() => assign(selected.id, w.id)}
              >
                <Avatar skin={w.skin} size={21} />
                <bdi>{name}</bdi>
                {selected.worker === w.id && <Check size={13} />}
              </button>
            )
          })}
          {!team.length && <span className="ms-muted">Add an agent from the stage editor.</span>}
        </div>
        <div className="wb-tools">
          <button
            title="Undo stage edit"
            aria-label="Undo stage edit"
            disabled={!undo}
            onClick={() => {
              cancel()
              undo?.()
            }}
          >
            <Undo2 size={15} />
          </button>
          <button
            title="Redo stage edit"
            aria-label="Redo stage edit"
            disabled={!redo}
            onClick={() => {
              cancel()
              redo?.()
            }}
          >
            <Redo2 size={15} />
          </button>
          <BuilderStyle look={look} set={setLook} />
        </div>
      </div>
      <div
        className="wb-view"
        data-wb-grid={look.grid}
        data-map-tone={look.tone}
        data-owners={look.agents}
        data-tinted={look.tinted}
        ref={viewport}
        role="group"
        aria-label="Workflow canvas"
        onPointerDown={(e) => {
          if (e.target instanceof Element && !e.target.closest('button,[data-wb-stage],.wb-target'))
            begin(e, 'pan')
        }}
        onClickCapture={(e) => {
          if (e.detail && suppressClick.current) {
            suppressClick.current = false
            e.stopPropagation()
            e.preventDefault()
          }
        }}
        onPointerDownCapture={() => (suppressClick.current = false)}
        onPointerMove={motion}
        onPointerUp={end}
        onPointerCancel={cancel}
        onLostPointerCapture={(e) => {
          if (gesture.current?.pointer === e.pointerId) cancel()
        }}
        onDragOver={(e) => {
          if (assignment.current) {
            e.preventDefault()
            e.dataTransfer.dropEffect = 'copy'
          }
        }}
        onDrop={(e) => {
          const worker = assignment.current
          if (!worker) return
          e.preventDefault()
          assignment.current = undefined
          const id = (e.target as Element).closest<HTMLElement>('[data-wb-stage]')?.dataset.wbStage
          if (id) assign(id, worker)
          else drop(worker, world(e))
        }}
      >
        <div className="wb-space" style={{ width: Math.ceil(width * z), height: Math.ceil(height * z) }}>
          <div
            className="wb-surface"
            ref={surface}
            style={{
              width,
              height,
              left: 0,
              top: 0,
              transform: 'scale(' + z + ')',
            }}
            data-vertical={vertical}
          >
            <svg width={width} height={height} className="wb-wires" aria-label="Stage handoffs">
              <defs>
                {['rest', 'active'].map((part) => (
                  <marker
                    id={marker + part}
                    key={part}
                    viewBox="0 0 10 10"
                    refX={9}
                    refY={5}
                    markerWidth={5}
                    markerHeight={5}
                    orient="auto-start-reverse"
                  >
                    <path className={'wb-head-' + part} d="M0 0 L10 5 L0 10Z" />
                  </marker>
                ))}
              </defs>
              {steps.flatMap((to) =>
                to.deps.map((from) => {
                  const a = port(points.get(from)!, true, vertical)
                  const b = port(points.get(to.id)!, false, vertical)
                  const span = vertical ? b.y - a.y : b.x - a.x
                  const straight = (vertical ? a.x === b.x : a.y === b.y) && span > 50 && span <= 120
                  const d = route(a, b, vertical, 14 + (at(from) % 5) * 5, look.curved)
                  const picked = edge?.from === from && edge?.to === to.id
                  const lit = picked || (!edge && (selected.id === from || selected === to))
                  const code = to.codeDeps.includes(from)
                  const label = 'Handoff ' + at(from) + ' to ' + at(to.id) + (code ? ' with code' : '')
                  function select() {
                    cancel()
                    choose(to.id)
                    inspect({ from, to: to.id })
                  }
                  return (
                    <g
                      key={JSON.stringify([from, to.id])}
                      style={{ '--sender': colors.get(from) } as CSSProperties}
                      data-lit={lit}
                      data-picked={picked}
                    >
                      <path
                        className="wb-curve"
                        d={d}
                        markerEnd={'url(#' + marker + (lit ? 'active' : 'rest') + ')'}
                        strokeDasharray={code ? '6 4' : undefined}
                      />
                      <g
                        className="wb-target"
                        role="button"
                        aria-label={label}
                        tabIndex={0}
                        onClick={select}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            select()
                          }
                        }}
                      >
                        <title>{label}</title>
                        <path className="wb-hit" d={d} />
                        {straight && (
                          <g
                            className="wb-mid"
                            transform={'translate(' + (a.x + b.x) / 2 + ' ' + (a.y + b.y) / 2 + ')'}
                          >
                            <circle r="11" />
                            <path
                              d={
                                code
                                  ? 'M-3 -3 L-6 0 L-3 3 M3 -3 L6 0 L3 3 M1 -5 L-1 5'
                                  : vertical
                                    ? 'M-3 -1 L0 2 L3 -1'
                                    : 'M-1 -3 L2 0 L-1 3'
                              }
                            />
                          </g>
                        )}
                      </g>
                    </g>
                  )
                }),
              )}
              {startPoint && drag?.type === 'wire' && (
                <path
                  className="wb-drag-line"
                  d={'M' + startPoint.x + ' ' + startPoint.y + ' L' + drag.pos.x + ' ' + drag.pos.y}
                />
              )}
            </svg>
            {steps.map((s, i) => {
              const w = team.find((w) => w.id === s.worker)
              const name = w ? agentLabel(p.workers, w) : 'Choose an agent'
              const n = i + 1
              const pt = points.get(s.id)!
              const sending = source === s.id
              const receiving = source && s.id !== source && !edgeIssue(steps, source, s.id)
              const moving = drag?.type === 'move' && drag.id === s.id
              const color = colors.get(s.id)
              return (
                <div
                  className="wb-node"
                  key={s.id}
                  data-wb-stage={s.id}
                  data-active={selected === s}
                  data-receiving={!!receiving}
                  data-hover={drag?.target === s.id}
                  data-sending={sending}
                  data-moving={moving}
                  style={
                    {
                      left: pt.x,
                      top: pt.y,
                      width: card.w,
                      height: card.h,
                      '--agent': color,
                    } as CSSProperties
                  }
                >
                  <button
                    className="wb-card"
                    aria-pressed={selected === s}
                    aria-label={'Stage ' + n + ' · ' + (s.title || 'Untitled') + ' · ' + name}
                    title={s.title || 'Edit stage ' + n}
                    onPointerDown={(e) => {
                      if (!active) begin(e, 'move', s.id)
                    }}
                    onClick={(e) => {
                      if (e.detail === 0 || !active || !sending) pick(s.id)
                      else cancel()
                    }}
                    onDoubleClick={() => edit(s.id)}
                    onKeyDown={(e) => {
                      const arrows: Record<string, [number, number]> = {
                        ArrowLeft: [-1, 0],
                        ArrowRight: [1, 0],
                        ArrowUp: [0, -1],
                        ArrowDown: [0, 1],
                      }
                      if (e.altKey && arrows[e.key]) {
                        e.preventDefault()
                        const [x, y] = arrows[e.key]
                        move(s.id, { x: pt.x + 16 * x, y: pt.y + 16 * y })
                      }
                    }}
                  >
                    <span className="wb-cap">
                      <GripVertical size={14} />
                      <span>Stage {String(n).padStart(2, '0')}</span>
                      {s.review && <ShieldCheck size={14} aria-label="Review required" />}
                      <span className="wb-deps">
                        {s.deps.length ? (
                          <>
                            <CornerDownRight size={12} />
                            {s.deps.length}
                          </>
                        ) : (
                          'Start'
                        )}
                      </span>
                    </span>
                    <strong>{s.title.trim() || 'Set a stage goal'}</strong>
                    <span className="wb-person">
                      {look.avatars && (w ? <Avatar skin={w.skin} size={24} /> : <UserRound size={16} />)}
                      <bdi>{name}</bdi>
                      {w?.queuePaused && <small>Paused</small>}
                    </span>
                  </button>
                  <span className="wb-in" />
                  <button
                    className="wb-out"
                    aria-label={'Connect from stage ' + n}
                    aria-pressed={sending}
                    title="Drag to another stage, or select then choose the next stage"
                    onPointerDown={(e) => begin(e, 'wire', s.id)}
                    onClick={() => toggle(s.id)}
                  >
                    {vertical ? <ArrowDown size={13} /> : <ChevronRight size={14} />}
                  </button>
                </div>
              )
            })}
          </div>
        </div>
      </div>
      {starter && pair && (
        <div className="wb-starters">
          <span>Start with</span>
          <button onClick={() => start(false)}>
            <ArrowRight size={14} /> Build &amp; review
          </button>
          <button onClick={() => start(true)}>
            <GitBranch size={14} /> Parallel research
          </button>
          {review}
        </div>
      )}
      <div className="wb-foot">
        <div className="wb-tools">
          <button
            onClick={() => zoom(limit(z - 0.1))}
            disabled={z <= 0.35}
            title="Zoom out"
            aria-label="Zoom out"
          >
            <Minus size={14} />
          </button>
          <button className="wb-zoom" onClick={() => zoom(1)} title="Reset zoom">
            {Math.round(z * 100)}%
          </button>
          <button
            onClick={() => zoom(limit(z + 0.1))}
            disabled={z >= 1.6}
            title="Zoom in"
            aria-label="Zoom in"
          >
            <Plus size={14} />
          </button>
          <button
            onClick={() => {
              zoom(fit || 1)
              viewport.current?.scrollTo(0, 0)
            }}
            title="Fit stages"
            aria-label="Fit stages"
          >
            <Focus size={15} />
          </button>
        </div>
        <span className="wb-count">
          {steps.length} {steps.length === 1 ? 'stage' : 'stages'} · {connectionCount}{' '}
          {connectionCount === 1 ? 'link' : 'links'}
        </span>
        <div className="wb-tools">
          <button
            onClick={() => organize(!vertical)}
            title={vertical ? 'Arrange horizontally' : 'Arrange vertically'}
            aria-label={vertical ? 'Arrange horizontally' : 'Arrange vertically'}
          >
            {vertical ? <ArrowRight size={15} /> : <ArrowDown size={15} />}
          </button>
          <button onClick={() => organize()} title="Reset positions and arrange stages">
            <Waypoints size={15} /> Arrange
          </button>
        </div>
      </div>
      <div className="wb-hint ms-muted" role="status">
        <Link2 size={14} />
        <span>{hint}</span>
        {active && (
          <button onClick={cancel} aria-label="Cancel connection">
            <X size={14} />
          </button>
        )}
      </div>
    </div>
  )
}
