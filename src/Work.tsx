import { onDemand } from './onDemand'
import { agentLabels } from './agentLabel'
import { projectTags } from './projectLabels'
import { ProjectName } from './ProjectName'
import { ScheduledInbox, type ScheduledReview } from './missions/ScheduledInbox'
import { useMemo, useState, useLayoutEffect, useRef } from 'react'
import { arrange, type WorkspacePrefs, type ViewFilters } from './preferences'
import { RunPicker } from './missions/RunPicker'
import { runSelection, type RunRef } from './missions/runSelection'
import { missionWork, type MissionScope } from './missions/scope'
import {
  activityRows,
  taskResults,
  messageRosters,
  messageRows,
  matchQuery,
  type TaskRow,
} from './work/projection'
import { otherTaskReview, taskContext, type TaskContext } from './work/tasks'
import { projectFilter } from './work/ProjectFilter'
import { activityLabels } from './work/activityLabels'
import { ActivityResults } from './work/ActivityResults'
import { agentFilter } from './AgentFilter'
import { SavedViews } from './SavedViews'
import { downstreamLabel, downstreamSummary, rankedDecisions } from './attention/decisions.mjs'
import { attentionSignals, isPermission } from './attention/signals.mjs'
import { guidanceCueFor } from './overview/summary.mjs'
import { isMoveBrief } from './attention/workGate.mjs'
import { otherHold, workerWait } from './attention/workerWait'
import {
  ArrowUpRight,
  ArrowRight,
  ChevronRight,
  Search,
  Star,
  CornerDownRight,
  Crown,
  UserRoundPlus,
  Check,
  CheckCheck,
  CircleAlert,
  CircleX,
  Clock3,
  Mail,
  Activity,
  MessagesSquare,
  Bell,
  BellRing,
  Eye,
  EyeOff,
} from 'lucide-react'
import { Avatar } from './Avatar'
import { Pill } from './Office'
import { deliveryLabel, deliveryState } from './messageDelivery'
import { useMessageStars } from './messageStars'
import { uniqueById } from './records'
import './message-exchange.css'
import './work/task-reviews.css'
import { ThreadOperations, turnActivity } from './office/TurnActivity'
import { useUnreadReplies } from './office/unread'
import { EventRow, Face, FeedTime } from './EventRow'
import { sidebarEvents } from './work/sidebarEvents'
import type { useFeedPrivacy } from './work/useFeedPrivacy'
import './work/feed.css'
import { PanelBoundary } from './PanelBoundary'
import { proposalSearch } from './proposalSearch'
import { assignmentLabels } from './work/assignmentLabels'
import { peerQuestion } from './work/peerQuestion'
import { decisionRecord } from './work/decisionRecord'
import { matchWorkerGoal, WorkerGoalMatch } from './WorkerGoalMatch'
import { blocksWorker, currentTask, label, elapsed, status, statuses, priorityIssue } from './model'
import type { Action, Issue, Panel, Project, Log, Worker, WorkspaceCapacity } from './types'
import './office/thread-list.css'
import { turnAccounts } from './TurnSettings'
import { threadAccounts } from './work/threadAccount'
import './work/thread-account.css'
const Overview = onDemand(
  async () => ({ default: (await import('./overview/Overview')).Overview }),
  'Opening overview…',
)

export const projectPages = ['office', 'map', 'list'] as const
export function isProjectPage(page: string | null): page is (typeof projectPages)[number] {
  return projectPages.some((id) => id === page)
}
export const titles = {
  office: 'Office',
  map: 'Map',
  list: 'List',
  inbox: 'Inbox',
  tasks: 'Tasks',
  activity: 'Activity',
  overview: 'Overview',
  messages: 'Messages',
}
export type Page = keyof typeof titles
export type Go = (panel: Panel, project?: Project) => void
export type Nav = (page: Page, project?: Project) => void

function emptyInbox(projects: Project[], { query, selection, agent, filter }: ViewFilters) {
  const resolved = filter === 'Resolved'
  const state = resolved ? 'resolved' : 'open'
  if (selection === 'all' && !agent && !query.trim()) return `No ${state} decisions.`
  const total = projects.reduce(
    (sum, p) => sum + p.issues.filter((i) => Boolean(i.closed) === resolved).length,
    0,
  )
  return (
    <>
      No {state} decisions match these filters.
      {total > 0 && (
        <div>
          {total} {state} in the inbox.
        </div>
      )}
    </>
  )
}

function inboxRows(projects: Project[], resolved: boolean) {
  if (!resolved) return rankedDecisions(projects)
  return projects
    .flatMap((project) =>
      project.issues.filter((i) => i.closed).map((issue) => ({ project, issue, impact: [] })),
    )
    .sort((a, b) => b.issue.at - a.issue.at)
}

