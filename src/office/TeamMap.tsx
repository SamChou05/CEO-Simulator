import { Activity, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { identifier } from '../../server/attempt-evidence.mjs'
import {
  Cable,
  FolderGit2,
  GitFork,
  Layers3,
  MessagesSquare,
  Network,
  Search,
  Plus,
  RotateCcw,
  Workflow,
  Waypoints,
  UsersRound,
  UserRoundPlus,
  X,
} from 'lucide-react'
import { unique, uniqueById } from '../records'
import { directedMessage, requestedPair, type MapRequest } from './mapMessage'
import { taskTrace } from './taskTrace'
import { IndividualCards } from './IndividualCards'
import { useCardSettings } from './mapCardSettings'
import { cardExchanges } from './MapCardExchange'
import { history } from './mapReplayHistory'
import {
  mapVisitKey,
  missionMapTarget,
  readMapVisit,
  useRememberMap,
  type Layer,
  type MapDestination,
  type MapView,
  type Selection,
} from './mapVisit'
import { agentTag, displayRoster, type DisplayWorker } from '../agentLabel'
import type { MissionScope } from '../missions/scope'
import { onDemand } from '../onDemand'
import type { Action, Account, Project, Panel } from '../types'
import type { Pair } from './connections'
import { mapLines } from './mapLines'
import { mapPairs, messageProjection } from './mapPairs'
import { mapRules, ruleHold } from './mapRules'
import { ConnectionMatrix } from './ConnectionMatrix'
import { useMapConnect } from './mapConnect'
import { useMapArrange } from './mapArrange'
import { MapAppearance, MapAppearanceProvider, useMapLook } from './MapAppearance'
import { useInspectorDock } from './InspectorDock'
import { MapViewport, useMapZoom } from './MapViewport'
import { useMapReplay } from './MapReplay'
import { MapEdges } from './MapEdges'
import { currentTask } from '../model'
import { useMapActivity } from './MapCardLive'
import { mapAccounts, MapAccounts, MapCard, missionLabel } from './MapCard'
import { MapAccentProvider } from './mapAccents'
import { AgentGroupBar, MapAgentFinder } from './MapAgentFinder'
import { MapFiles } from './MapFiles'
import { MapInspector } from './MapInspector'
import { filterUnavailable, MapMessageFilter, useMapMessages } from './MapMessageFilter'
import { mapLayout, mapRoutes, replayPairLayout } from './mapLayout'
import type { MapZoom } from './mapZoomStore'
import './team-map.css'
import './map-toolbar.css'

const BranchBuilder = onDemand(() => import('../routes/BranchBuilder'), 'Opening branches…')
type Props = {
  act?: Action
  p: Project
  accounts?: Account[]
  open: (panel: Panel) => void
  scope?: MissionScope
  request?: MapDestination
  onRequestHandled?: (found: boolean) => void
  starter?: ReactNode
  onLayouts?: () => void
  motion: boolean
  projectConflict?: boolean
}

const layers = { All: Layers3, Work: GitFork, Messages: MessagesSquare, Rules: Workflow, Files: FolderGit2 }
const touches = (pair: Pair, id: string) => pair.links[0].a === id || pair.links[0].b === id

// Zoom changes the canvas transform, not the contents of every card and
// route. Keep their event handlers stable but use the latest committed
// selection, Connect mode and dock visibility when a user activates one.
function useMapAction<Args extends unknown[]>(action: (...args: Args) => void) {
  const latest = useRef(action)
  useLayoutEffect(() => {
    latest.current = action
  }, [action])
  return useCallback((...args: Args) => latest.current(...args), [])
}

function replaySelection(
  visit: string,
  layer: Layer,
  filter?: string,
  worker?: string,
  pair?: string,
  group?: Set<string>,
) {
  return JSON.stringify([visit, layer, filter, worker, pair, group && [...group]])
}

export function TeamMap({ accounts, ...props }: Props) {
  const visitKey = mapVisitKey(props.p, props.scope)
  const display = useMemo(() => displayRoster(props.p, props.scope), [props.p, props.scope])
  return (
    <MapAccounts.Provider value={{ project: props.p, accounts, lookup: mapAccounts(props.p, accounts) }}>
      <MapAppearanceProvider>
        <MapAccentProvider p={props.p} disabled={props.projectConflict}>
          <Board visitKey={visitKey} {...props} p={display} />
        </MapAccentProvider>
      </MapAppearanceProvider>
    </MapAccounts.Provider>
  )
}

function Board({
  act,
  p,
  open,
  scope,
  starter,
  motion,
  visitKey,
  request,
  projectConflict,
  onLayouts,
  onRequestHandled,
}: Props & { visitKey: string }) {
  const [initial] = useState(() => readMapVisit(visitKey))
  const [branches, showBranches] = useState(false)
  const [{ layer: requestedLayer, filter: messageFilter = 'All' }, setView] = useState<MapView>({
    layer: initial.layer,
  })
  function setLayer(layer: Layer) {
    setView((view) => (view.layer === layer ? view : { layer }))
  }
  // Filter by the chosen identities, not a live search. Renaming an agent or
  // changing its assignment must not silently add others to a focused group.
  const [subset, setSubset] = useState<{ visit: string; ids: Set<string>; zoom?: MapZoom }>()
  const group = subset?.visit === visitKey ? subset.ids : undefined
  if (subset && subset.visit !== visitKey) setSubset(undefined)
  const groupReady = !projectConflict && identifier(p.id)
  const activeAgents = useMemo(() => uniqueById(p.workers).filter((w) => !w.archived), [p.workers])
  const members = useMemo(
    () => group && new Set(activeAgents.filter((w) => groupReady && group.has(w.id)).map((w) => w.id)),
    [activeAgents, group, groupReady],
  )
  const groupRules = useMemo(
    () =>
      members && !scope
        ? mapRules(p, projectConflict).filter(
            ({ link }) => link && members.has(link.a) && members.has(link.b),
          )
        : undefined,
    [members, scope, p, projectConflict],
  )
  const rules = !scope ? (groupRules?.length ?? p.completionRules?.length ?? 0) : 0
  const canConfigure =
    !scope &&
    activeAgents.filter((w) => (!members || members.has(w.id)) && w.provider !== 'claude').length >= 2
  const layer = requestedLayer === 'Rules' && !rules && !canConfigure ? 'All' : requestedLayer
  const ruleMode = layer === 'Rules'
  const ruleRows = useMemo(
    () => (ruleMode && !scope ? (groupRules ?? mapRules(p, projectConflict)) : undefined),
    [p, ruleMode, scope, projectConflict, groupRules],
  )
  const connectLabel = ruleMode ? 'New rule' : 'Connect'
  const [selection, select] = useState<Selection & { reveal?: MapRequest }>({
    worker: initial.worker,
    pair: initial.pair,
  })
  const [expanded, expand] = useState(initial.expanded)
  const viewport = useRef<HTMLDivElement>(null)
  const allLayer = useRef<HTMLButtonElement>(null)
  const workLayer = useRef<HTMLButtonElement>(null)
  const rulesLayer = useRef<HTMLButtonElement>(null)
  const messagesLayer = useRef<HTMLButtonElement>(null)
  const layerRefs = {
    All: allLayer,
    Work: workLayer,
    Rules: rulesLayer,
    Messages: messagesLayer,
    Files: undefined,
  }
  const inspector = useRef<HTMLDivElement>(null)
  const finder = useRef<HTMLButtonElement>(null)
  const openFinder = useRef<(editing?: boolean, pair?: boolean) => void>(null)
  const inspection = useRef<{ origin?: HTMLButtonElement | null; viaList?: boolean } | null>(null)
  const returnTarget = useRef<HTMLButtonElement | null>(null)
  const activeNode = useRef<HTMLDivElement>(null)
  const [size, resize] = useState({ width: 0, height: 0 })
  const files = layer === 'Files'
  // All and Messages use the same receipts. Keep one snapshot while the
  // operator checks filters and switches back to see the surrounding work.
  const sourceLayer = layer === 'Messages' ? 'All' : layer
  const source = useMemo(
    () => mapPairs(p, sourceLayer, scope, projectConflict, ruleRows ?? groupRules),
    [p, sourceLayer, scope, projectConflict, ruleRows, groupRules],
  )
  const allPairs = useMemo(
    () => (layer === 'Messages' ? messageProjection(p, source) : source),
    [p, layer, source],
  )
  const layerPairs = useMemo(
    () =>
      members ? allPairs.filter(({ links: [link] }) => members.has(link.a) && members.has(link.b)) : allPairs,
    [allPairs, members],
  )
  const filter = layer === 'Messages' ? messageFilter : undefined
  const { compact, focusConnections = true, heading, previews, priorityLines } = useMapLook()
  const { visible: pairs, index } = useMapMessages(
    p,
    layerPairs,
    scope,
    projectConflict,
    priorityLines && layer === 'All' ? 'All' : filter,
  )
  // A filtered layer, ambiguous address or hidden history can look empty.
  // Only suggest another layer when it actually has something to show.
  const guide = useMemo(() => {
    if ((filter !== 'All' && !ruleMode) || scope || group || ruleHold(p, projectConflict)) return
    if (filter === 'All' && !p.messages.length && rules) {
      if (mapRules(p, projectConflict).some(({ link }) => link?.rule === 'ready')) return 'rules'
      return
    }
    if (
      p.demo ||
      rules ||
      !canConfigure ||
      activeAgents.length !== p.workers.filter((w) => !w.archived).length ||
      !activeAgents.every((w) => identifier(w.id))
    )
      return
    if (filter === 'All' && !p.messages.length) return 'connect'
    if (!ruleMode || !p.messages.length) return
    const active = new Set(activeAgents.filter((w) => w.provider !== 'claude').map((w) => w.id))
    if (
      uniqueById(p.messages).some(
        (m) => m.from && active.has(m.from) && active.has(m.to) && directedMessage(m),
      )
    )
      return 'messages'
  }, [scope, group, p, projectConflict, filter, rules, canConfigure, activeAgents, ruleMode])
  const scopedPairs = scope && allPairs
  const roster = useMemo(
    () =>
      p.workers
        .filter(
          (w) =>
            !w.archived &&
            (!scope || scope.participants.has(w.id) || scopedPairs?.some((pair) => touches(pair, w.id))),
        )
        .sort((a, b) => Number(!!b.lead) - Number(!!a.lead)),
    [p.workers, scope, scopedPairs],
  )
  const workers = useMemo(
    () => (members ? roster.filter((w) => members.has(w.id)) : roster),
    [roster, members],
  )
  const worker = unique(p.workers, selection.worker) && workers.find((w) => w.id === selection.worker)
  const candidate = pairs.find((item) => item.key === selection.pair)
  const edge = candidate?.links[0]
  const pair = edge && unique(p.workers, edge.a) && unique(p.workers, edge.b) ? candidate : undefined
  // Hide an ambiguous pair while its roster is being refreshed. Only a
  // missing connection should discard a live selection altogether.
  const stale = !!((selection.worker && !worker) || (selection.pair && !candidate))
  useLayoutEffect(() => {
    if (!stale) return
    inspection.current = null
    select({})
    expand(false)
  }, [stale])
  // Consume each jump once. Only the layer and selected pair survive navigation.
  useLayoutEffect(() => {
    if (!request) return
    if ('layout' in request) {
      if (!projectConflict && request.key === visitKey) {
        replay.close()
        const saved = request.layout.group
        if (saved && !group) zoom.beforeGroup()
        setSubset(saved ? { visit: visitKey, ids: new Set(saved.ids), zoom: saved.zoom } : undefined)
        setView({ layer: request.layout.layer, filter: request.layout.filter })
        focus()
      }
      onRequestHandled?.(true)
      return
    }
    setSubset(undefined)
    if ('showMission' in request) {
      const found = !!scope && !projectConflict && missionMapTarget(p, scope.mission) === request.showMission
      if (found) {
        setLayer('Work')
        focus()
        workLayer.current?.focus({ preventScroll: true })
      }
      onRequestHandled?.(found)
      return
    }
    replay.leave()
    if ('showTask' in request) {
      const trace = !projectConflict && taskTrace(p, request.showTask.id, scope)
      if (!trace || trace.key !== request.showTask.key) {
        onRequestHandled?.(false)
        return
      }
      inspection.current = null
      select({})
      setView({ layer: 'Messages' })
      if (!replay.active) zoom.beforeFit()
      replay.trace(trace, replaySelection(visitKey, 'Messages', 'All'))
      onRequestHandled?.(true)
      return
    }
    if ('showTeam' in request) {
      if (request.showTeam === p.id && !scope) {
        setLayer('All')
        focus()
        allLayer.current?.focus({ preventScroll: true })
      }
      onRequestHandled?.(true)
      return
    }
    const key = !projectConflict && requestedPair(p, request, scope)
    if (request.sequence) {
      if (!key || !replay.fromReceipt(request, replaySelection(visitKey, 'Messages', 'All'))) {
        onRequestHandled?.(false)
        return
      }
      if (!replay.active) zoom.beforeFit()
      inspection.current = null
      select({})
      setView({ layer: 'Messages' })
      onRequestHandled?.(true)
      return
    }
    inspection.current = null
    setView({ layer: 'Messages' })
    select(key ? { pair: key, reveal: request } : {})
    if (key) dock.reveal()
    else expand(false)
    onRequestHandled?.(!!key)
  }, [request])
  const visible = useMemo(
    () => (worker ? pairs.filter((item) => touches(item, worker.id)) : pair ? [pair] : pairs),
    [worker, pair, pairs],
  )
  const replay = useMapReplay(p, visible, scope, open, {
    conflict: projectConflict,
    selection: replaySelection(visitKey, layer, filter, worker?.id, pair?.key, group),
    allowWaiting: layer === 'Messages' && workers.length > 1 && !stale,
  })
  const dock = useInspectorDock(!starter && !!roster.length, visitKey, expanded, expand, replay.active)
  const frame = replay.frame
  // The inspector and Replay always use the selected records. Only the
  // canvas can retain the rest of this layer as context.
  const peers = useMemo(
    () => worker && new Set(visible.flatMap(({ links: [link] }) => [link.a, link.b])),
    [worker, visible],
  )
  const context = useMemo(
    () =>
      replay.active
        ? undefined
        : mapLines(
            pairs,
            worker || pair ? visible : undefined,
            { focusConnections, priorityLines },
            index?.pending,
          ),
    [focusConnections, priorityLines, worker, pair, replay.active, visible, pairs, index],
  )
  const cardSettings = useCardSettings(p, projectConflict)
  const showExchanges =
    heading === 'exchange' || workers.some((w) => cardSettings.get(w.id)?.heading === 'exchange')
  const exchanges = useMemo(() => {
    if (!showExchanges || files || layer === 'Work' || layer === 'Rules' || projectConflict) return
    if (replay.active) return frame && cardExchanges(workers, [frame])
    return cardExchanges(workers, history(p, visible, scope))
  }, [showExchanges, files, layer, projectConflict, replay.active, frame, workers, p, visible, scope])
  const automatic = useMemo(
    () =>
      mapLayout(
        roster.map((w) => w.id),
        size,
        compact,
      ),
    [roster, size.width, size.height, compact],
  )
  const arrange = useMapArrange(visitKey, automatic, viewport)
  // Always arrange the actual roster. Group and two-card views are temporary
  // projections, so changing the view never resets layout undo.
  const shown = useMemo(() => {
    if (!replay.pairOnly) return workers
    if (!frame) return []
    // A reversal or a roster refresh must not swap the two cards.
    return workers.filter((w) => touches(frame.pair, w.id)).sort((a, b) => (a.id < b.id ? -1 : 1))
  }, [replay.pairOnly, frame?.pair.key, workers])
  const layout = useMemo(
    () =>
      replay.pairOnly
        ? replayPairLayout(
            shown.map((w) => w.id),
            size,
            compact,
          )
        : group
          ? mapLayout(
              shown.map((w) => w.id),
              size,
              compact,
            )
          : arrange.layout,
    [replay.pairOnly, shown, size.width, size.height, compact, arrange.layout, group],
  )
  const zoom = useMapZoom(
    visitKey,
    viewport,
    size,
    layout,
    replay.active,
    shown,
    worker?.id,
    replay.pairOnly,
    group,
    subset?.zoom,
  )
  useRememberMap(
    visitKey,
    { layer, expanded: expanded && !stale, worker: worker?.id, pair: pair?.key },
    filter,
    groupReady ? group : undefined,
    zoom.groupZoom,
  )
  // The active roster can hide an archived duplicate. Invalidate a pending
  // address as soon as it stops identifying one worker in the project.
  const addresses = useMemo(() => {
    const unambiguous = new Set(activeAgents)
    return workers.filter((w) => unambiguous.has(w) && identifier(w.id))
  }, [workers, activeAgents])
  const wire = useMapConnect({
    workers: ruleHold(p, projectConflict) ? [] : addresses,
    viewport,
    visitKey,
    onConnect: (from, to) => {
      if (!unique(p.workers, from) || !unique(p.workers, to)) return
      focus()
      if (layer !== 'All' && !ruleMode) setLayer('All')
      open({ kind: 'message', worker: from, source: to, ...(ruleMode && { tab: 'rule' }) })
    },
  })
  const activity = useMapActivity(
    p,
    addresses,
    !wire.connecting && !replay.active && groupReady,
    (w) => scope && missionLabel(scope, w, currentTask(p, w)),
    open,
  )
  const sender: DisplayWorker | undefined = wire.from ? workers.find((w) => w.id === wire.from) : undefined
  const senderTag = sender?.[agentTag]
  const findAddress = sender ? 'Find recipient' : 'Find sender'
  function startConnection() {
    focus()
    wire.start(ruleMode ? worker?.id : undefined)
  }
  function connectByName() {
    // Mount the connection-only finder before showing its native dialog.
    // Its lifetime is bound to the same roster and scope as a drag.
    if (!wire.connecting) flushSync(startConnection)
    finder.current?.focus({ preventScroll: true })
    openFinder.current?.(false, true)
  }
  useLayoutEffect(() => {
    if (requestedLayer !== layer) setLayer(layer)
    if (request) wire.cancel()
  }, [requestedLayer, layer, request])
  const routes = useMemo(
    () => mapRoutes(frame ? [frame.pair] : replay.active ? [] : (context?.pairs ?? visible), layout),
    [frame?.pair, replay.active, context, visible, layout],
  )
  const highlight = !wire.connecting && !arrange.moving && !replay.active

  useLayoutEffect(() => {
    const root = viewport.current
    if (!root) return
    const sync = () => resize({ width: root.clientWidth, height: root.clientHeight })
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(root)
    return () => observer.disconnect()
  }, [files, !!starter, !!roster.length, !!replay.diagram])

  useLayoutEffect(() => {
    if (zoom.restorePan()) return
    if (!files && worker) activeNode.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [worker?.id, files, size.height, size.width, zoom.scale, compact, replay.active, group])

  // A snapshot may reorder receipts. Only a new keyboard selection should
  // move focus, leaving the original receipt focused through a reorder.
  useLayoutEffect(() => {
    const panel = inspector.current
    if (!panel || selection.reveal || (!worker && !pair)) return
    // A direction picked from the Rules list can be several screens away.
    // Leave an already visible badge and subsequent manual panning alone.
    if (ruleMode && pair && viewport.current) {
      const canvas = viewport.current
      const marker =
        canvas.querySelector('.team-map-link[aria-pressed="true"]') ||
        canvas.querySelector('.map-card[data-selected="true"]')
      const box = marker?.getBoundingClientRect()
      const view = canvas.getBoundingClientRect()
      if (
        box &&
        (box.top < view.top || box.bottom > view.bottom || box.left < view.left || box.right > view.right)
      )
        marker?.scrollIntoView({ block: 'center', inline: 'center' })
    }
    const first = panel.querySelector<HTMLButtonElement>('.mi-list .mi-row')
    if (inspection.current) {
      // A card jumps directly past the remaining cards and shared checkout
      // peers. Opening a pair from that list leads to its conversation tools.
      const tools = inspection.current.viaList && panel.querySelector<HTMLButtonElement>('.mi-conversation')
      const target =
        panel.querySelector<HTMLButtonElement>('.pair-heading button') ||
        panel.querySelector<HTMLButtonElement>('.mi-pair-reviews button') ||
        tools ||
        first ||
        panel.querySelector<HTMLButtonElement>('.mi-create-rule') ||
        panel.querySelector<HTMLButtonElement>('.mi-thread')
      target?.focus()
    }
    // In the short bottom drawer the pair tools can fill the entire pane.
    // Reveal the planned assignment after a tap without moving focus.
    else if (edge?.kind === 'planned' && dock.dock === 'bottom') first?.scrollIntoView({ block: 'nearest' })
  }, [selection])

  // Closing a drawer can move a card or briefly remove a badge. Wait for
  // the measured layout and leave focus alone if the user moved on.
  useLayoutEffect(() => {
    const root = viewport.current
    const origin = returnTarget.current
    if (!origin) return
    if (root && document.activeElement === root && !selection.worker && !selection.pair) {
      // Resolve the revealed canvas in this commit. Waiting for the next
      // resize notification would leave the next key aimed at the canvas.
      if (root.clientWidth !== size.width || root.clientHeight !== size.height) {
        resize({ width: root.clientWidth, height: root.clientHeight })
        return
      }
      const key = origin.dataset.pairKey
      const target = key
        ? Array.from(root.querySelectorAll<HTMLButtonElement>('.team-map-link')).find(
            (button) => button.dataset.pairKey === key,
          )
        : origin
      target?.focus()
    }
    returnTarget.current = null
  }, [selection, size])

  function focus(id?: string, origin?: HTMLButtonElement) {
    replay.close()
    inspection.current = origin ? { origin } : null
    select({ worker: id })
    if (id) dock.reveal()
    else expand(false)
  }
  function clearSelection() {
    const origin = inspection.current?.origin
    if (origin && viewport.current) {
      returnTarget.current = origin
      viewport.current.focus({ preventScroll: true })
    } else if (origin?.isConnected) origin.focus()
    else if (inspector.current?.contains(document.activeElement)) {
      // Closing a narrow drawer removes every inspector control from the
      // tab sequence. Return to the selected card or the drawer toggle.
      const root = dock.root.current
      const heading = dock.wide && inspector.current.querySelector<HTMLElement>('.mi-head:not([hidden]) h3')
      const card =
        worker && root?.querySelector<HTMLButtonElement>('.map-card[data-selected=true] .map-card-focus')
      ;(heading || card || root?.querySelector<HTMLButtonElement>('.team-map-more'))?.focus()
    }
    focus()
  }
  const selectCard = useMapAction((w: DisplayWorker, origin?: HTMLButtonElement) => {
    if (wire.connecting) wire.pick(w.id)
    else if (worker === w && dock.visible) focus()
    else focus(w.id, origin)
  })
  const inspect = useMapAction((key: string, source?: HTMLButtonElement | 'list') => {
    replay.close()
    wire.cancel()
    if (source === 'list') {
      const origin = dock.root.current?.querySelector<HTMLButtonElement>(
        '.map-card[data-selected=true] .map-card-focus',
      )
      inspection.current = { origin, viaList: true }
    } else inspection.current = source ? { origin: source } : null
    select({ pair: key })
    dock.reveal()
  })
  function change(next: Layer) {
    replay.close()
    wire.cancel()
    setLayer(next)
    if (selection.pair) focus()
  }
  // Bypass the canvas tab stops only when a keyboard user asks for the
  // saved rules. A touch or click still shows the full diagram first.
  const jumpToRules =
    rules > 0 &&
    !worker &&
    !pair &&
    !wire.connecting &&
    !replay.active &&
    (!dock.wide || dock.visible) &&
    !ruleHold(p, projectConflict)
  function activateLayer(next: Layer, keyboard: boolean) {
    if (!keyboard || next !== 'Rules' || !jumpToRules) return change(next)
    flushSync(() => {
      change(next)
      if (!dock.wide) expand(true)
    })
    const list = inspector.current?.querySelector<HTMLElement>('.mi-rules')
    const first = list?.querySelector<HTMLElement>('input[type=search], button.mi-row')
    ;(first ?? inspector.current?.querySelector<HTMLElement>('.mi-rule-heading'))?.focus()
  }
  function showAgents(ids?: string[]) {
    // Selecting everyone is still a snapshot. New arrivals stay outside it.
    const next = ids?.length ? { visit: visitKey, ids: new Set(ids) } : undefined
    if (next && !group) zoom.beforeGroup()
    wire.cancel()
    focus()
    setSubset(next)
    finder.current?.focus({ preventScroll: true })
  }

  const messageGuide =
    guide &&
    !worker &&
    !pair &&
    !wire.connecting &&
    !replay.active &&
    (guide !== 'connect' || wire.available) ? (
      <div className="map-message-guide">
        {guide === 'messages' ? (
          <>
            {!dock.visible && <span>No rules yet. See what your agents sent.</span>}
            <button type="button" className="link" onClick={() => showLayer('Messages')}>
              <MessagesSquare size={15} aria-hidden /> View messages
            </button>
          </>
        ) : (
          <>
            <span>
              <strong>No messages yet.</strong>{' '}
              {guide === 'connect'
                ? 'Send a message, ask a question or set up a rule.'
                : 'Rules can post updates here after a matching task finishes and passes any required review.'}
            </span>
            {guide === 'connect' ? (
              <button type="button" className="link" onClick={startConnection}>
                <Cable size={15} aria-hidden /> Choose agents
              </button>
            ) : (
              <button type="button" className="link" onClick={() => showLayer('Rules')}>
                <Workflow size={15} aria-hidden /> View rules
              </button>
            )}
          </>
        )}
      </div>
    ) : undefined

  function showLayer(next: 'Rules' | 'Messages') {
    change(next)
    dock.reveal()
    const tab = next === 'Rules' ? rulesLayer : messagesLayer
    tab.current?.focus({ preventScroll: true })
  }

  const discover = !p.demo && !p.noRepository && !scope && (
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
  if (!group && (starter || !roster.length))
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
      ref={dock.root}
      data-dock={dock.dock}
      data-expanded={dock.visible}
      data-replaying={replay.active}
      data-pair-only={replay.pairOnly}
      data-replay-motion={!!replay.playback && motion}
      onKeyDown={(e) => {
        if (
          replay.active &&
          (e.ctrlKey || e.metaKey) &&
          !e.altKey &&
          !e.shiftKey &&
          e.key.toLowerCase() === 'f' &&
          !e.defaultPrevented &&
          !e.nativeEvent.isComposing &&
          e.target instanceof Element &&
          !e.target.closest('dialog')
        ) {
          e.preventDefault()
          e.stopPropagation()
          if (e.repeat) return
          if (!dock.visible) flushSync(dock.showTimeline)
          replay.find.current?.()
          return
        }
        // Enter clicks on keydown. A repeated Space can also arm the agent
        // button on keyup after a refreshed receipt hands focus back to it.
        if (
          e.repeat &&
          e.target instanceof HTMLButtonElement &&
          (e.key === 'Enter' || (e.key === ' ' && e.target.matches('.map-card-focus')))
        )
          e.preventDefault()
        if (e.key === 'Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing) {
          if (replay.active) replay.close()
          else if (ruleMode && !worker && !pair && inspector.current?.contains(document.activeElement)) {
            if (!dock.wide) expand(false)
            rulesLayer.current?.focus({ preventScroll: true })
          } else if (worker || pair || (!dock.wide && expanded)) clearSelection()
          else return
          e.preventDefault()
        }
      }}
    >
      <div
        className="team-map-board"
        onKeyDown={(event) => {
          if (
            !replay.active &&
            !files &&
            wire.available &&
            event.key === 'c' &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey &&
            !event.shiftKey &&
            !event.defaultPrevented &&
            !event.nativeEvent.isComposing &&
            event.target instanceof Element &&
            !event.target.closest('dialog,input,textarea,select,[contenteditable]') &&
            !viewport.current?.querySelector('.map-connect-preview[data-dragging="true"]')
          ) {
            event.preventDefault()
            event.stopPropagation()
            if (!event.repeat) connectByName()
            return
          }
          if (!group && !files && !replay.active && !wire.connecting) arrange.shortcut(event)
          if (
            (event.ctrlKey || event.metaKey) &&
            !event.altKey &&
            !event.shiftKey &&
            event.key.toLowerCase() === 'f' &&
            !event.defaultPrevented &&
            !replay.active &&
            finder.current &&
            event.target instanceof Element &&
            !event.target.closest('dialog,input,textarea,select,[contenteditable]')
          ) {
            event.preventDefault()
            event.stopPropagation()
            if (!event.repeat) finder.current.click()
          }
        }}
      >
        <div className="team-map-top">
          <h2>
            <Network size={17} />
            Team map
            <small>
              {workers.length} {workers.length === 1 ? 'agent' : 'agents'}
            </small>
          </h2>
          <div className="team-map-tabs" role="group" aria-label="Map layers">
            {(Object.keys(layers) as (keyof typeof layers)[]).map((name) => {
              const Icon = layers[name]
              const config = name === 'Rules'
              if (config && !canConfigure && !rules) return null
              const label = config && rules ? 'Rules ' + rules : name
              return (
                <button
                  key={name}
                  type="button"
                  ref={layerRefs[name]}
                  aria-label={label}
                  aria-description={
                    config && jumpToRules ? 'Enter opens saved rules. Escape returns here.' : undefined
                  }
                  title={config && !rules ? 'Set up automatic updates when tasks finish' : label}
                  aria-pressed={layer === name}
                  onClick={(event) => activateLayer(name, event.detail === 0)}
                >
                  <Icon size={14} aria-hidden />
                  <span>{name}</span>
                  {config && rules > 0 && <b>{rules > 99 ? '99+' : rules}</b>}
                </button>
              )
            })}
          </div>
          <MapAgentFinder
            key={JSON.stringify([visitKey, wire.connecting])}
            p={p}
            workers={wire.connecting ? workers : roster}
            scope={scope}
            connecting={wire.connecting}
            sender={wire.from}
            select={
              wire.connecting
                ? wire.pick
                : (id) => {
                    if (group && !group.has(id)) setSubset(undefined)
                    focus(id)
                  }
            }
            trigger={finder}
            openFinder={openFinder}
            changeSender={() => wire.start()}
            group={group}
            apply={groupReady && !replay.active ? showAgents : undefined}
          />
          {discover}
          {dock.toggleButton}
        </div>
        {group && (
          <AgentGroupBar
            total={roster.length}
            count={workers.length}
            missing={group.size - workers.length}
            edit={
              groupReady && !wire.connecting && !replay.active ? () => openFinder.current?.(true) : undefined
            }
            clear={() => showAgents()}
          />
        )}
        {!files &&
          (replay.active ? (
            replay.controls
          ) : (
            <div className="map-edit-bar" role="group" aria-label="Map tools">
              {wire.connecting ? (
                <>
                  <button
                    type="button"
                    ref={finder}
                    className="map-wire-find"
                    aria-label={findAddress}
                    aria-haspopup="dialog"
                    aria-keyshortcuts="Meta+F Control+F"
                    title={findAddress}
                    onClick={() => openFinder.current?.()}
                  >
                    <Search size={15} aria-hidden />
                    <bdi>Find{sender && <bdi> recipient</bdi>}</bdi>
                  </button>
                  <span role="status" className="map-wire-status" data-step={sender ? 2 : 1}>
                    {sender ? (
                      <bdi className="map-wire-address" title={sender.name}>
                        <span className="map-wire-direction">Choose recipient for </span>
                        <bdi>{senderTag?.name ?? sender.name}</bdi>
                        {senderTag && <span dir="ltr">{' · ' + senderTag.tag}</span>}
                      </bdi>
                    ) : ruleMode ? (
                      'Choose sender for the rule'
                    ) : (
                      'Choose sender'
                    )}
                  </span>
                  <button
                    type="button"
                    className="map-wire-cancel"
                    aria-label="Cancel"
                    title="Cancel"
                    onClick={wire.dismiss}
                  >
                    <X size={15} aria-hidden /> <span>Cancel</span>
                  </button>
                </>
              ) : (
                <>
                  {wire.available && (
                    <button
                      type="button"
                      className="map-wire-start"
                      title={
                        (ruleMode ? 'Set up a completion rule' : 'Connect two agents') +
                        ' · Press C to pick by name'
                      }
                      aria-label={connectLabel}
                      onClick={startConnection}
                    >
                      <Cable size={15} /> <span>{connectLabel}</span>
                    </button>
                  )}
                  {wire.available && size.width >= (filter ? 1080 : 850) && (
                    <button
                      type="button"
                      className="map-wire-names"
                      title="Connect by name (C)"
                      aria-label="Connect by name"
                      aria-keyshortcuts="C"
                      aria-haspopup="dialog"
                      onClick={connectByName}
                    >
                      <Search size={14} aria-hidden />
                    </button>
                  )}
                  {!scope && !group && !ruleMode && !filter && !projectConflict && (
                    <button
                      type="button"
                      className="map-open-builder"
                      title="Workflow builder"
                      aria-label="Workflow builder"
                      onClick={() => open({ kind: 'missions', tab: 'builder' })}
                    >
                      <Waypoints size={15} />
                      <span>Workflow</span>
                    </button>
                  )}
                  {ruleMode && act && !group && canConfigure && !ruleHold(p, projectConflict) && (
                    <button
                      type="button"
                      aria-haspopup="dialog"
                      title="Branch builder"
                      aria-label="Branch builder"
                      className="map-open-builder"
                      onClick={() => showBranches(true)}
                    >
                      <Waypoints size={15} />
                      <span>Branches</span>
                    </button>
                  )}
                  {(ruleMode || filter) && canConfigure && !ruleHold(p, projectConflict) && (
                    <ConnectionMatrix
                      key={filter ?? 'Rules'}
                      workers={workers}
                      open={open}
                      from={worker?.id ?? edge?.a}
                      to={edge?.b}
                      filter={filter}
                      pairs={filter ? pairs : undefined}
                    />
                  )}
                  {!scope && !group && (
                    <>
                      <button
                        type="button"
                        aria-label="Add agent"
                        title="Add agent"
                        onClick={() => open({ kind: 'worker' })}
                      >
                        <Plus size={15} />
                        <span>Add agent</span>
                      </button>
                      {!p.demo && (
                        <button
                          type="button"
                          className="map-team-templates"
                          aria-label="Team templates"
                          title="Team templates"
                          onClick={() => open({ kind: 'teams' })}
                        >
                          <UsersRound size={15} />
                          <span>Team templates</span>
                        </button>
                      )}
                    </>
                  )}
                  {!group && arrange.customized && (
                    <button
                      className="map-reset"
                      type="button"
                      aria-label="Reset layout"
                      title="Reset layout"
                      onClick={() => {
                        viewport.current?.focus({ preventScroll: true })
                        arrange.reset()
                      }}
                    >
                      <RotateCcw size={14} />
                      <span>Reset layout</span>
                    </button>
                  )}
                  {filter && (
                    <MapMessageFilter
                      pairs={layerPairs}
                      index={index}
                      value={filter}
                      worker={worker?.id}
                      pair={pair?.key}
                      change={(filter) => setView({ layer: 'Messages', filter })}
                    />
                  )}
                  {replay.start(zoom.beforeFit)}
                  <MapAppearance
                    lineCount={routes.length}
                    wide={dock.wide}
                    hideArrange={!!group}
                    individual={
                      <IndividualCards
                        key={visitKey}
                        p={p}
                        workers={shown}
                        selected={worker?.id}
                        settings={cardSettings}
                        layout={layout}
                        scope={scope}
                        exchanges={exchanges}
                      />
                    }
                    arrange={arrange}
                    workers={workers}
                    pairs={pairs}
                    onLayouts={onLayouts}
                  />
                </>
              )}
              {zoom.controls}
            </div>
          ))}
        {!dock.visible && messageGuide}
        {files ? (
          <MapFiles
            activity={activity.viewer}
            settings={cardSettings.get}
            p={p}
            workers={workers}
            selected={worker?.id}
            focus={focus}
            open={open}
            scope={scope}
            inspectorId={dock.panelId}
          />
        ) : replay.diagram ? (
          replay.diagram
        ) : (
          <MapViewport
            viewport={viewport}
            zoom={zoom}
            layout={layout}
            clear={() => {
              wire.cancel()
              focus()
            }}
          >
            <MapEdges
              open={open}
              routes={routes}
              scope={scope}
              previews={previews && !wire.connecting && !replay.active && !projectConflict}
              inspectorId={replay.active ? undefined : dock.panelId}
              direct={highlight ? context?.direct : undefined}
              selected={frame?.pair.key ?? pair?.key}
              inspect={frame ? replay.receipt : inspect}
              freeze={frame ? replay.freeze : undefined}
              p={p}
              motion={motion && (!replay.active || replay.following)}
              playback={motion ? replay.playback : undefined}
            />
            {layout.nodes.map(({ id, x, y }, index) => {
              const w = shown[index]
              const active = frame ? touches(frame.pair, id) : worker === w || (!!pair && touches(pair, id))
              const peer = !active && !!peers?.has(id)
              const dim = frame
                ? !active
                : highlight && focusConnections && !!(worker || pair) && !active && !peer
              return (
                <div
                  key={id}
                  ref={worker === w ? activeNode : undefined}
                  className="team-map-node"
                  data-worker={id}
                  onFocusCapture={replay.pairOnly ? replay.freeze : undefined}
                  onPointerDownCapture={replay.pairOnly ? replay.freeze : undefined}
                  data-dim={dim}
                  data-peer={highlight && peer}
                  style={{
                    left: x - layout.w / 2,
                    top: y - layout.h / 2,
                    width: layout.w,
                    height: layout.h,
                  }}
                >
                  <MapCard
                    motion={motion && !replay.active}
                    activity={activity.viewer}
                    settings={cardSettings.get(id)}
                    p={p}
                    w={w}
                    scope={scope}
                    compact={layout.compact}
                    packed={layout.packed}
                    connection={wire.cardAction(id)}
                    exchange={wire.connecting ? undefined : exchanges?.get(id)}
                    freeze={frame ? replay.freeze : undefined}
                    inspectorId={wire.connecting || replay.active ? undefined : dock.panelId}
                    selected={active}
                    open={open}
                    onSelect={selectCard}
                  />
                  {!replay.active && !group && arrange.grip(id, w.name)}
                  {!replay.active && wire.port(id)}
                </div>
              )
            })}
            {wire.overlay}
          </MapViewport>
        )}
      </div>
      <div className="team-map-inspector" ref={inspector} id={dock.panelId} style={dock.dimensions}>
        {dock.divider}
        {dock.visible && replay.timeline}
        <Activity mode={replay.active ? 'hidden' : 'visible'}>
          <MapInspector
            key={selection.reveal?.frame}
            projectConflict={projectConflict}
            revealMessage={selection.reveal?.id}
            messageContext={index?.context}
            messageGuide={dock.visible ? messageGuide : undefined}
            messageEmpty={
              filter === 'Starred'
                ? index
                  ? 'No starred messages here. Star a receipt to find it on the Map.'
                  : 'Starred messages unavailable until the Map refreshes.'
                : filter && filter !== 'All'
                  ? index
                    ? 'No matching messages'
                    : filterUnavailable(filter)
                  : undefined
            }
            ruleRows={ruleRows}
            startRule={ruleMode && !wire.connecting && wire.available ? startConnection : undefined}
            p={p}
            workers={workers}
            pairs={visible}
            unlabelled={
              !files &&
              !replay.active &&
              routes.some((r) => !r.badge && (!context?.direct || context.direct.has(r.key)))
            }
            worker={worker}
            pair={pair}
            open={open}
            focus={(id) => (id === undefined ? clearSelection() : focus(id))}
            inspect={inspect}
            scope={scope}
          />
        </Activity>
      </div>
      {activity.dialog}
      {branches && act && (
        <BranchBuilder
          p={p}
          act={act}
          open={open}
          projectConflict={projectConflict}
          close={() => showBranches(false)}
        />
      )}
    </section>
  )
}
