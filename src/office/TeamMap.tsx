import {
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import {
  CirclePause,
  FolderGit2,
  GitFork,
  Inbox,
  Layers3,
  MessagesSquare,
  Network,
  PanelBottom,
  Search,
  Plus,
  UserRoundPlus,
  UserRoundSearch,
  X,
} from 'lucide-react'
import { unique } from '../records'
import { requestedPair, type MapRequest } from './mapMessage'
import { mapVisitKey, readMapVisit, useRememberMap, type Layer, type Selection } from './mapVisit'
import { displayRoster } from '../agentLabel'
import type { MissionScope } from '../missions/scope'
import type { Account, Project, Panel, Worker } from '../types'
import { connections, connectionOrder, type Link, type Pair } from './connections'
import { colors, icons, TrafficMarker } from './Routes'
import { useTraffic } from './traffic'
import { mapAccounts, MapAccounts, MapCard } from './MapCard'
import { MapFiles } from './MapFiles'
import { MapInspector } from './MapInspector'
import { mapLayout, mapRoutes } from './mapLayout'
import './team-map.css'

type Props = {
  p: Project
  accounts?: Account[]
  open: (panel: Panel) => void
  scope?: MissionScope
  request?: MapRequest
  onRequestHandled?: (found: boolean) => void
  starter?: ReactNode
  motion: boolean
}

const layers = { All: Layers3, Work: GitFork, Messages: MessagesSquare, Files: FolderGit2 }
const edgeIcon = (link: Link) => (link.inbox ? Inbox : icons[link.kind])
const labels = { delegation: 'Delegated', dependency: 'Blocks', handoff: 'Handoff', message: 'Message' }

function label(link: Link) {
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
    [link.heading, link.state, link.inbox && link.receipt?.text].filter(Boolean).join(' · '),
  )
  if (links.length > shown.length) lines.push(links.length - shown.length + ' more links')
  return lines.join('\n')
}

type EdgesProps = Pick<Props, 'p' | 'motion'> & {
  routes: ReturnType<typeof mapRoutes>
  selected?: string
  inspect: (key: string, edge?: HTMLButtonElement) => void
}

