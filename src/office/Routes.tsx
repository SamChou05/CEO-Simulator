import { useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowRightLeft,
  ChevronRight,
  Clock3,
  GitFork,
  Hourglass,
  MessageSquare,
  Network,
  X,
} from 'lucide-react'
import type { Panel, Project } from '../types'
import { pendingAssignment } from '../messageDelivery'
import type { Pair } from './connections'
import type { routeLayout } from './layout'

const colors = { message: '#8163d6', handoff: '#209e96', dependency: '#ac7944', delegation: '#4977c8' }
const icons = { message: MessageSquare, handoff: ArrowRightLeft, dependency: Hourglass, delegation: GitFork }
export { icons, colors }
type Paths = ReturnType<typeof routeLayout>
type Open = (panel: Panel) => void

// Compare snapshots, not mounted icons. Switching layers, projects or focus
// must not replay old traffic. A CSS motion path starts at insertion time.
function useTraffic(p: Project, motion: boolean) {
  const seen = useRef<Set<string> | null>(null)
  const [traffic, setTraffic] = useState(new Set<string>())
  useLayoutEffect(() => {
    const keys = new Set([
      ...p.messages
        .filter((m) => !m.dismissed && !m.failed && !pendingAssignment(m))
        .map((m) => 'message:' + m.id),
      ...p.tasks.map((t) => 'delegation:' + t.id),
    ])
    const previous = seen.current
    seen.current = keys
    if (!previous || !motion || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const next = new Set([...keys].filter((k) => !previous.has(k)))
    if (next.size) setTraffic(next)
  }, [p.messages, p.tasks, motion])
  useLayoutEffect(() => {
    if (!traffic.size) return
    const timer = setTimeout(() => setTraffic(new Set()), 950)
    return () => clearTimeout(timer)
  }, [traffic])
  return traffic
}
type RouteProps = {
  paths: Paths
  p: Project
  motion: boolean
  dark: boolean
  focus: string
  open: Open
  choose: (key: string) => void
}
export function Routes({ paths, p, motion, dark, focus, open, choose }: RouteProps) {
  const traffic = useTraffic(p, motion)
  const faded = (pair: Pair) => focus && pair.links[0].a !== focus && pair.links[0].b !== focus
  return (
    <>
      <svg aria-hidden width="100%" height="100%" className="routes">
        {paths.map((pair) => {
          const { route, badge, links } = pair
          const [first] = links
          const { kind } = first
          const moving = motion && links.find((l) => !l.pending && traffic.has(l.key))
          const stem = badge && (route.vertical ? badge.x !== route.x : badge.y !== route.y)
          return (
            <g key={pair.key} opacity={faded(pair) ? 0.25 : 1}>
              <path d={route.d} stroke={dark ? '#211f34' : '#fffbf5'} strokeWidth={5} opacity=".8" />
              <path
                d={route.d}
                stroke={colors[kind]}
                strokeDasharray={kind === 'handoff' ? '0' : kind === 'message' ? '6 7' : '2 6'}
                strokeWidth={2.3}
              />
              {stem && (
                <line
                  x1={route.x}
                  y1={route.y}
                  x2={badge.x}
                  y2={badge.y}
                  stroke={colors[kind]}
                  strokeWidth={1.5}
                />
              )}
              {moving && (
                <circle
                  key={moving.key}
                  className="office-traffic"
                  r={5}
                  fill={colors[moving.kind]}
                  style={{
                    offsetPath: 'path("' + route.d + '")',
                    animationDirection: moving.a === first.a ? 'normal' : 'reverse',
                  }}
                />
              )}
            </g>
          )
        })}
      </svg>
      {paths.map((pair) => {
        const { links, badge } = pair
        if (!badge) return null
        const [first] = links
        const pending = links.filter((l) => l.pending).length
        const Icon = pending === links.length ? Clock3 : icons[first.kind]
        const many = links.length > 1
        const title = many
          ? links.length +
            ' connections · ' +
            first.heading +
            (pending ? ' · ' + pending + ' for next assignment' : '')
          : first.heading + ' · ' + first.state + ' · ' + first.detail
        return (
          <button
            className="route"
            key={pair.key}
            style={{
              left: badge.x,
              top: badge.y,
              color: colors[first.kind],
              opacity: faded(pair) ? 0.35 : 1,
            }}
            onClick={() => (many ? choose(pair.key) : open(first.target))}
            aria-haspopup={many ? 'dialog' : undefined}
            title={title}
            aria-label={title}
          >
            <Icon size={15} />
            {many && <span aria-hidden>{links.length > 99 ? '99+' : links.length}</span>}
          </button>
        )
      })}
    </>
  )
}

export function ConnectionPicker({ pairs, close, open }: { pairs: Pair[]; close: () => void; open: Open }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  const links = pairs.flatMap((pair) => pair.links).sort((a, b) => (a.priority ?? 2) - (b.priority ?? 2))
  return (
    <dialog
      ref={ref}
      role="dialog"
      aria-label="Office connections"
      className="office-links"
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div>
        <div className="office-links-head">
          <Network size={17} />
          <strong>Connections</strong>
          <span>{links.length}</span>
          <button className="icon-btn" aria-label="Close connections" onClick={close}>
            <X size={16} />
          </button>
        </div>
        <div className="office-links-list">
          {!links.length && <p>No visible connections.</p>}
          {links.map((l) => {
            const Icon = l.pending ? Clock3 : icons[l.kind]
            return (
              <button
                key={l.key}
                onClick={() => {
                  ref.current?.close()
                  close()
                  open(l.target)
                }}
              >
                <Icon size={16} color={colors[l.kind]} />
                <span>
                  <strong>{l.heading}</strong>
                  <small>{l.state}</small>
                  <span>{l.detail}</span>
                </span>
                <ChevronRight size={14} />
              </button>
            )
          })}
        </div>
      </div>
    </dialog>
  )
}
