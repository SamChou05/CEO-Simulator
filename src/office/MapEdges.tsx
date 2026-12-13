import { memo, useId, useLayoutEffect, useRef, type CSSProperties } from 'react'
import { CircleAlert, CirclePause, Inbox, Workflow } from 'lucide-react'
import { useLinkPreview } from './LinkPreview'
import type { MissionScope } from '../missions/scope'
import type { Panel, Project } from '../types'
import type { Link } from './connections'
import { colors, icons, TrafficMarker } from './Routes'
import { useMapLook } from './MapAppearance'
import { senderColors, useMapAccents } from './mapAccents'
import { flightMs, useTraffic } from './traffic'
import type { mapRoutes } from './mapLayout'

const palette = {
  ...colors,
  ...senderColors,
  theme: 'var(--accent)',
  ready: '#197da9',
  paused: '#77798b',
  review: '#ba6c0d',
}

// A planned update or standing rule pointing the other way must never look
// like a reply to a message or a reciprocal work dependency.
function category(link: Link) {
  if (link.rule) return 'rule'
  if (link.kind === 'planned') return 'planned'
  return link.message ? 'exchange' : 'work'
}
function reverse(links: Link[]) {
  const [first] = links
  return links.find((link) => link.a === first.b && link.b === first.a && category(link) === category(first))
}

const edgeIcon = (link: Link) => (link.rule ? Workflow : link.inbox ? Inbox : icons[link.kind])
const labels = {
  delegation: 'Delegated',
  dependency: 'Blocks',
  handoff: 'Handoff',
  message: 'Message',
  planned: 'One-time update',
}
const dashes = {
  message: '5 5',
  dependency: '3 4',
  planned: '1 5',
  handoff: undefined,
  delegation: undefined,
}

function label(link: Link) {
  if (link.rule) return 'Rule'
  if (link.reassigned) return 'Reassigned'
  if (link.kind === 'dependency' && link.state.startsWith('Prerequisite cancelled')) return 'Cancelled'
  if (link.waits?.some((edge) => edge.relation === 'Shared files')) return 'Shared files'
  if (link.reply) return 'Reply'
  if (link.message?.kind === 'question') return 'Question'
  return labels[link.kind]
}

// Use the inspector's ranked, scoped links. Keep the tooltip and accessible
// name to four lines even when the pair has years of receipts.
function edgeTitle(links: Link[]) {
  const shown = links.length > 4 ? links.slice(0, 3) : links
  const lines = shown.map((link) =>
    [
      link.heading,
      link.pending,
      link.state,
      link.accountWait,
      (link.inbox || link.pending === 'Unanswered') && link.receipt?.text,
    ]
      .filter(Boolean)
      .join(' · '),
  )
  if (links.length > shown.length) lines.push(links.length - shown.length + ' more links')
  return lines.join('\n')
}

type EdgesProps = {
  p: Project
  motion: boolean
  open?: (panel: Panel) => void
  scope?: MissionScope
  previews?: boolean
  playback?: { token: string; duration: number }
  inspectorId?: string
  routes: ReturnType<typeof mapRoutes>
  selected?: string
  direct?: ReadonlySet<string>
  freeze?: () => void
  inspect: (key: string, edge?: HTMLButtonElement) => void
}

