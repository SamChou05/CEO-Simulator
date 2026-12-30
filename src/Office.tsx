import { useState, useRef, useLayoutEffect, useMemo } from 'react'
import type { PointerEvent } from 'react'
import {
  Plus,
  Minus,
  Maximize,
  Minimize2,
  Maximize2,
  Mail,
  Settings2,
  Crown,
  CirclePause,
  Hourglass,
  List,
  Network,
  Check,
  RotateCcw,
  UserRoundPlus,
  Flag,
  GitFork,
  Link2,
  MessageSquare,
  MailPlus,
  Activity,
  UserSearch,
  X,
} from 'lucide-react'
import type { Account, Action, Panel, Project, Status, Task, Worker } from './types'
import { displayRoster } from './agentLabel'
import { threadAccounts } from './work/threadAccount'
import { missionWork, type MissionScope } from './missions/scope'
import { OfficeArt } from './OfficeArt'
import { Desk } from './Avatar'
import { modelHint, ModelHint } from './office/ModelHint'
import { status, currentTask, statuses, priorityIssue } from './model'
import { isPermission } from './attention/signals.mjs'
import { workGate } from './attention/workGate.mjs'
import { otherHold } from './attention/workerWait'
import { connections, kinds, waitHint, waitingForCode } from './office/connections'
import { type Point, clamp, deskLayout, routeLayout } from './office/layout'
import { useOrbitHandoff } from './office/OrbitHandoff'
import { Routes, colors, icons } from './office/Routes'
import { TraceBar, tracedConnections, type Trace } from './office/ConnectionTrace'
import { ConnectionPicker } from './office/ConnectionPicker'
import { DeskActivity } from './office/DeskActivity'
import { DeskSignal, turnActivity } from './office/TurnActivity'
import { DeskFinder } from './office/DeskFinder'
import { useUnreadReplies } from './office/unread'
import type { WorkspacePrefs } from './preferences'
import './office.css'
import './office/mission-focus.css'
type Props = {
  accounts?: Account[]
  starter?: React.ReactNode
  p: Project
  scope?: MissionScope
  reveal?: { worker: string; done: () => void }
  act: Action
  open: (x: Panel) => void
  ui: WorkspacePrefs
  focusMode: boolean
  toggleFocus: () => void
}

