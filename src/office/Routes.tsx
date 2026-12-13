import { Fragment } from 'react'
import {
  ArrowRightLeft,
  CalendarClock,
  Check,
  CheckCheck,
  CircleAlert,
  CirclePause,
  Clock3,
  GitFork,
  Hourglass,
  Inbox,
  MailClock,
  MessageCircleQuestionMark,
  MessageSquare,
  Send,
} from 'lucide-react'
import type { Panel, Project } from '../types'
import type { Pair } from './connections'
import type { routeLayout } from './layout'
import { flightMs, useTraffic } from './traffic'
import './receipts.css'
import './traffic.css'

const colors = {
  message: '#8163d6',
  handoff: '#209e96',
  dependency: '#ac7944',
  delegation: '#4977c8',
  planned: 'light-dark(#954873, #eaaace)',
}
const icons = {
  message: MessageSquare,
  handoff: ArrowRightLeft,
  dependency: Hourglass,
  delegation: GitFork,
  planned: MailClock,
}
export { icons, colors }
const receipts = {
  sent: Send,
  received: Check,
  acted: CheckCheck,
  failed: CircleAlert,
  retry: Clock3,
  queued: Clock3,
  held: Clock3,
  deferred: CalendarClock,
  reply: MessageCircleQuestionMark,
}

type Paths = ReturnType<typeof routeLayout>
type Open = (panel: Panel) => void

// A single path can represent messages travelling in both directions.
// Reverse both the motion and the arrow when the leading link points back.
export function TrafficMarker({
  links,
  path,
  traffic,
  color,
}: {
  links: Pair['links']
  path: string
  traffic: ReturnType<typeof useTraffic>
  color?: (link: Pair['links'][number]) => string
}) {
  if (!traffic.size) return null
  const moving = links.filter((link) => traffic.has(link.key))
  // Rotate the lane offset with the arrow, so opposing deliveries pass on
  // different sides even on curved and vertical segments.
  return moving.map((link) => {
    const forward = link.a === links[0].a
    const ink = color?.(link) ?? colors[link.kind]
    const offsetPath = 'path("' + path + '")'
    const animationDuration = flightMs + 'ms'
    const animationDirection = forward ? 'normal' : 'reverse'
    return (
      <Fragment key={traffic.get(link.key)?.event}>
        <path
          className="office-traffic-trail"
          d={path}
          pathLength={100}
          fill="none"
          stroke={ink}
          strokeWidth={6}
          strokeLinecap="round"
          data-reverse={!forward}
          style={{ animationDirection, animationDuration }}
        />
        <circle
          className="office-traffic-arrival"
          fill={ink}
          fillOpacity={0.22}
          stroke={ink}
          strokeWidth={2}
          style={{ offsetPath, offsetDistance: forward ? '100%' : '0%', animationDuration }}
        />
        <path
          className="office-traffic"
          d="M-8 -7 Q-9 -9 -7 -8 L9 -1 Q11 0 9 1 L-7 8 Q-9 9 -8 7 L-5 0 Z"
          fill={ink}
          stroke="var(--surface)"
          strokeWidth={2}
          strokeLinejoin="round"
          style={{
            offsetPath,
            offsetRotate: forward ? 'auto' : 'reverse',
            animationDirection,
            animationDuration,
            transform: moving.length > 1 ? 'translateY(8px)' : undefined,
          }}
        />
      </Fragment>
    )
  })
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
              {motion && <TrafficMarker links={links} path={route.d} traffic={traffic} />}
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
        const held = links.filter(
          (l) => l.receipt?.state === 'held' || (l.receipt?.state === 'deferred' && l.message?.deliveryHold),
        ).length
        const state = first.receipt?.state
        // A permission or hold can lead the bundle. Keep its icon, direction
        // and caption, and flag the question on the count instead.
        const inbox = links.find((l) => l.inbox)
        const Icon = first.inbox
          ? Inbox
          : first.queuePaused
            ? CirclePause
            : state
              ? receipts[state]
              : icons[first.kind]
        const many = links.length > 1
        const title = [
          many && links.length + ' connections',
          first.heading,
          first.state,
          state === 'reply' && first.receipt?.text,
          inbox && inbox !== first && [inbox.heading, inbox.state, inbox.receipt?.text].join(' · '),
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
            data-inbox={first.inbox ? 'primary' : inbox ? 'included' : undefined}
            data-queue-paused={first.queuePaused || undefined}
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