function attentionSummary(issue: Issue) {
  if (isPermission(issue)) return 'Permission request'
  if (issue.kind === 'review') return 'Review requested'
  if (issue.kind === 'effort') return 'Reasoning hold'
  if (issue.kind === 'question') return 'Question'
  return 'Decision needed'
}

function Attention({
  decision,
  go,
  hideDetails,
}: {
  decision: ReturnType<typeof rankedDecisions>[number]
  go: Go
  hideDetails: boolean
}) {
  const { project: p, issue: i, impact } = decision
  return (
    <button className="attention-card" onClick={() => go({ kind: 'issue', id: i.id }, p)}>
      <div className="inline">
        {hideDetails ? (
          <>
            <strong>{attentionSummary(i)}</strong>
            <FeedTime at={i.at} />
          </>
        ) : (
          <>
            <Face p={p} id={i.worker} size={25} />
            <strong>{label(p, i.worker)}</strong>
            <time>{elapsed(i.at)}</time>
          </>
        )}
      </div>
      {!hideDetails && <p>{i.title}</p>}
      {!!impact.length && <small>{downstreamLabel(impact.length)}</small>}
      <span className="review">
        {isPermission(i) ? 'Review permission' : 'Review'} <ArrowRight size={14} />
      </span>
    </button>
  )
}
function InboxAttention({
  projects,
  members,
  due,
  go,
}: {
  projects: Project[]
  members: Project[]
  due: ScheduledReview[]
  go: Go
}) {
  const included = new Set(members.map((p) => p.id))
  const outside = projects
    .filter((p) => !included.has(p.id))
    .flatMap((p) => p.issues.filter((i) => !i.closed))
  const permissions = outside.filter(isPermission).length
  const scheduled = due.filter(({ project }) => !included.has(project.id)).length
  const count = (n: number, item: string) => n + ' ' + item + (n === 1 ? '' : 's')
  const detail = permissions ? ' (' + count(permissions, 'permission') + ')' : ''
  const hidden = [
    outside.length && count(outside.length, 'open decision') + detail,
    scheduled && count(scheduled, 'scheduled review') + ' due',
  ]
    .filter(Boolean)
    .join(' · ')
  const { urgent } = attentionSignals(projects, Date.now())
  const tasks = urgent.filter((u) => u.panel.kind === 'task').length
  const messages = urgent.length - tasks
  const alerts = [
    tasks && count(tasks, 'task'),
    messages && messages + (messages === 1 ? ' failed delivery' : ' failed deliveries'),
  ]
    .filter(Boolean)
    .join(' and ')
  return (
    <button
      className="inline inbox-attention"
      aria-label="Attention center"
      aria-describedby="attention-summary"
      onClick={() => go({ kind: 'attention' })}
    >
      <BellRing size={18} />
      <span className="summary">
        <strong>Attention center</strong>
        <small id="attention-summary">
          {hidden && 'Outside this project filter · ' + hidden + '. '}
          {alerts && 'Review ' + alerts + ' across the workspace.'}
          {!hidden && !alerts && 'Review decisions, catch up on activity and manage snoozed threads.'}
        </small>
      </span>
      <ChevronRight size={16} />
    </button>
  )
}
export function Feed({
  p,
  go,
  nav,
  privacy,
}: {
  p: Project
  go: Go
  nav: Nav
  privacy: ReturnType<typeof useFeedPrivacy>
}) {
  const { hidden } = privacy
  const toggle = hidden ? 'Show activity sidebar details' : 'Hide activity sidebar details'
  const alerts = rankedDecisions([p])
  const [first] = alerts
  return (
    <aside className="feed">
      {first && (
        <section>
          <h3>
            <Bell size={17} />
            Needs you <em>{alerts.length}</em>
            {alerts.length > 1 && (
              <button className="link" onClick={() => nav('inbox')}>
                View all
              </button>
            )}
          </h3>
          <Attention
            key={JSON.stringify([p.id, first.issue.id, first.issue.at, first.issue.worker, hidden])}
            decision={first}
            go={go}
            hideDetails={hidden}
          />
        </section>
      )}
      <div className="activity-head">
        <h3>
          <Activity size={18} />
          Activity
          {/* A held Space on Hide must not activate Show after a remote change. */}
          <button
            key={privacy.generation}
            className="icon-btn feed-privacy"
            title={toggle}
            aria-label={toggle}
            onKeyDown={(event) => {
              if (event.repeat && event.key === 'Enter') event.preventDefault()
            }}
            onClick={privacy.toggle}
          >
            {hidden ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
          <button
            className="icon-btn"
            aria-label="Expand activity"
            title="Expand activity"
            onClick={() => nav('activity')}
          >
            <ArrowUpRight size={17} />
          </button>
        </h3>
        {(hidden || privacy.temporary) && (
          <p role="status">
            {hidden &&
              (privacy.saved
                ? 'Only sidebar previews are hidden. Open an item to see its details.'
                : 'This tab hides sidebar details until reload. Other views show them.')}
            {privacy.temporary && ' This setting could not be saved. It applies only until reload.'}
          </p>
        )}
      </div>
      <div className="events" key={JSON.stringify([p.id, hidden])}>
        {(hidden ? p.events.slice(0, 24) : sidebarEvents(p.events)).map((e) => (
          <EventRow key={e.id} e={e} p={p} go={go} hideDetails={hidden} />
        ))}
        {!p.events.length && <div className="blank">New activity will appear here.</div>}
      </div>
      <button className="feed-end" onClick={() => nav('activity')}>
        View all activity <ArrowRight size={14} />
      </button>
    </aside>
  )
}
function TaskItem({ p, t, go, mission, child, detail }: TaskRow & { go: Go }) {
  return (
    <button
      className={'record task-item' + (child ? ' child' : '')}
      onClick={() => go({ kind: 'task', id: t.id }, p)}
    >
      {child && <CornerDownRight size={15} />}
      <div className="grow">
        <strong>{t.title}</strong>
        {mission && (
          <small title={mission}>
            {p.name} · {mission}
          </small>
        )}
        <small>{[!mission && p.name, detail].filter(Boolean).join(' · ')}</small>
      </div>
      <div className="inline person">
        <Face p={p} id={t.worker} />
        {label(p, t.worker)}
      </div>
      <Pill value={t.status} />
      <ChevronRight size={16} />
    </button>
  )
}
const receiptIcons = {
  retry: Clock3,
  queued: Clock3,
  withdrawn: CircleX,
  dismissed: CircleX,
  failed: CircleAlert,
  deferred: Clock3,
  sent: Check,
  received: CheckCheck,
  acted: CheckCheck,
}
function MessageItem({
  p,
  starred,
  identity,
  m,
  sender,
  human,
  from,
  to,
  go,
  mission,
  caption,
  hold,
  preview,
}: ReturnType<typeof messageRows>[number] & {
  go: Go
  starred: boolean
  identity?: { name: string; tag: string }
}) {
  const projectName = identity ? identity.name + ' · ' + identity.tag : p.name
  const state = deliveryState(m)
  const Icon = hold ? Clock3 : receiptIcons[state]
  return (
    <button className="record" onClick={() => go({ kind: 'message', id: m.id }, p)}>
      {sender ? (
        <Avatar skin={sender.skin} size={34} />
      ) : (
        <span aria-hidden className="user-badge" style={{ width: 34 }}>
          {human ? 'Y' : '?'}
        </span>
      )}
      <div className="grow" style={{ flexBasis: '12rem' }}>
        <strong className="inline" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
          {starred && (
            <Star
              size={13}
              role="img"
              aria-label="Starred"
              color="var(--active)"
              fill="var(--active)"
              style={{ flexShrink: 0 }}
            />
          )}
          <bdi>{from}</bdi>
          <ArrowRight size={14} aria-label="to" role="img" style={{ flexShrink: 0 }} />
          <bdi>{to}</bdi>
        </strong>
        <small title={[projectName, mission, caption].filter(Boolean).join(' · ')}>
          {identity ? <ProjectName {...identity} /> : p.name} · {mission && mission + ' · '}
          {caption}
        </small>
        <span className={preview ? 'message-match' : undefined}>{preview || m.text}</span>
      </div>
      <div
        className={'receipt ' + state}
        title={
          state === 'deferred'
            ? m.deliveryHold
              ? 'Delivery is on hold. Open the handoff to review what happened.'
              : m.reservedFor
                ? 'Reserved for a specific assignment. Open this handoff to see the task.'
                : 'Saved for ' + to + '’s next assignment. No turn starts automatically.'
            : undefined
        }
      >
        <Icon size={15} />
        {deliveryLabel(m, hold)}
      </div>
      <time>{elapsed(m.at)}</time>
    </button>
  )
}
function threadSummary(
  { p, gateFor, waitingOn }: TaskContext,
  w: Worker,
  display: string,
  unread: boolean,
  query: string,
  account?: string,
  scope?: MissionScope,
) {
  const t = currentTask(p, w)
  const issues = p.issues.filter((i) => i.worker === w.id)
  const issue = priorityIssue(issues)
  const gate = gateFor(t)
  const primary = issue && blocksWorker(issue) ? issue : gate?.direct ? gate.issue : undefined
  const wait = workerWait(p, t, gate)
  // Keep the active turn and its wait shortcut ahead of a separate review.
  const separate = t ? t.status === 'working' || t.status === 'queued' : w.run && !w.run.task
  const review = separate && !primary && !wait && !gate ? otherTaskReview(p, issues, t, scope) : undefined
  const blocker = primary ?? review?.issue
  const other = review
    ? { label: 'Other task', detail: 'Other task · ' + review.held.title }
    : otherHold(p, t, primary, gate)
  const why = wait?.text || (!other && primary?.title) || (t && waitingOn(t, gate))
  // The reason this assignment is held takes precedence over activity.
  const signal = !w.archived && !why && !wait && w.run?.activity?.length ? turnActivity(p, w) : undefined
  // A matching category may otherwise be hidden behind the phone's +N.
  if (query && signal?.summary) {
    signal.groups.sort((a, b) => Number(b.label.includes(query)) - Number(a.label.includes(query)))
  }
  const state = status(p, w)
  const work = scope && missionWork(scope, w, t)
  const prefix = work === 'other' ? 'Other work · ' : work === 'input' ? 'Prerequisite · ' : ''
  const title = prefix + (t?.title || (w.run ? 'Reviewing message' : '+ Assign a task'))
  const reply = unread ? 'New reply unread' : undefined
  const queue = !w.archived && w.queuePaused ? 'Queue paused' : undefined
  const fields = (
    w.archived
      ? [display, w.role, 'Archived', reply, account]
      : [
          display,
          w.role,
          title,
          statuses[state],
          why,
          wait?.compact,
          blocker && 'Needs you',
          blocker?.kind,
          other?.detail,
          blocker?.title,
          reply,
          queue,
          signal?.summary,
          account,
        ]
  )
    .join(' ')
    .toLowerCase()
  const direct = fields.includes(query) || account?.toLowerCase().replaceAll(' · ', ' ').includes(query)
  const reason =
    !direct &&
    !w.archived &&
    [blocker?.reason && [other?.label, blocker.reason].filter(Boolean).join(' · '), gate?.issue.reason].find(
      (text) => text?.toLowerCase().includes(query),
    )
  const goal = direct || reason ? undefined : matchWorkerGoal(w, query.split(/\s+/), fields)
  return {
    w,
    display,
    account,
    t,
    why,
    title,
    state,
    blocker,
    reviewTask: review?.held.id,
    other,
    wait,
    unread,
    queue,
    signal,
    goal,
    reason,
    matches: direct || !!goal || !!reason,
  }
}
function ThreadItem({ p, entry, go }: { p: Project; entry: ReturnType<typeof threadSummary>; go: Go }) {
  const {
    w,
    display,
    account,
    t,
    why,
    title,
    state,
    blocker,
    reviewTask,
    other,
    wait,
    unread,
    queue,
    goal,
    reason,
    signal,
  } = entry
  const profile = account && (
    <small className="thread-account" aria-hidden>
      <bdi>{account}</bdi>
    </small>
  )
  const reply = unread ? 'New reply' : undefined
  const marker = unread && <Mail className="reply-marker" size={13} strokeWidth={2.5} aria-hidden />
  if (w.archived)
    return (
      <div className="record thread-item">
        <button
          className="inline archived-thread"
          aria-label={'Open archived thread · ' + display}
          title={reply}
          aria-description={[reply, w.role, account, goal?.label].filter(Boolean).join(' · ')}
          onClick={() => go({ kind: 'thread', id: w.id }, p)}
        >
          <Avatar skin={w.skin} size={38} />
          <div className="grow">
            <strong>
              {marker}
              {display}
            </strong>
            <small>{w.role}</small>
            {profile}
            {goal && <WorkerGoalMatch match={goal} inThread />}
          </div>
          <span className="pill">Archived</span>
          <ChevronRight size={16} />
        </button>
      </div>
    )
  const review =
    blocker &&
    [
      isPermission(blocker) ? 'Review permission' : 'Review',
      display,
      reviewTask ? other?.label : other?.detail,
      blocker.title,
    ]
      .filter(Boolean)
      .join(' · ')
  return (
    <div className="record thread-item">
      <button
        className="inline"
        title={[reply, queue, signal?.summary].filter(Boolean).join(' · ') || undefined}
        aria-description={[
          statuses[state],
          account,
          reply,
          title,
          why,
          other?.detail,
          other && blocker?.title,
          reason,
          goal?.label,
          queue,
          signal?.summary,
        ]
          .filter(Boolean)
          .join(' · ')}
        onClick={() => go({ kind: 'thread', id: w.id }, p)}
      >
        <Avatar skin={w.skin} size={38} />
        <div>
          <strong>
            {marker}
            {display} {w.lead && <Crown size={13} />}
          </strong>
          <small>{w.role}</small>
          {profile}
          {queue && (
            <small className="queue-label" aria-hidden>
              {queue}
            </small>
          )}
          {reason && (
            <small className="thread-reason" aria-hidden title={reason}>
              {reason}
            </small>
          )}
          {goal && <WorkerGoalMatch match={goal} inThread />}
        </div>
      </button>
      <button
        className="grow"
        aria-label={[title, display, why].filter(Boolean).join(' · ')}
        aria-description={signal?.summary}
        title={[title, why, signal?.summary].filter(Boolean).join(' · ')}
        onClick={() =>
          go(
            t
              ? { kind: 'task', id: t.id }
              : w.run
                ? { kind: 'thread', id: w.id, tab: 'messages' }
                : { kind: 'task', worker: w.id },
            p,
          )
        }
      >
        <strong>{title}</strong>
        {signal?.summary ? (
          <ThreadOperations signal={signal} files={t?.files} />
        ) : (
          <small className={why ? 'thread-reason' : undefined}>
            {wait?.compact || why || t?.files || p.name}
          </small>
        )}
      </button>
      {blocker ? (
        <button
          key={JSON.stringify([p.id, blocker.id])}
          className="thread-review"
          title={review}
          aria-label={'Needs you · ' + review}
          onClick={() =>
            go(reviewTask ? { kind: 'task', id: reviewTask } : { kind: 'issue', id: blocker.id }, p)
          }
        >
          <Pill value={state} />
          {other ? (
            <small>
              {reviewTask && <CircleAlert aria-hidden size={11} />} {other.label}
            </small>
          ) : (
            state !== 'blocked' && <small>Needs you</small>
          )}
        </button>
      ) : wait ? (
        <button
          className="thread-review"
          title={wait.text}
          aria-label={statuses[state] + ' · ' + display + ' · ' + wait.text}
          onClick={() => go(wait.target, p)}
        >
          <Pill value={state} />
        </button>
      ) : (
        <Pill value={state} />
      )}
      <button
        className="icon-btn"
        title={'Message ' + display}
        onClick={() => go({ kind: 'thread', id: w.id }, p)}
      >
        <MessagesSquare size={17} />
      </button>
    </div>
  )
}
// Count distinct agents in the searched mission roster. A different assignment
// can need a review while this one waits, so groups deliberately overlap.
function rosterFilter(
  entries: ReturnType<typeof threadSummary>[],
  selected: string,
  change: (value: string) => void,
  menu: React.Ref<HTMLSelectElement>,
) {
  const options = [
    'blocked',
    'waiting',
    'working',
    'idle',
    'queued',
    'failed',
    'interrupted',
    'paused',
  ] as const
  function matches(entry: (typeof entries)[number], value: string) {
    if (value === 'paused') return !!entry.queue
    if (value === 'blocked') return !!entry.blocker || entry.state === 'blocked'
    if (value === 'waiting') return !!entry.wait || entry.state === 'waiting'
    return !value || entry.state === value
  }
  const description =
    'Counts reflect agents matching the search. An agent can be working or waiting with a paused queue.'
  const control = (
    <select
      ref={menu}
      className="roster-filter"
      aria-label="Filter agents by status"
      aria-description={description}
      title={description}
      value={selected}
      data-active={!!selected}
      onChange={(e) => change(e.target.value)}
    >
      <option value="">All statuses ({entries.length})</option>
      {options.map((value) => {
        const count = entries.filter((entry) => matches(entry, value)).length
        return (
          <option key={value} value={value}>
            {value === 'paused' ? 'Queue paused' : statuses[value]} ({count})
          </option>
        )
      })}
    </select>
  )
  return { control, rows: entries.filter((entry) => matches(entry, selected)) }
}

export function Work({
  snapshot,
  starter,
  capacity,
  act,
  due = [],
  ui,
  scope,
  requested,
  page,
  p,
  projects,
  go,
  nav,
  history,
}: {
  starter?: React.ReactNode
  snapshot?: import('./overview/accountWaits.mjs').Connections
  capacity?: WorkspaceCapacity
  act?: Action
  ui: WorkspacePrefs
  scope?: MissionScope
  requested?: ViewFilters & { page: Page }
  due?: ScheduledReview[]
  page: Page
  p: Project
  projects: Project[]
  go: Go
  nav: Nav
  history: Record<string, Log[]>
}) {
  const [agent, setAgent] = useState<Pick<ViewFilters, 'agent' | 'agentProject'>>({ agent: '' })
  const unread = useUnreadReplies(page === 'list' ? p : undefined)
  const [query, setQuery] = useState('')
  const [rosterStatus, setRosterStatus] = useState('')
  const statusMenu = useRef<HTMLSelectElement>(null)
  const [selection, setSelection] = useState('all')
  const [filter, setFilter] = useState(page === 'inbox' ? 'Open' : page === 'list' ? 'Active' : 'All')
  const projectMenu = useRef<HTMLSelectElement>(null)
  const filterable = page === 'list' || page === 'overview' ? [] : projects
  const project = projectFilter(filterable, ui.prefs.projectViews, selection, chooseProject, projectMenu)
  const { unavailable } = project
  // Typing and paging change the view, not the project snapshot.
  const activity = useMemo(
    () => (page === 'activity' ? activityLabels(projects, projectTags(projects)) : undefined),
    [page, projects],
  )
  // Share the full project roster (including archived names) with Messages.
  // Keep ambiguous records in the row data so receipt checks still see them.
  const peers = messageRosters(project.set)
  const stars = useMessageStars()
  const set =
    page === 'messages'
      ? project.set
      : project.set.map((p) => ({
          ...p,
          workers: p.workers.map((w) => peers.find(p, w.id) ?? w),
        }))
  const canFilterRuns = page === 'tasks' || page === 'messages'
  const [runs, setRuns] = useState<RunRef[]>([])
  const selectedRuns = canFilterRuns ? runSelection(projects, runs) : undefined
  const showScheduled =
    page === 'inbox' &&
    filter === 'Open' &&
    !agent.agent &&
    due.some(({ project }) => set.some((p) => p.id === project.id))
  const filters = { query, selection, filter, ...agent, ...(selectedRuns && { runs }) }
  function chooseProject(id: string) {
    setSelection(id)
    setAgent({ agent: '' })
  }
  function apply(view: ViewFilters) {
    // A damaged saved filter must stay visibly unavailable until cleared.
    setRuns(view.runs === undefined ? [] : view.runs)
    setSelection(typeof view.selection === 'string' ? view.selection : '')
    setFilter(view.filter)
    setAgent({ agent: view.agent, agentProject: view.agentProject })
    setQuery(view.query)
  }
  useLayoutEffect(() => {
    if (requested?.page === page) apply(requested)
  }, [requested, page])
  const { matches: matchesAgent, control: agentPicker } = agentFilter(peers.choices, agent, setAgent)
  const matches = matchQuery(query)
  const options =
    page === 'inbox'
      ? ['Open', 'Resolved']
      : page === 'messages'
        ? ['All', 'Questions', 'Handoffs', 'Awaiting action', 'Starred']
        : page === 'tasks'
          ? ['All', 'Open', 'Needs action', 'Queued', 'Waiting', 'Blocked', 'Completed']
          : page === 'list'
            ? ['Active', 'Archived']
            : ['All', 'Work', 'Communication', 'Decisions', 'Brief lookups']
  const threadAccount = page === 'list' ? threadAccounts(p, turnAccounts(snapshot)) : undefined
  function rosterRows() {
    const phrase = query.trim().toLowerCase()
    const tasks = taskContext(p)
    const archived = filter === 'Archived'
    const labels = agentLabels(archived ? p.workers : p.workers.filter((w) => !w.archived))
    const entries = (archived ? p.workers : arrange(p, ui.prefs))
      .filter((w) => (!scope || scope.participants.has(w.id)) && !!w.archived === archived)
      .map((w) =>
        threadSummary(
          tasks,
          w,
          labels.get(w.id) ?? w.name,
          unread.has(w.id),
          phrase,
          threadAccount?.(w),
          scope,
        ),
      )
      .filter((entry) => entry.matches)
    return archived
      ? { rows: entries, control: null }
      : rosterFilter(entries, rosterStatus, setRosterStatus, statusMenu)
  }
  const roster = page === 'list' ? rosterRows() : undefined
  const first = roster && filter === 'Active' && !query && !rosterStatus && starter
  const content = () => {
    if (roster) return roster.rows.map((entry) => <ThreadItem key={entry.w.id} entry={entry} p={p} go={go} />)
    if (page === 'inbox') {
      const guidance = guidanceCueFor(filter === 'Resolved' ? [] : set)
      const proposals = new Map(set.map((p) => [p, proposalSearch(p, query)]))
      const labels = new Map<Project, ReturnType<typeof assignmentLabels>>()
      const assignment = (p: Project, id?: string) => {
        if (!id) return
        if (!labels.has(p)) labels.set(p, assignmentLabels(p))
        return labels.get(p)!(id)
      }
      return inboxRows(set, filter === 'Resolved')
        .filter(({ project, issue }) => matchesAgent(project, issue.worker))
        .map(({ project: p, issue: i, impact }) => ({
          p,
          i,
          impact,
          plan: proposals.get(p)?.(i),
          record: decisionRecord(p, i, query),
          peer: peerQuestion(p, i),
          cue: guidance(p, i),
        }))
        .map((row) => ({ ...row, work: assignment(row.p, row.peer?.task?.id) }))
        .filter(({ i, p, plan, record, peer, work }) =>
          peer
            ? matches(i.title, p.name, i.kind, peer.author, peer.to, work?.label, work?.mission)
            : matches(i.title, record.source, p.name, label(p, i.worker), plan?.source),
        )
        .map(({ i, p, plan, impact, record, cue, peer, work }) => (
          <button
            key={JSON.stringify([p.id, i.id])}
            className="record decision-row"
            onClick={() => go(plan?.panel ?? { kind: 'issue', id: i.id }, p)}
          >
            <Face p={p} id={i.worker} size={36} />
            <div className="grow">
              <small>
                {p.name} ·{' '}
                {peer !== undefined ? (
                  'Peer question'
                ) : (
                  <>
                    {label(p, i.worker)} ·{' '}
                    {plan && !i.closed
                      ? i.title
                      : (plan?.state ?? (isMoveBrief(i) ? 'shared guidance changed' : i.kind))}
                  </>
                )}
              </small>
              <strong title={plan?.title}>{plan?.title ?? i.title}</strong>
              {cue && <small className="guidance">{cue}</small>}
              {peer === null ? (
                <span>Question details unavailable</span>
              ) : peer ? (
                <>
                  <span style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                    <bdi>{peer.author}</bdi> asked <bdi>{peer.to}</bdi>
                  </span>
                  {work?.mission && <small title={work.mission}>Mission · {work.mission}</small>}
                  {work && <small title={work.label}>Task · {work.label}</small>}
                </>
              ) : (
                <span title={plan?.context || record.context}>
                  {plan?.context || record.context || i.closed || i.reason}
                </span>
              )}
              {!i.closed && record.context && i.reason && <small>{i.reason}</small>}
              {record.match && (
                <small style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{record.match}</small>
              )}
              {!!impact.length && (
                <small
                  className="blocks"
                  title={impact.map((t) => label(p, t.worker) + ' · ' + t.title).join('\n')}
                >
                  {downstreamSummary(p, impact)}
                </small>
              )}
            </div>
            <time>{elapsed(i.at)}</time>
            <ChevronRight size={17} />
          </button>
        ))
    }
    const projection = { query, filter, matchesAgent, selectedRuns }
    if (page === 'tasks') {
      const { rows, reviews } = taskResults(set, projection)
      const items = rows.map((row) => (
        <TaskItem key={JSON.stringify([row.p.id, row.t.id])} {...row} go={go} />
      ))
      if (reviews.length)
        items.push(
          <section key="reviews" className="task-reviews" aria-label="Prerequisite reviews">
            <div className="task-reviews-head">
              <strong>Prerequisite reviews</strong>
              <small>
                {!rows.length && 'No matching tasks need a direct response. '}
                These requests come from outside the selected missions.
              </small>
            </div>
            {reviews.map(({ p, key, prerequisite, issue, action, affected }) => (
              <button key={key} className="record" onClick={() => go(action.panel, p)}>
                <div className="grow">
                  <small>
                    {p.name} · {label(p, issue.worker)} · {action.label}
                  </small>
                  <strong>{issue.title}</strong>
                  <small>
                    {prerequisite.title} ·{' '}
                    {affected.size === 1
                      ? 'Blocks ' + [...affected][0].title
                      : 'Blocks ' + affected.size + ' matching tasks'}
                  </small>
                </div>
                <ChevronRight size={16} />
              </button>
            ))}
          </section>,
        )
      return items
    }
    if (page === 'messages') {
      // The filter's display copies may include checkout paths. Use the
      // same project ID cue as Overview, even with one project selected.
      const { tags } = project
      const labels = new Map<string, { name: string; tag: string }>()
      for (const { id, name } of projects) {
        const tag = tags.get(id)
        if (tag) labels.set(id, { name, tag })
      }
      const valid = new Set(uniqueById(projects).map((project) => project.id))
      const matchesStar = (p: Project, m: Project['messages'][number]) =>
        valid.has(p.id) && stars.matches(p, m)
      return messageRows(set, { ...projection, matchesStar }, peers).map((row) => (
        <MessageItem
          key={JSON.stringify([row.p.id, row.m.id])}
          {...row}
          starred={matchesStar(row.p, row.m)}
          identity={labels.get(row.p.id)}
          go={go}
        />
      ))
    }
    if (!activity) return []
    const rows = activityRows(set, projection, history, activity)
    return rows.length
      ? [
          <ActivityResults
            labels={activity}
            key="activity"
            scope={JSON.stringify(filters)}
            rows={rows}
            go={go}
          />,
        ]
      : []
  }
  function empty() {
    if (roster?.control && rosterStatus)
      return (
        <>
          <div role="status">No agents match this status{query.trim() && ' and search'}.</div>
          <button
            className="link clear-roster"
            onClick={() => {
              setRosterStatus('')
              statusMenu.current?.focus()
            }}
          >
            Clear status filter
          </button>
        </>
      )
    if (page === 'inbox' && !unavailable) return emptyInbox(projects, filters)
    const otherProjects = !!selectedRuns?.size && !set.some((p) => selectedRuns.has(p.id))
    const showProjects = !!unavailable || otherProjects
    if (!showProjects && selectedRuns?.size !== 0) {
      if (page === 'messages' && filter === 'Starred' && !query && !selectedRuns && !agent.agent)
        return 'No starred messages here. Open a receipt and choose the star to save it in this browser.'
      return query || selectedRuns ? 'No matches found.' : 'Nothing here yet.'
    }
    return (
      <>
        <div className="project-filter-message" role={page === 'inbox' ? undefined : 'status'}>
          {unavailable ||
            (otherProjects
              ? 'No selected missions match ' + project.subject + '.'
              : 'No work could be matched to the selected missions.')}
          {showProjects && agent.agent && ' Showing all projects also clears the agent filter.'}
        </div>
        <div className="run-recovery">
          {showProjects && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                chooseProject('all')
                projectMenu.current?.focus()
              }}
            >
              Show all projects
            </button>
          )}
          {!unavailable && (
            <button type="button" className="btn" onClick={() => setRuns([])}>
              Clear mission filter
            </button>
          )}
        </div>
      </>
    )
  }
  const rows = page === 'overview' ? [] : content()
  return (
    <section className="work">
      <div className="work-inner">
        {page === 'overview' ? (
          <PanelBoundary close={() => nav('office')}>
            <Overview
              snapshot={snapshot}
              projects={projects}
              go={go}
              nav={nav}
              capacity={capacity}
              act={act}
            />
          </PanelBoundary>
        ) : (
          <>
            {page === 'inbox' && (
              <InboxAttention projects={projects} members={project.members} due={due} go={go} />
            )}
            <div className="inline list-controls">
              <div className="seg">
                {options.map((f) => (
                  <button
                    key={f}
                    aria-pressed={f === filter}
                    aria-label={f === 'Starred' ? f : undefined}
                    title={f === 'Starred' ? 'Starred messages' : undefined}
                    className={f === filter ? 'chosen' : ''}
                    onClick={() => {
                      setFilter(f)
                      if (page === 'list') setRosterStatus('')
                    }}
                  >
                    {f === 'Starred' ? (
                      <span className="message-star-filter">
                        <Star size={14} aria-hidden fill={f === filter ? 'currentColor' : 'none'} />
                        <span>{f}</span>
                      </span>
                    ) : (
                      f
                    )}
                  </button>
                ))}
              </div>
              {roster?.control}
              {page !== 'list' && project.control}
              {page !== 'list' && agentPicker}
              {canFilterRuns && <RunPicker projects={project.catalog} value={runs} onChange={setRuns} />}
              <div className={page === 'list' ? 'search worker-search' : 'search'}>
                <Search size={15} />
                <input
                  type="search"
                  value={query}
                  aria-label={
                    threadAccount
                      ? 'Search agents by name, role, account, goal, or wait reason'
                      : page === 'list'
                        ? 'Search agents by name, role, goal, or wait reason'
                        : undefined
                  }
                  placeholder={page === 'list' ? 'Search agents or waits' : 'Search'}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              {page !== 'list' && <SavedViews page={page} ui={ui} apply={apply} current={filters} />}
            </div>
            {first ||
              ((!showScheduled || rows.length > 0) && (
                <div className="records">
                  {rows.length ? (
                    rows
                  ) : (
                    <div className="blank" role={page === 'inbox' ? 'status' : undefined}>
                      {empty()}
                    </div>
                  )}
                </div>
              ))}
            {showScheduled && <ScheduledInbox projects={project.members} go={go} due={due} query={query} />}
            {page === 'list' && !first && (
              <button className="btn add-under" onClick={() => go({ kind: 'worker' })}>
                <UserRoundPlus size={16} />
                Add agent
              </button>
            )}
          </>
        )}
      </div>
    </section>
  )
}