// An agent can own a stage while working on an unrelated task. Give the
// current task priority over a message delivered into an existing turn.
function missionDesk(scope: MissionScope, worker: Worker, task: Task | undefined, external: Set<string>) {
  if (!scope.participants.has(worker.id)) return
  const work = missionWork(scope, worker, task)
  if (task && work === 'task') {
    const stage = scope.mission.steps.findIndex((step) => step?.task === task.id) + 1
    return stage
      ? { work: 'stage', icon: Flag, label: 'Stage ' + stage, stage, description: 'Mission stage ' + stage }
      : { work: 'delegate', icon: GitFork, label: 'Delegated', description: 'Delegated mission task' }
  }
  if (work === 'input')
    return { work: 'input', icon: Link2, label: 'Prerequisite', description: 'External mission prerequisite' }
  if (work === 'message')
    return { work: 'message', icon: MessageSquare, label: 'Message', description: 'Mission message' }

  const role = scope.owners.has(worker.id)
    ? { icon: Flag, label: 'Mission', description: 'Mission owner' }
    : external.has(worker.id)
      ? { icon: Link2, label: 'Prerequisite', description: 'Owns an external prerequisite' }
      : { icon: MessageSquare, label: 'Contact', description: 'Mission contact' }
  return work === 'other'
    ? {
        work: 'other',
        icon: role.icon,
        label: 'Other work',
        description: role.description + ' · Other work',
      }
    : { ...role, work: 'idle' }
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
export function Pill({ value, text }: { value: Status; text?: string }) {
  return (
    <span className={'pill ' + value}>
      <i />
      {text || statuses[value]}
    </span>
  )
}
export function Office({
  starter,
  p: project,
  accounts,
  act,
  open,
  ui,
  focusMode,
  toggleFocus,
  scope,
  reveal,
}: Props) {
  const p = useMemo(() => (project.demo ? project : displayRoster(project, scope)), [project, scope])
  const profile = useMemo(() => threadAccounts(p, accounts), [p, accounts])
  const { prefs, theme, view: saveView } = ui
  const unread = useUnreadReplies(p)
  const room = prefs.room === 'auto' ? (theme === 'dark' ? 'night' : 'day') : prefs.room
  const saved = prefs.projectViews[p.id] || {}

  const view = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 960, height: 720 })
  const activityButton = useRef<HTMLButtonElement>(null)
  const [activity, setActivity] = useState<{ project: string; agent: string; trigger: HTMLButtonElement }>()
  const findButton = useRef<HTMLButtonElement>(null)
  const located = useRef<HTMLButtonElement>(null)
  const [finding, setFinding] = useState(false)
  const [jump, setJump] = useState<{ worker: string; mission?: string; zoom?: number }>()
  const zoom = jump?.zoom ?? saved.zoom ?? 1
  const [menu, setMenu] = useState(false)
  const [fit, setFit] = useState<boolean>()
  const [trace, setTrace] = useState<Trace>()
  const [picker, setPicker] = useState<string>()
  const menuButton = useRef<HTMLButtonElement>(null)
  const messageButton = useRef<HTMLButtonElement>(null)
  const [draft, setDraft] = useState<{ project: string; mission?: string; from?: string }>()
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
  // Desk order can change while choosing. Never fall back to a different
  // worker, even if a project reuses the same local IDs.
  const unique = new Set(p.workers.map((w) => w.id).filter(Boolean)).size === p.workers.length
  const available = workers.length > 1 && unique
  if (activity && activity.project !== p.id) setActivity(undefined)
  function inspect(trigger: HTMLButtonElement, w: Worker) {
    trigger.focus({ preventScroll: true })
    pointer.current = null
    setMenu(false)
    setActivity({ project: p.id, agent: w.id, trigger })
  }
  if (finding && !available) setFinding(false)
  if (jump && (!unique || jump.mission !== scope?.mission.id || !workers.some((w) => w.id === jump.worker)))
    setJump(undefined)
  const sender = draft?.from && workers.find((w) => w.id === draft.from)
  if (
    draft &&
    (!available || draft.project !== p.id || draft.mission !== scope?.mission.id || (draft.from && !sender))
  )
    setDraft(undefined)
  function select(worker: Worker) {
    if (!draft) return open({ kind: 'thread', id: worker.id })
    if (!sender || sender.id === worker.id) {
      setDraft({ ...draft, from: sender ? undefined : worker.id })
      return
    }
    setDraft(undefined)
    open({ kind: 'message', worker: sender.id, source: worker.id })
  }
  const rows = Math.max(2, Math.ceil(workers.length / 3))
  const base = Math.min(1.17, Math.max(0.71, Math.min(size.width / 855, size.height / 690)))
  const scale = base * zoom
  const width = Math.max(size.width, workers.length <= 1 ? 310 : workers.length === 2 ? 450 : 585)
  const height = Math.max(size.height, rows <= 2 ? 606 : rows * 365 + 120)
  const space = { width: Math.max(size.width, width * zoom), height: Math.max(size.height, height * zoom) }
  const fitting = !jump?.zoom && (fit ?? saved.zoom === undefined)
  const { compact, stage, w, h, coords } = deskLayout(workers, {
    size,
    space,
    scale,
    fitting,
    both: prefs.labels === 'both',
    position,
    drag,
  })
  const pairs = connections(p, saved.hiddenLayers, scope)
  // Wide desks share the name row with the status badge.
  const tightLabel = compact && compact.w < (compact.narrow ? 86 : 176)
  const external = new Set(scope && p.tasks.filter((t) => scope.prerequisites.has(t.id)).map((t) => t.worker))
  const missionRelation = (worker: Worker) =>
    scope &&
    (missionDesk(scope, worker, currentTask(p, worker), external)?.description || 'Outside this mission')
  const notes = new Map(p.messages.map((m) => [m.id, m]))
  const traced = trace && tracedConnections(trace, unique ? p.workers : [], pairs)
  const browse = picker === '*' || picker === 'trace'
  const shown = traced?.visible ?? pairs
  const paths = routeLayout(shown, coords, w, h, stage)
  const sample = useOrbitHandoff(p, unique && !scope && !trace && !draft ? paths : [], prefs.motion, open)
  function endTrace() {
    setTrace(undefined)
    setMenu(false)
    menuButton.current?.focus({ preventScroll: true })
  }
  function jumpTo(worker: string, keepZoom = false) {
    setFinding(false)
    pointer.current = null
    // A temporary close-up must never overwrite the saved zoom or coordinates.
    const tiny = !keepZoom && compact && (compact.w < 125 || !compact.detail)
    setJump({ worker, mission: scope?.mission.id, zoom: tiny ? Math.round(10 / base) / 10 : jump?.zoom })
  }
  // A sidebar/menu jump can mount this view or close a docked thread.
  // Measure in this commit. Waiting for ResizeObserver can steal focus
  // back after the user has already moved on to another control.
  const bottom = jump && !fitting ? 68 : 0
  useLayoutEffect(() => {
    const el = view.current
    if (!reveal || !el) return
    const width = el.clientWidth
    const height = el.clientHeight - bottom
    if (Math.abs(width - size.width) > 1 || Math.abs(height - size.height) > 1) {
      setSize({ width, height })
      return
    }
    reveal.done()
    if (!unique || !coords.has(reveal.worker)) return
    setDraft(undefined)
    setMenu(false)
    jumpTo(reveal.worker)
  }, [reveal, size])
  const point = jump && coords.get(jump.worker)
  useLayoutEffect(() => {
    if (jump) located.current?.focus({ preventScroll: true })
  }, [jump])
  useLayoutEffect(() => {
    const el = view.current
    if (!el || !point || drag || document.activeElement !== located.current) return
    el.scrollLeft = point.x - el.clientWidth / 2
    el.scrollTop = point.y - (el.clientHeight - 68) / 2
  }, [jump, point?.x, point?.y, size.width, size.height])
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
        x: (clamp(a.start.x + dx, w / 2, stage.width - w / 2) * 100) / stage.width,
        y:
          (clamp(a.start.y + dy, h / 2 + 10, stage.height - h / 2 - (compact ? 68 : 10)) * 100) /
          stage.height,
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
      left = (el.scrollLeft + size.width / 2) / stage.width,
      top = (el.scrollTop + size.height / 2) / stage.height
    setJump(undefined)
    setFit(fit)
    saveView(p.id, { zoom: fit ? undefined : next })
    requestAnimationFrame(() => {
      el.scrollLeft = fit ? 0 : el.scrollWidth * left - size.width / 2
      el.scrollTop = fit ? 0 : el.scrollHeight * top - size.height / 2
    })
  }
  return (
    <section
      className="office"
      aria-label={scope && 'Mission · ' + scope.mission.goal}
      data-mission={scope?.mission.id}
      data-tracing={!!trace || undefined}
      data-room={room}
      data-fit={compact ? 'true' : undefined}
      data-narrow={compact?.narrow || undefined}
      data-detail={compact?.detail}
      data-drafting={!!draft || undefined}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.defaultPrevented) return
        if (trace && !draft && e.key === 'Escape') {
          e.preventDefault()
          endTrace()
          return
        }
        if (e.key === '/' && available && !draft && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault()
          setMenu(false)
          setFinding(true)
          return
        }
        if (!draft || e.key !== 'Escape') return
        e.preventDefault()
        setDraft(undefined)
        messageButton.current?.focus()
      }}
      onBlur={(e) => {
        if (draft && e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget))
          setDraft(undefined)
      }}
      onClickCapture={(e) => {
        if (draft && (e.target as Element).closest('.thought,.route')) setDraft(undefined)
      }}
    >
      {traced && (
        <TraceBar
          view={traced}
          filtered={!!saved.hiddenLayers?.length}
          inspect={() => {
            setMenu(false)
            setPicker('trace')
          }}
          end={endTrace}
        />
      )}
      {sample.control}
      <div
        className="pan"
        ref={view}
        style={bottom ? { paddingBottom: bottom } : undefined}
        onClick={() => setMenu(false)}
      >
        <div style={{ ...stage, position: 'relative', overflow: 'hidden' }}>
          {room !== 'plain' && <OfficeArt key={room} night={room === 'night'} />}
          <Routes
            key={scope?.mission.id}
            paths={paths}
            p={p}
            motion={prefs.motion && !p.activityStale}
            dark={room === 'night' || (room === 'plain' && theme === 'dark')}
            focus={
              trace?.agent.id ??
              (scope && !pairs.some(({ links: [first] }) => first.a === focus || first.b === focus)
                ? ''
                : focus)
            }
            open={open}
            choose={setPicker}
          />
          {sample.flight}
          {!workers.length && !starter && (
            <div className="empty-office">
              <UserRoundPlus size={32} />
              <h2>Start with one agent</h2>
              <p>
                {p.noRepository
                  ? 'Describe what you need help with and choose the tools your agent can use.'
                  : 'Create a new Codex thread or bring in a conversation from this repository.'}
              </p>
              <button className="btn primary" onClick={() => open({ kind: 'worker' })}>
                <Plus size={16} /> Add agent
              </button>
            </div>
          )}
          {workers.map((worker) => {
            const s = status(p, worker)
            const reply = unread.has(worker.id) && 'New reply'
            const queue = worker.queuePaused && 'Queue paused'
            // Reserve the desk corners for the mission mark and review button.
            const account = profile?.(worker)
            const textOnly = account && 'provider' in worker && worker.provider === 'claude' && 'Text only'
            const hint = modelHint(p, worker, accounts)
            const showHint = hint && (!compact || compact.deskWidth >= 88)
            const queueIconOnly = showHint || (compact && (compact.narrow || compact.deskWidth < 64))
            const t = currentTask(p, worker)
            const mark = scope && missionDesk(scope, worker, t, external)
            const relation = mark?.description || (scope && 'Outside this mission')
            const source = !traced?.unavailable && trace?.agent.id === worker.id
            const peer = traced?.peers.has(worker.id)
            const tracing = source
              ? 'Tracing connections'
              : peer && 'Direct connection to ' + traced?.agent.name
            const title =
              t?.title || (worker.run ? (worker.run.delivery ? 'Reviewing message' : 'Active turn') : '')
            const headline = prefs.labels === 'role' ? worker.role : title || worker.role
            const action = !draft
              ? 'Open'
              : !sender
                ? 'Choose sender'
                : sender === worker
                  ? 'Change sender'
                  : 'Choose recipient'
            const pos = coords.get(worker.id)!
            const issues = p.issues.filter((i) => i.worker === worker.id && !i.closed)
            const gate = workGate(p, t)
            if (gate?.direct && !issues.includes(gate.issue)) issues.push(gate.issue)
            const issue = priorityIssue(issues)
            const other = otherHold(p, t, issue, gate)
            const review =
              issue &&
              [
                worker.name,
                isPermission(issue) ? 'Review permission' : 'Review',
                other?.detail,
                issue.title,
                issues.length > 1 && issues.length + ' open requests',
              ]
                .filter(Boolean)
                .join(' · ')
            const inspectable = !draft && unique
            const signal = inspectable && !p.demo && worker.run ? turnActivity(p, worker) : undefined
            const shortcut = inspectable && 'Press A for activity'
            const waiting = waitHint(p, t, gate)
            const reason = waiting?.text
            const animate =
              !p.demo &&
              !p.activityStale &&
              prefs.motion &&
              (!scope || (mark && mark.work !== 'other' && mark.work !== 'idle'))
            const event = animate
              ? p.events.find((e) => {
                  if (e.worker !== worker.id) return false
                  if (['command', 'file', 'reply'].includes(e.kind)) return true
                  if (!['message', 'handoff', 'question'].includes(e.kind)) return false
                  if (scope && (!e.ref || !scope.messages.has(e.ref))) return false
                  return e.ref && notes.get(e.ref)?.to === worker.id
                })
              : undefined
            // Keep the event cursor on the latest receipt even if it fails or
            // is dismissed. Falling back to an older one would replay it.
            const note = event?.ref && notes.get(event.ref)
            const pulse =
              note && (note.dismissed || note.failed || note.state === 'sent') ? undefined : event?.id
            return (
              <div
                key={worker.id}
                data-mission-work={mark?.work}
                data-trace={source ? 'source' : peer ? 'peer' : undefined}
                data-located={jump?.worker === worker.id || undefined}
                className={'station' + (drag?.id === worker.id ? ' dragging' : '')}
                style={{
                  left: pos.x,
                  top: pos.y,
                  width: compact?.w,
                  transform: 'translate(-50%, -50%) scale(' + (compact ? 1 : scale) + ')',
                }}
                onMouseEnter={() => setFocus(worker.id)}
                onMouseLeave={() => setFocus('')}
                onFocus={() => setFocus(worker.id)}
                onBlur={() => setFocus('')}
              >
                <button
                  className="select-agent"
                  ref={jump?.worker === worker.id ? located : undefined}
                  onKeyDown={(e) => {
                    if (
                      inspectable &&
                      e.key === 'a' &&
                      !e.repeat &&
                      !e.metaKey &&
                      !e.ctrlKey &&
                      !e.altKey &&
                      !e.nativeEvent.isComposing
                    ) {
                      e.preventDefault()
                      inspect(e.currentTarget, worker)
                      return
                    }
                    if (jump?.worker !== worker.id || draft) return
                    if (e.key === 'Enter' && e.repeat) e.preventDefault()
                    if (e.key === 'Escape') {
                      if (source) return
                      e.preventDefault()
                      setJump(undefined)
                      if (jump.zoom) view.current?.scrollTo(0, 0)
                      findButton.current?.focus()
                    }
                  }}
                  aria-label={action + ' ' + worker.name + ' · ' + worker.role}
                  aria-keyshortcuts={inspectable ? 'A' : undefined}
                  aria-pressed={draft ? sender === worker : undefined}
                  title={[
                    worker.name,
                    tracing,
                    relation,
                    reply,
                    worker.role,
                    title || 'No active task',
                    account,
                    textOnly,
                    hint?.label,
                    reason,
                    other && review,
                    queue,
                    signal?.summary,
                    shortcut,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  aria-description={[
                    tracing,
                    relation,
                    statuses[s],
                    account,
                    textOnly,
                    hint?.label,
                    reply,
                    title,
                    reason,
                    other?.detail,
                    issue?.title,
                    queue,
                    signal?.summary,
                    shortcut,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  onPointerDown={draft ? undefined : (e) => down(e, worker.id)}
                  onPointerMove={draft ? undefined : move}
                  onPointerUp={draft ? undefined : up}
                  onPointerCancel={() => {
                    pointer.current = null
                    setDrag(null)
                  }}
                  onClick={(e) => {
                    if (e.detail === 0 || !pointer.current?.moved) select(worker)
                    pointer.current = null
                  }}
                >
                  <div className="desk" style={{ width: compact?.deskWidth }}>
                    <Desk
                      key={
                        scope
                          ? JSON.stringify([scope.mission.id, mark?.work, t?.id, animate])
                          : String(animate)
                      }
                      action={animate ? signal?.action : undefined}
                      speed={hint?.speed}
                      model={hint?.model}
                      effort={hint?.effort}
                      pulse={pulse}
                    />
                    {showHint && <ModelHint hint={hint} />}
                  </div>
                  {mark && (
                    <span className="mission-mark" aria-hidden>
                      <mark.icon size={12} strokeWidth={2.5} />
                      <span>{mark.label}</span>
                      {'stage' in mark && <b>{mark.stage}</b>}
                      {mark.work === 'other' && <b>Other</b>}
                    </span>
                  )}
                  <div
                    style={{ height: compact?.tag }}
                    data-tight={tightLabel || undefined}
                    className={'worker-tag ' + (issue ? 'attention' : '')}
                  >
                    <span className="desk-headline" dir="auto">
                      {headline}
                    </span>
                    {queue && !queueIconOnly && (
                      <b className="queue-label" aria-hidden>
                        {queue}
                      </b>
                    )}
                    <div>
                      <strong className="desk-owner">
                        {queue && queueIconOnly && (
                          <CirclePause className="queue-marker" size={13} strokeWidth={2.5} aria-hidden />
                        )}
                        {reply && <Mail className="reply-marker" size={13} strokeWidth={2.5} aria-hidden />}
                        <span dir="auto">{worker.name}</span>
                        {worker.lead && <Crown size={14} strokeWidth={2.2} />}
                      </strong>
                      <Pill
                        value={s}
                        text={s === 'waiting' && waitingForCode(p, t) ? 'Needs code' : undefined}
                      />
                    </div>
                    {prefs.labels === 'both' && !compact?.narrow && (
                      <small dir="auto">{title ? worker.role : 'No active task'}</small>
                    )}
                    {account && compact?.detail !== false && <bdi className="desk-profile">{account}</bdi>}
                  </div>
                </button>
                {issue && (
                  <button
                    className="thought"
                    aria-label={review}
                    title={review}
                    onClick={() => open({ kind: 'issue', id: issue.id })}
                  >
                    {issues.length > 1 ? issues.length : '!'}
                  </button>
                )}
                {signal && !issue && !waiting && (
                  <DeskSignal signal={signal} worker={worker} inspect={inspect} />
                )}
                {waiting && !issue && (
                  <button
                    className="thought wait"
                    title={reason}
                    aria-label={worker.name + ' · ' + reason}
                    onClick={() => open(waiting.target)}
                  >
                    <Hourglass size={15} />
                  </button>
                )}
              </div>
            )
          })}
        </div>
      </div>
      {starter && <div className="first-office">{starter}</div>}
      <div className="zoom tools" data-tight={size.width < 360 || undefined}>
        {workers.length > 0 && (
          <>
            <button
              title="Zoom out"
              onClick={() => changeZoom(zoom - 0.1)}
              disabled={!!compact || zoom <= 0.7}
            >
              <Minus size={16} />
            </button>
            <button className="zoom-label" title="Reset zoom" onClick={() => changeZoom(1)}>
              {compact ? 'Fit' : Math.round(zoom * 100) + '%'}
            </button>
            <button
              title="Zoom in"
              onClick={() => changeZoom(compact ? 1 : zoom + 0.1)}
              disabled={zoom >= 1.8}
            >
              <Plus size={16} />
            </button>
            <b />
            <button
              title="Fit to view"
              aria-label="Fit to view"
              className={jump?.zoom ? 'return-fit' : undefined}
              aria-pressed={!!compact}
              onClick={() => {
                changeZoom(1, true)
              }}
            >
              {jump?.zoom ? 'Fit' : <Maximize size={15} />}
            </button>
          </>
        )}
        <button title={focusMode ? 'Exit focus mode' : 'Focus mode'} onClick={toggleFocus}>
          {focusMode ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </button>
      </div>
      <div
        className="tools layers"
        data-compact={size.width < 405 ? 'icons' : size.width < 620 ? 'short' : undefined}
        onKeyDown={(e) => {
          if (menu && e.key === 'Escape') {
            e.stopPropagation()
            setMenu(false)
            menuButton.current?.focus()
          }
        }}
      >
        {available && (
          <button
            ref={findButton}
            title="Find agent"
            aria-label="Find agent"
            aria-keyshortcuts="/"
            aria-haspopup="dialog"
            onClick={(e) => {
              e.currentTarget.focus({ preventScroll: true })
              setMenu(false)
              setFinding(true)
            }}
          >
            <UserSearch size={16} />
            {size.width >= 405 && 'Find'}
          </button>
        )}
        {draft && (
          <span className="desk-prompt" role="status">
            {sender && <strong>From {sender.name}</strong>}
            {sender ? 'Choose recipient' : 'Choose sender'}
          </span>
        )}
        {available && (
          <button
            ref={messageButton}
            className="desk-message"
            title={draft ? 'Cancel message selection' : 'Draft a message between agents'}
            aria-label={draft ? 'Cancel message selection' : 'Draft a message between agents'}
            onClick={(e) => {
              setMenu(false)
              pointer.current = null
              setDraft(draft ? undefined : { project: p.id, mission: scope?.mission.id })
              if (!draft && !e.detail)
                view.current?.querySelector<HTMLButtonElement>('.select-agent')?.focus()
            }}
          >
            {draft ? <X size={16} /> : <MailPlus size={16} />}
            <span>{draft ? 'Cancel' : 'Message'}</span>
          </button>
        )}
        {unique && workers.length > 0 && (
          <button
            ref={activityButton}
            aria-label="Agent activity"
            title="Agent activity"
            aria-haspopup="dialog"
            onClick={(e) =>
              inspect(
                e.currentTarget,
                workers.find((w) => w.id === jump?.worker) ??
                  workers.find((w) => w.run?.turn) ??
                  workers.find((w) => w.run) ??
                  workers[0],
              )
            }
          >
            <Activity size={16} aria-hidden="true" />
          </button>
        )}
        <button
          className="customize-office"
          aria-label="Customize workspace"
          title="Customize workspace"
          onClick={() => open({ kind: 'settings', tab: 'workspace' })}
        >
          <Settings2 size={16} />
        </button>
        {workers.length > 0 && (
          <>
            <b />
            <button
              ref={menuButton}
              aria-expanded={menu}
              className={menu ? 'picked' : ''}
              onClick={() => setMenu(!menu)}
              title="Connection settings"
            >
              <Network size={16} />
              <span>Connections</span>
            </button>
            {menu && (
              <div className="layer-pop">
                <button
                  disabled={!pairs.length}
                  aria-haspopup="dialog"
                  onClick={() => {
                    menuButton.current?.focus()
                    setMenu(false)
                    setPicker('*')
                  }}
                >
                  <List size={15} /> {scope ? 'Mission connections' : 'All connections'}
                </button>
                <hr />
                {kinds.map((k, i) => {
                  const Icon = icons[k]
                  return (
                    <button
                      key={k}
                      aria-pressed={!saved.hiddenLayers?.includes(k)}
                      onClick={() => {
                        const set = new Set(kinds.filter((x) => !saved.hiddenLayers?.includes(x)))
                        if (set.has(k)) set.delete(k)
                        else set.add(k)
                        saveView(p.id, { hiddenLayers: kinds.filter((x) => !set.has(x)) })
                      }}
                    >
                      <Icon size={16} color={colors[k]} />
                      {['Messages', 'Handoffs', 'Dependencies', 'Delegation'][i]}
                      {!saved.hiddenLayers?.includes(k) && <Check size={15} />}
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
          </>
        )}
      </div>
      {activity?.project === p.id && (
        <DeskActivity
          project={p}
          workers={unique ? workers : []}
          initial={activity.agent}
          relation={missionRelation}
          open={open}
          close={() => {
            setActivity(undefined)
            if (!activity.trigger.isConnected) activityButton.current?.focus({ preventScroll: true })
          }}
        />
      )}
      {finding && available && (
        <DeskFinder
          project={p}
          profile={profile}
          workers={
            scope
              ? [...workers].sort(
                  (a, b) => Number(scope.participants.has(b.id)) - Number(scope.participants.has(a.id)),
                )
              : workers
          }
          relation={missionRelation}
          jump={jumpTo}
          close={() => setFinding(false)}
        />
      )}
      {picker && (
        <ConnectionPicker
          work={{ project: p, scope, hidden: saved.hiddenLayers }}
          key={JSON.stringify([p.id, scope?.mission.id, picker])}
          workers={browse ? workers : undefined}
          pairs={browse ? pairs : shown.filter((pair) => pair.key === picker)}
          initial={picker === 'trace' ? traced : undefined}
          trace={
            unique
              ? (selection) => {
                  setDraft(undefined)
                  setTrace(selection)
                  jumpTo(selection.agent.id, true)
                }
              : undefined
          }
          close={() => setPicker(undefined)}
          open={open}
        />
      )}
    </section>
  )
}