function Edges({ routes, selected, inspect, p, motion }: EdgesProps) {
  const marker = useId()
  const traffic = useTraffic(p, motion, routes)
  return (
    <>
      <svg className="team-map-lines" width="100%" height="100%" aria-hidden>
        <defs>
          {Object.entries(colors).map(([kind, color]) => (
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
        {routes.map(({ key, links, route, badge }) => {
          const [first] = links
          const color = colors[first.kind]
          return (
            <g key={key}>
              <path
                d={route.d}
                fill="none"
                stroke={color}
                strokeWidth={selected === key ? 3 : 2}
                strokeDasharray={
                  first.kind === 'message' ? '5 5' : first.kind === 'dependency' ? '3 4' : undefined
                }
                markerEnd={'url(#' + marker + first.kind + ')'}
              />
              {badge && badge.x !== route.x && (
                <line x1={badge.x} x2={route.x} y1={badge.y} y2={route.y} stroke={color} />
              )}
              <path d={route.d} className="team-map-hit" onClick={() => inspect(key)} />
              {motion && <TrafficMarker links={links} path={route.d} traffic={traffic} />}
            </g>
          )
        })}
      </svg>
      {routes.map(({ key, links, badge }) => {
        if (!badge) return null
        const [first, second] = links
        const Icon = first.queuePaused ? CirclePause : edgeIcon(first)
        const text = label(first)
        const Extra = links.length === 2 && second.message ? edgeIcon(second) : undefined
        const compact = badge.half < 63 || links.length > 1
        const caption = first.inbox
          ? compact
            ? 'Answer'
            : first.receipt?.text
          : first.queuePaused
            ? 'Paused'
            : text
        const receipt =
          !first.queuePaused &&
          links.length === 1 &&
          badge.half > 63 &&
          first.receipt?.text &&
          first.receipt.text.length <= 9
            ? first.receipt.text
            : undefined
        const title = edgeTitle(links)
        return (
          <button
            type="button"
            className="team-map-link"
            data-kind={first.kind}
            data-inbox={first.inbox}
            data-receipt={receipt}
            data-small={badge.half < 71}
            key={key}
            style={
              {
                left: badge.x,
                top: badge.y,
                maxWidth: badge.half * 2,
                '--edge': first.inbox ? undefined : colors[first.kind],
              } as CSSProperties
            }
            aria-label={text + ' · ' + title}
            aria-pressed={selected === key}
            title={title}
            onClick={(e) => inspect(key, e.detail === 0 ? e.currentTarget : undefined)}
          >
            {(badge.half !== 45 || text.length < 9) && <Icon size={first.inbox ? 16 : 14} aria-hidden />}
            {badge.half > 20 && (
              <>
                <span>{caption}</span>
                {receipt && <b>{receipt}</b>}
                {badge.half >= 63 && links.length > 1 && (
                  <b>
                    {Extra ? (
                      <Extra size={13} color={second.inbox ? 'var(--inbox)' : colors[second.kind]} />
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
}

const touches = (pair: Pair, id: string) => pair.links[0].a === id || pair.links[0].b === id

export function TeamMap({ accounts, ...props }: Props) {
  const visitKey = mapVisitKey(props.p, props.scope)
  const display = useMemo(() => displayRoster(props.p, props.scope), [props.p, props.scope])
  return (
    <MapAccounts.Provider value={{ accounts, lookup: mapAccounts(props.p, accounts) }}>
      <Board visitKey={visitKey} {...props} p={display} />
    </MapAccounts.Provider>
  )
}

function AccountFinder({ workers, focus }: { workers: Worker[]; focus: (id: string) => void }) {
  const { lookup } = useContext(MapAccounts)
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  if (!lookup) return null
  const terms = query.toLowerCase().trim().split(/\s+/)
  const matches = workers.filter((w) => {
    const text = (w.name + ' ' + lookup(w).description).toLowerCase()
    return terms.every((term) => text.includes(term))
  })
  function select(worker: Worker) {
    dialog.current?.close()
    focus(worker.id)
  }
  return (
    <>
      <button
        type="button"
        className="map-find-account"
        title="Find agents by account"
        aria-label="Find agents by account"
        aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}
      >
        <UserRoundSearch size={16} aria-hidden />
        <span>Accounts</span>
      </button>
      <dialog
        ref={dialog}
        className="map-account-dialog"
        aria-label="Find agents by account"
        onClose={() => setQuery('')}
        onClick={(e) => {
          if (e.target === e.currentTarget) dialog.current?.close()
        }}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            dialog.current?.close()
          }
        }}
      >
        <div>
          <div className="map-account-query">
            <input
              type="search"
              aria-label="Search accounts and agents"
              placeholder="Provider, account or agent"
              autoComplete="off"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                // Closing restores focus to the trigger before the key's default action.
                e.preventDefault()
                if (!e.repeat && matches.length === 1) select(matches[0])
              }}
            />
            <button type="button" aria-label="Close account search" onClick={() => dialog.current?.close()}>
              <X size={16} />
            </button>
          </div>
          <div className="map-account-results">
            {matches.map((worker) => {
              const account = lookup(worker)
              return (
                <button
                  type="button"
                  key={worker.id}
                  title={[
                    worker.name,
                    account.name,
                    account.problem,
                    worker.provider === 'claude' && 'Text only',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  onClick={() => select(worker)}
                >
                  <strong dir="auto">{worker.name}</strong>
                  <span data-warning={!!account.problem}>
                    {account.name && <bdi>{account.name}</bdi>}
                    {account.problem}
                    {worker.provider === 'claude' && ' · Text only'}
                  </span>
                </button>
              )
            })}
            {!matches.length && <p role="status">No matching agents on this map.</p>}
          </div>
        </div>
      </dialog>
    </>
  )
}

function Board({
  p,
  open,
  scope,
  starter,
  motion,
  visitKey,
  request,
  onRequestHandled,
}: Props & { visitKey: string }) {
  const [initial] = useState(() => readMapVisit(visitKey))
  const [layer, setLayer] = useState<Layer>(initial.layer)
  const [selection, select] = useState<Selection & { reveal?: MapRequest }>({
    worker: initial.worker,
    pair: initial.pair,
  })
  const [expanded, expand] = useState(initial.expanded)
  const viewport = useRef<HTMLDivElement>(null)
  const inspector = useRef<HTMLDivElement>(null)
  const keyboardEdge = useRef<HTMLButtonElement | null>(null)
  const activeNode = useRef<HTMLDivElement>(null)
  const [size, resize] = useState({ width: 0, height: 0 })
  const files = layer === 'Files'
  const pairs = useMemo(
    () =>
      connections(
        p,
        layer === 'Work' ? ['message', 'handoff'] : layer === 'Messages' ? ['dependency', 'delegation'] : [],
        scope,
      ).sort((a, b) => connectionOrder(a.links[0], b.links[0])),
    [p, layer, scope],
  )
  const workers = p.workers
    .filter(
      (w) =>
        !w.archived && (!scope || scope.participants.has(w.id) || pairs.some((pair) => touches(pair, w.id))),
    )
    .sort((a, b) => Number(!!b.lead) - Number(!!a.lead))
  const worker = unique(p.workers, selection.worker) && workers.find((w) => w.id === selection.worker)
  const candidate = pairs.find((item) => item.key === selection.pair)
  const edge = candidate?.links[0]
  const pair = edge && unique(p.workers, edge.a) && unique(p.workers, edge.b) ? candidate : undefined
  // Hide an ambiguous pair while its roster is being refreshed. Only a
  // missing connection should discard a live selection altogether.
  const stale = !!((selection.worker && !worker) || (selection.pair && !candidate))
  useLayoutEffect(() => {
    if (!stale) return
    keyboardEdge.current = null
    select({})
    expand(false)
  }, [stale])
  useRememberMap(visitKey, { layer, expanded: expanded && !stale, worker: worker?.id, pair: pair?.key })
  // Consume each jump once. Only the layer and selected pair survive navigation.
  useLayoutEffect(() => {
    if (!request) return
    const key = requestedPair(p, request, scope)
    keyboardEdge.current = null
    setLayer('Messages')
    select(key ? { pair: key, reveal: request } : {})
    expand(!!key)
    onRequestHandled?.(!!key)
  }, [request])
  const visible = worker ? pairs.filter((item) => touches(item, worker.id)) : pair ? [pair] : pairs
  const layout = mapLayout(
    workers.map((w) => w.id),
    size,
  )
  const routes = mapRoutes(visible, layout)

  useLayoutEffect(() => {
    const root = viewport.current
    if (!root) return
    const sync = () => resize({ width: root.clientWidth, height: root.clientHeight })
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(root)
    return () => observer.disconnect()
  }, [files, !!starter, !!workers.length])

  useLayoutEffect(() => {
    if (!files && worker) activeNode.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [worker?.id, files, size.height, size.width])

  // A snapshot may reorder receipts. Only a new keyboard selection should
  // move focus, leaving the original receipt focused through a reorder.
  useLayoutEffect(() => {
    if (selection.pair && keyboardEdge.current)
      inspector.current?.querySelector<HTMLButtonElement>('.mi-list[data-detail] .mi-row')?.focus()
  }, [selection])

  function focus(id?: string) {
    keyboardEdge.current = null
    select({ worker: id })
    expand(!!id)
  }
  function clearSelection() {
    keyboardEdge.current?.focus()
    focus()
  }
  function inspect(key: string, edge?: HTMLButtonElement) {
    keyboardEdge.current = edge ?? null
    select({ pair: key })
    expand(true)
  }
  function change(next: Layer) {
    setLayer(next)
    if (selection.pair) focus()
  }

  const discover = !p.demo && !scope && (
    <button
      type="button"
      aria-label="Find Codex threads"
      className="btn map-discover"
      title="Find Codex threads"
      onClick={() => open({ kind: 'discover' })}
    >
      <Search size={15} aria-hidden />
      <span>Find threads</span>
    </button>
  )
  if (starter || !workers.length)
    return (
      <section className="team-map" aria-label="Team map">
        {starter ? (
          <div className="first-office">{starter}</div>
        ) : (
          <div className="empty-office">
            <UserRoundPlus size={32} />
            <h2>{scope ? 'No active agents in this mission' : 'Start with one agent'}</h2>
            {!scope && (
              <button className="btn primary" onClick={() => open({ kind: 'worker' })}>
                <Plus size={16} /> Add agent
              </button>
            )}
            {discover}
          </div>
        )}
      </section>
    )

  return (
    <section
      className="team-map"
      aria-label="Team map"
      data-expanded={expanded}
      onKeyDown={(e) => {
        // Enter generates clicks on keydown, including repeats after focus moves.
        if (e.key === 'Enter' && e.repeat && e.target instanceof HTMLButtonElement) e.preventDefault()
        if (e.key === 'Escape' && !e.defaultPrevented) clearSelection()
      }}
    >
      <div className="team-map-board">
        <div className="team-map-top">
          <h2>
            <Network size={17} />
            Team map
            <small>
              {workers.length} {workers.length === 1 ? 'agent' : 'agents'}
            </small>
          </h2>
          <div className="team-map-tabs" role="group" aria-label="Map layers">
            {(Object.keys(layers) as Layer[]).map((name) => {
              const Icon = layers[name]
              return (
                <button key={name} type="button" aria-pressed={layer === name} onClick={() => change(name)}>
                  <Icon size={14} aria-hidden />
                  {name}
                </button>
              )
            })}
          </div>
          <AccountFinder workers={workers} focus={focus} />
          {discover}
          <button
            type="button"
            className="team-map-more"
            title="Show connections"
            aria-label="Show connections"
            aria-expanded={expanded}
            onClick={() => expand(!expanded)}
          >
            <PanelBottom size={17} />
          </button>
        </div>
        {files ? (
          <MapFiles p={p} workers={workers} selected={worker?.id} focus={focus} open={open} scope={scope} />
        ) : (
          <div className="team-map-viewport" ref={viewport}>
            <div
              className="team-map-stage"
              style={{ width: layout.width, height: layout.height }}
              onClick={(e) => {
                if (e.currentTarget === e.target) focus()
              }}
            >
              <Edges routes={routes} selected={pair?.key} inspect={inspect} p={p} motion={motion} />
              {layout.nodes.map(({ id, x, y }, index) => {
                const w = workers[index]
                const active = worker === w || (!!pair && touches(pair, id))
                const dim = !!(worker || pair) && !active && !visible.some((item) => touches(item, id))
                return (
                  <div
                    key={id}
                    ref={worker === w ? activeNode : undefined}
                    className="team-map-node"
                    data-dim={dim}
                    style={{
                      left: x - layout.w / 2,
                      top: y - layout.h / 2,
                      width: layout.w,
                      height: layout.h,
                    }}
                  >
                    <MapCard
                      p={p}
                      w={w}
                      scope={scope}
                      compact={layout.compact}
                      selected={active}
                      open={open}
                      onSelect={() => focus(worker === w ? undefined : id)}
                    />
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>
      <div className="team-map-inspector" ref={inspector}>
        <MapInspector
          key={selection.reveal?.frame}
          revealMessage={selection.reveal?.id}
          p={p}
          workers={workers}
          pairs={visible}
          worker={worker}
          pair={pair}
          open={open}
          focus={(id) => (id === undefined ? clearSelection() : focus(id))}
          inspect={inspect}
          scope={scope}
        />
      </div>
    </section>
  )
}
