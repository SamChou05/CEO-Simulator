import { useState, useRef, useLayoutEffect, useEffect } from 'react'
import type { PointerEvent } from 'react'
import {
  Plus,
  Minus,
  Maximize,
  Minimize2,
  Maximize2,
  Settings2,
  Crown,
  MessageSquare,
  ArrowRightLeft,
  Hourglass,
  GitFork,
  Network,
  Check,
  RotateCcw,
  UserRoundPlus,
} from 'lucide-react'
import type { Action, Panel, Project, Status } from './types'
import { OfficeArt } from './OfficeArt'
import { Desk } from './Avatar'
import { status, assignment, statuses, label, live } from './model'
import type { WorkspacePrefs } from './preferences'
type Point = { x: number; y: number }
type Link = {
  a: string
  b: string
  kind: 'message' | 'handoff' | 'dependency' | 'delegation'
  id: string
  description: string
}
type Props = {
  p: Project
  act: Action
  open: (x: Panel) => void
  ui: WorkspacePrefs
  focusMode: boolean
  toggleFocus: () => void
}
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(n, min))
const kinds = ['message', 'handoff', 'dependency', 'delegation'] as const
const colors = { message: '#8163d6', handoff: '#209e96', dependency: '#ac7944', delegation: '#4977c8' }
const icons = { message: MessageSquare, handoff: ArrowRightLeft, dependency: Hourglass, delegation: GitFork }
function connections(p: Project, show: Set<string>) {
  const links = new Map<string, Link>()
  const add = (link: Link) => {
    const key = [link.a, link.b].sort().join('/')
    if (show.has(link.kind) && link.a !== link.b && !links.has(key)) links.set(key, link)
  }
  for (const t of p.tasks.filter(live)) {
    for (const d of t.deps) {
      const pre = p.tasks.find((k) => k.id === d && k.status !== 'completed')
      if (pre && pre.parent !== t.id)
        add({
          a: pre.worker,
          b: t.worker,
          kind: 'dependency',
          id: t.id + '|' + pre.id,
          description: label(p, t.worker) + ' is waiting on ' + label(p, pre.worker) + ' · ' + pre.title,
        })
    }
  }
  for (const m of p.messages) {
    if (m.from)
      add({
        a: m.from,
        b: m.to,
        kind: m.kind === 'handoff' ? 'handoff' : 'message',
        id: m.id,
        description: label(p, m.from) + ' → ' + label(p, m.to) + ' · ' + m.text,
      })
  }
  for (const t of p.tasks.filter(live)) {
    const parent = p.tasks.find((x) => x.id === t.parent)
    if (parent)
      add({
        a: parent.worker,
        b: t.worker,
        kind: 'delegation',
        id: t.id,
        description: label(p, parent.worker) + ' delegated to ' + label(p, t.worker) + ' · ' + t.title,
      })
  }
  return [...links.values()]
}
function position(i: number, n: number): Point {
  if (n === 1) return { x: 50, y: 53 }
  if (n === 2) return { x: 28 + 44 * i, y: 53 }
  if (n === 3)
    return [
      { x: 50, y: 34 },
      { x: 23, y: 73 },
      { x: 77, y: 73 },
    ][i]
  if (n === 4) return { x: i % 2 === 0 ? 26 : 74, y: i < 2 ? 34 : 75 }
  if (n === 5)
    return [
      { x: 50, y: 54 },
      { x: 20, y: 34 },
      { x: 80, y: 34 },
      { x: 20, y: 75 },
      { x: 80, y: 75 },
    ][i]
  const rows = Math.ceil(n / 3)
  return {
    x: [18, 50, 82][i % 3],
    y: (rows === 2 ? 34 : 25) + ((rows === 2 ? 41 : 59) * Math.floor(i / 3)) / (rows - 1),
  }
}
export function Pill({ value }: { value: Status }) {
  return (
    <span className={'pill ' + value}>
      <i />
      {statuses[value]}
    </span>
  )
}
function path(a: Point, b: Point, w: number, h: number) {
  const x = b.x - a.x,
    y = b.y - a.y
  const dx = Math.sign(x),
    dy = Math.sign(y)
  if (Math.abs(x) < w * 0.76) {
    const ay = a.y + dy * (h / 2 - 2),
      by = b.y - dy * (h / 2 - 3)
    return {
      d: `M ${a.x} ${ay} C ${a.x} ${(ay + by) / 2} ${b.x} ${(ay + by) / 2} ${b.x} ${by}`,
      x: (a.x + b.x) / 2,
      y: (ay + by) / 2,
    }
  }
  const ax = a.x + dx * w * 0.32,
    bx = b.x - dx * w * 0.32,
    ay = a.y - h * 0.055,
    by = b.y - h * 0.055
  const mid = (ax + bx) / 2,
    r = Math.min(24, Math.abs(ax - bx) * 0.4, Math.abs(ay - by) * 0.45)
  const d =
    Math.abs(y) < 25
      ? `M ${ax} ${ay} L ${bx} ${by}`
      : `M${ax} ${ay} H${mid - r * dx} Q${mid} ${ay} ${mid} ${ay + dy * r} V${by - dy * r} Q${mid} ${by} ${mid + r * dx} ${by} H${bx}`
  return { x: mid, y: (ay + by) / 2, d }
}
export function Office({ p, act, open, ui, focusMode, toggleFocus }: Props) {
  const { prefs, theme, view: saveView } = ui
  const room = prefs.room === 'auto' ? (theme === 'dark' ? 'night' : 'day') : prefs.room
  const saved = prefs.projectViews[p.id] || {}

  const view = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 960, height: 720 })
  const zoom = saved.zoom ?? 1
  const [menu, setMenu] = useState(false)
  const show = new Set<string>(kinds.filter((k) => !saved.hiddenLayers?.includes(k)))
  const [drag, setDrag] = useState<{ id: string; pos: Point } | null>(null)
  const [focus, setFocus] = useState('')
  const pointer = useRef<{ id: string; x: number; y: number; start: Point; moved: boolean } | null>(null)
  useLayoutEffect(() => {
    const el = view.current!
    const ro = new ResizeObserver(([e]) => setSize(e.contentRect))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const workers = p.workers.filter((w) => !w.archived).sort((a, b) => Number(!!b.lead) - Number(!!a.lead))
  const rows = Math.max(2, Math.ceil(workers.length / 3))
  const scale = Math.min(1.17, Math.max(0.71, Math.min(size.width / 855, size.height / 690))) * zoom
  const width = Math.max(size.width, workers.length <= 1 ? 310 : workers.length === 2 ? 450 : 585)
  const height = Math.max(size.height, rows <= 2 ? 606 : rows * 365 + 120)
  const space = { width: Math.max(size.width, width * zoom), height: Math.max(size.height, height * zoom) }
  const w = 198 * scale,
    h = (prefs.labels === 'both' ? 213 : 194) * scale
  const coords = new Map<string, Point>()
  workers.forEach((worker, index) => {
    const { x, y } = drag?.id === worker.id ? drag.pos : worker.pos || position(index, workers.length)
    coords.set(worker.id, { x: (space.width * x) / 100, y: (space.height * y) / 100 })
  })
  const paths = connections(p, show)
    .filter((l) => coords.has(l.a) && coords.has(l.b) && show.has(l.kind))
    .map((l) => ({ ...l, ...path(coords.get(l.a)!, coords.get(l.b)!, w, h) }))
  function down(e: PointerEvent, id: string) {
    if (e.button !== 0) return
    const start = coords.get(id)!
    pointer.current = { id, start, x: e.clientX, y: e.clientY, moved: false }
    e.currentTarget.setPointerCapture(e.pointerId)
    setMenu(false)
  }
  function move(e: PointerEvent) {
    const a = pointer.current
    if (!a || !e.currentTarget.hasPointerCapture(e.pointerId)) return
    const dx = e.clientX - a.x,
      dy = e.clientY - a.y
    if (!a.moved && Math.hypot(dx, dy) < 5) return
    a.moved = true
    setDrag({
      id: a.id,
      pos: {
        x: (clamp(a.start.x + dx, w / 2, space.width - w / 2) * 100) / space.width,
        y: (clamp(a.start.y + dy, h / 2 + 10, space.height - h / 2 - 10) * 100) / space.height,
      },
    })
  }
  function up() {
    if (pointer.current?.moved && drag)
      act('move', { id: drag.id, ...drag.pos })
        .catch(() => {})
        .finally(() => setTimeout(() => setDrag(null), 130))
    else setDrag(null)
  }
  function changeZoom(z: number, fit = false) {
    const next = clamp(Math.round(z * 10) / 10, 0.7, 1.8)
    const el = view.current!,
      left = (el.scrollLeft + size.width / 2) / space.width,
      top = (el.scrollTop + size.height / 2) / space.height
    saveView(p.id, { zoom: next })
    requestAnimationFrame(() => {
      el.scrollLeft = fit ? 0 : el.scrollWidth * left - size.width / 2
      el.scrollTop = fit ? 0 : el.scrollHeight * top - size.height / 2
    })
  }
  const seen = useRef(new Set([...p.messages, ...p.tasks].map((m) => m.id)))
  useEffect(() => {
    for (const m of [...p.messages, ...p.tasks]) seen.current.add(m.id)
  }, [p.messages, p.tasks])
  return (
    <section className="office" data-room={room}>
      <div className="pan" ref={view} onClick={() => setMenu(false)}>
        <div style={{ ...space, position: 'relative', overflow: 'hidden' }}>
          {room !== 'plain' && <OfficeArt key={room} night={room === 'night'} />}
          <svg aria-hidden width="100%" height="100%" className="routes">
            {paths.map((l) => (
              <g key={l.id} opacity={focus && l.a !== focus && l.b !== focus ? 0.25 : 1}>
                <path
                  d={l.d}
                  stroke={room === 'night' || (room === 'plain' && theme === 'dark') ? '#211f34' : '#fffbf5'}
                  strokeWidth={5}
                  opacity=".8"
                />
                <path
                  d={l.d}
                  stroke={colors[l.kind]}
                  strokeDasharray={l.kind === 'handoff' ? '0' : l.kind === 'message' ? '6 7' : '2 6'}
                  strokeWidth={2.3}
                />
                {prefs.motion && !seen.current.has(l.id) && l.kind !== 'dependency' && (
                  <circle r={5} fill={colors[l.kind]}>
                    <animateMotion path={l.d} dur="1s" repeatCount="1" />
                  </circle>
                )}
              </g>
            ))}
          </svg>
          {paths.map((l) => {
            const Icon = icons[l.kind]
            return (
              <button
                className="route"
                key={l.id}
                style={{
                  left: l.x,
                  top: l.y,
                  color: colors[l.kind],
                  opacity: focus && l.a !== focus && l.b !== focus ? 0.35 : 1,
                }}
                onClick={() =>
                  open({
                    kind: ['dependency', 'delegation'].includes(l.kind) ? 'task' : 'message',
                    id: l.id.split('|')[0],
                  })
                }
                title={l.description}
                aria-label={l.description}
              >
                <Icon size={15} />
              </button>
            )
          })}
          {!workers.length && (
            <div className="empty-office">
              <UserRoundPlus size={32} />
              <h2>Start with one agent</h2>
              <p>Create a new Codex thread or bring in a conversation from this repository.</p>
              <button className="btn primary" onClick={() => open({ kind: 'worker' })}>
                <Plus size={16} /> Add agent
              </button>
            </div>
          )}
          {workers.map((worker) => {
            const s = status(p, worker),
              t = assignment(p, worker)
            const pos = coords.get(worker.id)!
            const issue = p.issues.find((i) => i.worker === worker.id && !i.closed)
            const waiting = t?.deps
              .map((k) => p.tasks.find((x) => x.id === k && x.status !== 'completed'))
              .filter(Boolean)[0]
            const event = p.events.find((e) => e.worker === worker.id)
            return (
              <div
                key={worker.id}
                className={'station' + (drag?.id === worker.id ? ' dragging' : '')}
                style={{ left: pos.x, top: pos.y, transform: 'translate(-50%, -50%) scale(' + scale + ')' }}
                onMouseEnter={() => setFocus(worker.id)}
                onMouseLeave={() => setFocus('')}
              >
                <button
                  className="select-agent"
                  aria-label={'Open ' + worker.name + ' · ' + worker.role}
                  title={worker.role + ' · ' + (t?.title || 'No active task')}
                  onPointerDown={(e) => down(e, worker.id)}
                  onPointerMove={move}
                  onPointerUp={up}
                  onPointerCancel={() => {
                    pointer.current = null
                    setDrag(null)
                  }}
                  onClick={(e) => {
                    if (e.detail === 0 || !pointer.current?.moved) open({ kind: 'thread', id: worker.id })
                    pointer.current = null
                  }}
                >
                  <div className="desk">
                    <Desk skin={worker.skin} pulse={prefs.motion ? event?.id : undefined} />
                  </div>
                  <div className={'worker-tag ' + (issue ? 'attention' : '')}>
                    <div>
                      <strong>
                        {worker.name}
                        {worker.lead && <Crown size={14} strokeWidth={2.2} />}
                      </strong>
                      <Pill value={s} />
                    </div>
                    {prefs.labels === 'both' && <small>{worker.role}</small>}
                    <span>
                      {prefs.labels === 'role'
                        ? worker.role
                        : t?.title ||
                          (worker.run
                            ? 'Reviewing message'
                            : prefs.labels === 'both'
                              ? 'No active task'
                              : worker.role)}
                    </span>
                  </div>
                </button>
                {issue && (
                  <button
                    className="thought"
                    aria-label={issue.title}
                    onClick={() => open({ kind: 'issue', id: issue.id })}
                  >
                    !
                  </button>
                )}
                {waiting && !issue && (
                  <button
                    className="thought wait"
                    title={'Waiting for ' + label(p, waiting.worker)}
                    onClick={() => open({ kind: 'task', id: waiting.id })}
                  >
                    <Hourglass size={15} />
                  </button>
                )}
              </div>
            )
          })}
        </div>
      </div>
      <div className="zoom tools">
        <button title="Zoom out" onClick={() => changeZoom(zoom - 0.1)} disabled={zoom <= 0.7}>
          <Minus size={16} />
        </button>
        <button className="zoom-label" title="Reset zoom" onClick={() => changeZoom(1)}>
          {Math.round(zoom * 100)}%
        </button>
        <button title="Zoom in" onClick={() => changeZoom(zoom + 0.1)} disabled={zoom >= 1.8}>
          <Plus size={16} />
        </button>
        <b />
        <button
          title="Fit to view"
          onClick={() => {
            changeZoom(1, true)
          }}
        >
          <Maximize size={15} />
        </button>
        <button title={focusMode ? 'Exit focus mode' : 'Focus mode'} onClick={toggleFocus}>
          {focusMode ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </button>
      </div>
      <div className="tools layers">
        <button
          className="customize-office"
          aria-label="Customize workspace"
          title="Customize workspace"
          onClick={() => open({ kind: 'settings', tab: 'workspace' })}
        >
          <Settings2 size={16} />
        </button>
        <b />
        <button className={menu ? 'picked' : ''} onClick={() => setMenu(!menu)} title="Connection settings">
          <Network size={16} />
          <span>Connections</span>
        </button>
        {menu && (
          <div className="layer-pop">
            {kinds.map((k, i) => {
              const Icon = icons[k]
              return (
                <button
                  key={k}
                  onClick={() => {
                    const set = new Set(show)
                    if (set.has(k)) set.delete(k)
                    else set.add(k)
                    saveView(p.id, { hiddenLayers: kinds.filter((x) => !set.has(x)) })
                  }}
                >
                  <Icon size={16} color={colors[k]} />
                  {['Messages', 'Handoffs', 'Dependencies', 'Delegation'][i]}
                  {show.has(k) && <Check size={15} />}
                </button>
              )
            })}
            <hr />
            <button
              onClick={() => {
                act('move', { reset: true }).catch(() => {})
                setMenu(false)
              }}
            >
              <RotateCcw size={15} />
              Reset desks
            </button>
          </div>
        )}
      </div>
    </section>
  )
}
