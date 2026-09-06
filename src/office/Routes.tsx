import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRightLeft,
  CalendarClock,
  Check,
  CheckCheck,
  CircleAlert,
  Clock3,
  GitFork,
  Hourglass,
  MessageCircleQuestionMark,
  MessageSquare,
  Send,
} from 'lucide-react'
import type { Panel, Project } from '../types'
import type { Pair } from './connections'
import type { routeLayout } from './layout'
import './receipts.css'

const colors = { message: '#8163d6', handoff: '#209e96', dependency: '#ac7944', delegation: '#4977c8' }
const icons = { message: MessageSquare, handoff: ArrowRightLeft, dependency: Hourglass, delegation: GitFork }
export { icons, colors }
const receipts = {
  sent: Send,
  received: Check,
  acted: CheckCheck,
  failed: CircleAlert,
  retry: Clock3,
  queued: Clock3,
  deferred: CalendarClock,
  reply: MessageCircleQuestionMark,
}

type Paths = ReturnType<typeof routeLayout>
type Open = (panel: Panel) => void

// Compare snapshots, not mounted icons. Switching layers, projects or focus
// must not replay old traffic. A CSS motion path starts at insertion time.
export function useTraffic(p: Project, motion: boolean, paths: Pair[]) {
  const seen = useRef<Set<string> | null>(null)
  const [traffic, setTraffic] = useState(new Set<string>())
  const keys = useMemo(
    () =>
      new Set([
        // A send may wait indefinitely, even with an attempt reserved during
        // bind. Only the coordinator's receipt confirms delivery.
        ...p.messages
          .filter((m) => m.state === 'received' && !m.dismissed && !m.failed)
          .map((m) => 'message:' + m.id),
        ...p.tasks.map((t) => 'delegation:' + t.id),
      ]),
    [p.messages, p.tasks],
  )
  useLayoutEffect(() => {
    const previous = seen.current
    seen.current = keys
    if (!previous || (previous === keys && !traffic.size)) return
    const live = motion && !p.demo && !matchMedia('(prefers-reduced-motion: reduce)').matches
    const visible = new Set(live ? paths.flatMap(({ links }) => links.map((l) => l.key)) : [])
    const next = new Set([...visible].filter((k) => keys.has(k) && !previous.has(k)))
    if (next.size) setTraffic(next)
    else if (traffic.size && [...traffic].some((k) => !visible.has(k) || !keys.has(k)))
      setTraffic(new Set([...traffic].filter((k) => visible.has(k) && keys.has(k))))
  })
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
  const traffic = useTraffic(p, motion, paths)
  const faded = (pair: Pair) => focus && pair.links[0].a !== focus && pair.links[0].b !== focus
  return (
    <>
      <svg aria-hidden width="100%" height="100%" className="routes">
        {paths.map((pair) => {
          const { route, badge, links } = pair
          const [first] = links
          const { kind } = first
          const moving = motion && links.find((l) => traffic.has(l.key))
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
        const { links, badge, caption } = pair
        if (!badge) return null
        const [first] = links
        const pending = links.filter(
          (l) => l.receipt?.state === 'deferred' && !l.message?.reservedFor && !l.message?.deliveryHold,
        ).length
        const reserved = links.filter((l) => l.receipt?.state === 'deferred' && l.message?.reservedFor).length
        const held = links.filter((l) => l.receipt?.state === 'deferred' && l.message?.deliveryHold).length
        const state = first.receipt?.state
        const Icon = state ? receipts[state] : icons[first.kind]
        const many = links.length > 1
        const title = [
          many && links.length + ' connections',
          first.heading,
          first.state,
          state === 'reply' && first.receipt?.text,
          many && pending > 0 && pending + ' for next assignment',
          many && reserved > 0 && reserved + ' reserved for specific tasks',
          many && held > 0 && held + ' on hold',
          !many && first.detail,
        ]
          .filter(Boolean)
          .join(' · ')
        return (
          <button
            className="route"
            data-receipt={state}
            data-caption={caption}
            data-kind={first.kind}
            key={pair.key}
            style={{
              left: badge.x,
              top: badge.y,
              color: state ? undefined : colors[first.kind],
              opacity: faded(pair) ? 0.35 : 1,
            }}
            onClick={() => (many ? choose(pair.key) : open(first.target))}
            aria-haspopup={many ? 'dialog' : undefined}
            title={title}
            aria-label={title}
          >
            <Icon size={state ? 16 : 15} strokeWidth={state ? 2.35 : 2} />
            {many && <span aria-hidden>{links.length > 99 ? '99+' : links.length}</span>}
          </button>
        )
      })}
    </>
  )
}