export const MapEdges = memo(function MapEdges({
  routes,
  selected,
  direct,
  inspect,
  p,
  motion,
  playback,
  scope,
  open,
  previews,
  freeze,
  inspectorId,
}: EdgesProps) {
  const { badges = 'labels', messageColor = 'type' } = useMapLook()
  const { sender } = useMapAccents()
  const ink = (link: Link): keyof typeof palette => {
    const base = link.rule ?? link.kind
    if (messageColor === 'type' || category(link) === 'work') return base
    if (
      link.rule === 'review' ||
      link.pending === 'Blocked' ||
      link.inbox ||
      link.receipt?.state === 'failed'
    )
      return 'review'
    if (link.rule === 'paused' || link.queuePaused) return 'paused'
    return messageColor === 'theme' ? 'theme' : (sender(link.a) ?? base)
  }
  const { trigger, preview } = useLinkPreview(p, routes, !!previews, scope, open)
  const marker = useId()
  const traffic = useTraffic(p, motion && !p.storageHold, routes)
  const canvas = useRef<SVGSVGElement>(null)
  const moving = traffic.size > 0
  useLayoutEffect(() => {
    const svg = canvas.current
    const stage = svg?.parentElement
    if (!moving || !svg || !stage) return
    // Only the packet adapts to zoom. Its path and endpoints remain in
    // board coordinates, even when zoom changes during a delivery.
    const resize = () => {
      const zoom = svg.getScreenCTM()?.a || 1
      svg.style.setProperty('--packet-size', String(Math.min(2.5, Math.max(0.6, 1 / zoom))))
    }
    resize()
    const observer = new MutationObserver(resize)
    observer.observe(stage, { attributeFilter: ['style'] })
    return () => observer.disconnect()
  }, [moving])
  // Selected badges come first for keyboard users. Draw their lines last so
  // a crossing or a shared lane cannot cover the selected route.
  const lines = direct
    ? [...routes.filter((r) => !direct.has(r.key)), ...routes.filter((r) => direct.has(r.key))]
    : routes
  return (
    <>
      <svg ref={canvas} className="team-map-lines" width="100%" height="100%" aria-hidden>
        <defs>
          {Object.entries(palette).map(([kind, color]) => (
            <marker
              key={kind}
              id={marker + kind}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="5"
              markerHeight="5"
              orient="auto-start-reverse"
            >
              <path d="M0,0 L10,5 L0,10 Z" fill={color} />
            </marker>
          ))}
        </defs>
        {lines.map(({ key, links, route, badge, source, target }, index) => {
          const [first] = links
          const color = palette[ink(first)]
          const back = reverse(links)
          // At each end, match the color of the incoming arrow. User-space
          // coordinates work even on strictly vertical or horizontal paths.
          const mix =
            messageColor === 'sender' && back && category(first) !== 'work' && ink(first) !== ink(back)
              ? marker + '-mix-' + index
              : undefined
          const priority = direct?.has(key)
          const deliveries = moving ? links.filter((link) => traffic.has(link.key)) : []
          return (
            <g
              key={key}
              data-direct={priority}
              data-packets={
                deliveries.length && deliveries.every((link) => link.message) ? deliveries.length : undefined
              }
            >
              {mix && back && (
                <linearGradient
                  id={mix}
                  gradientUnits="userSpaceOnUse"
                  x1={source.x}
                  y1={source.y}
                  x2={target.x}
                  y2={target.y}
                >
                  <stop offset="42%" stopColor={palette[ink(back)]} />
                  <stop offset="58%" stopColor={color} />
                </linearGradient>
              )}
              {priority && <path d={route.d} fill="none" stroke="var(--bg)" strokeWidth={6} />}
              <path
                d={route.d}
                fill="none"
                stroke={mix ? 'url(#' + mix + ')' : color}
                strokeWidth={selected === key ? 3 : priority ? 2.5 : 2}
                strokeDasharray={first.rule ? '9 4 2 4' : dashes[first.kind]}
                strokeLinecap={first.kind === 'planned' ? 'round' : undefined}
                markerStart={back && 'url(#' + marker + ink(back) + ')'}
                markerEnd={'url(#' + marker + ink(first) + ')'}
              />
              {badge && (badge.x !== route.x || badge.y !== route.y) && (
                <line x1={badge.x} x2={route.x} y1={badge.y} y2={route.y} stroke={color} />
              )}
              <path
                d={route.d}
                className="team-map-hit"
                onPointerDown={freeze}
                onClick={() => inspect(key)}
              />
              {motion && (
                <TrafficMarker
                  links={links}
                  path={route.d}
                  traffic={traffic}
                  color={messageColor === 'type' ? undefined : (link) => palette[ink(link)]}
                />
              )}
              {playback && (
                <circle
                  key={playback.token + playback.duration}
                  className="map-replay-pulse"
                  r={6}
                  fill="var(--surface)"
                  stroke={color}
                  strokeWidth={3}
                  style={{
                    offsetPath: 'path("' + route.d + '")',
                    animationDuration: playback.duration + 'ms',
                  }}
                />
              )}
            </g>
          )
        })}
      </svg>
      {preview}
      {routes.map(({ key, links, badge }) => {
        if (!badge) return null
        const [first, second] = links
        // Carry the pulse past a wide label without lighting up a different
        // receipt, rule or warning on a shared connection.
        const delivery = links.length === 1 && traffic.get(first.key)
        const Icon =
          first.queuePaused || first.rule === 'paused'
            ? CirclePause
            : first.rule === 'review' || first.pending === 'Blocked'
              ? CircleAlert
              : edgeIcon(first)
        const text = label(first)
        const Extra =
          links.length === 2 && (second.message || second.kind === 'planned') ? edgeIcon(second) : undefined
        const compact = badge.half < 63 || links.length > 1
        const caption =
          first.kind === 'planned' && compact
            ? 'One-time'
            : first.inbox
              ? compact
                ? 'Answer'
                : first.receipt?.text
              : first.rule === 'review'
                ? 'Review'
                : first.queuePaused || first.rule === 'paused'
                  ? 'Paused'
                  : first.pending && first.pending !== 'Unanswered'
                    ? first.pending
                    : text
        const receipt =
          !first.pending &&
          !first.queuePaused &&
          links.length === 1 &&
          badge.half > 63 &&
          first.receipt?.text &&
          first.receipt.text.length <= 9
            ? first.receipt.text
            : undefined
        const title = edgeTitle(links)
        const count = links.length > 99 ? '99+' : String(links.length)
        const hint =
          badges === 'counts'
            ? links.length + (links.length === 1 ? ' link' : ' links') + '\n' + title
            : title
        return (
          <button
            type="button"
            className="team-map-link"
            data-pair-key={key}
            data-direct={direct?.has(key)}
            data-kind={first.kind}
            data-rule={first.rule}
            data-badges={badges}
            data-inbox={first.inbox}
            data-pending={first.pending}
            data-receipt={receipt}
            data-small={badge.half < 71}
            key={key}
            style={
              {
                left: badge.x,
                top: badge.y,
                maxWidth: badge.half * 2,
                '--edge': first.inbox || first.pending === 'Blocked' ? undefined : palette[ink(first)],
              } as CSSProperties
            }
            aria-label={(first.kind === 'planned' ? 'Planned' : text) + ' · ' + hint}
            aria-controls={inspectorId}
            aria-description={
              inspectorId ? 'Enter opens connection details. Escape returns here.' : undefined
            }
            aria-pressed={selected === key}
            {...trigger({ key, links }, hint, freeze)}
            onClick={(e) => inspect(key, e.detail === 0 ? e.currentTarget : undefined)}
          >
            {delivery && (
              <span
                aria-hidden
                key={delivery.event}
                className="team-map-delivery"
                style={{ animationDuration: flightMs + 'ms' }}
              />
            )}
            {badges === 'counts' ? (
              <span aria-hidden>{count}</span>
            ) : (
              (badges === 'icons' || badge.half !== 45 || text.length < 9) && (
                <Icon size={first.inbox ? 16 : 14} aria-hidden />
              )
            )}
            {badges === 'labels' && badge.half > 20 && (
              <>
                <span>{caption}</span>
                {receipt && <b>{receipt}</b>}
                {badge.half >= 63 && links.length > 1 && (
                  <b>
                    {Extra ? (
                      <Extra size={13} color={second.inbox ? 'var(--inbox)' : palette[ink(second)]} />
                    ) : links.length > 100 ? (
                      '99+'
                    ) : (
                      '+' + (links.length - 1)
                    )}
                  </b>
                )}
              </>
            )}
          </button>
        )
      })}
    </>
  )
})
