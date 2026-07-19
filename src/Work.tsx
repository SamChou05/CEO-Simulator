import { useState, useLayoutEffect } from 'react'
import { arrange, type WorkspacePrefs, type ViewFilters } from './preferences'
import { RunPicker } from './missions/RunPicker'
import { runSelection, type RunRef } from './missions/runSelection'
import { messageTaskIds, missionWork, type MissionScope } from './missions/scope'
import { taskMissionNames } from './missions/taskMissionNames'
import { agentFilter } from './AgentFilter'
import { workGate, gateAction } from './attention/workGate.mjs'
import { SavedViews } from './SavedViews'
import { attentionSignals, isPermission } from './attention/signals.mjs'
import {
  ArrowUpRight,
  ArrowRight,
  ChevronRight,
  Search,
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
} from 'lucide-react'
import { Avatar } from './Avatar'
import { Pill } from './Office'
import { deliveryLabel, deliveryState } from './messageDelivery'
import { useUnreadReplies } from './office/unread'
import { EventRow, Face } from './EventRow'
import { Overview } from './overview/Overview'
import { proposalSearch } from './proposalSearch'
import { matchWorkerGoal, WorkerGoalMatch } from './WorkerGoalMatch'
import { blocksWorker, currentTask, label, elapsed, status, statuses, live, priorityIssue } from './model'
import type { Panel, Project, Task, Issue, Message, Log, Worker } from './types'
import './office/thread-list.css'
export type Page = 'office' | 'inbox' | 'messages' | 'tasks' | 'overview' | 'activity' | 'list'
export const titles = {
  office: 'Office',
  list: 'List',
  inbox: 'Inbox',
  tasks: 'Tasks',
  activity: 'Activity',
  overview: 'Overview',
  messages: 'Messages',
}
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

function impact(p: Project, task?: string) {
  if (!task) return []
  const affected = new Set([task])
  let more = true
  while (more) {
    more = false
    for (const t of p.tasks.filter(live)) {
      if (!affected.has(t.id) && t.deps.some((d) => affected.has(d))) {
        affected.add(t.id)
        more = true
      }
    }
  }
  return p.tasks.filter((t) => t.id !== task && affected.has(t.id))
}
function Attention({ p, i, go }: { p: Project; i: Issue; go: Go }) {
  const deps = impact(p, i.task)
  return (
    <button className="attention-card" onClick={() => go({ kind: 'issue', id: i.id }, p)}>
      <div className="inline">
        <Face p={p} id={i.worker} size={25} />
        <strong>{label(p, i.worker)}</strong>
        <time>{elapsed(i.at)}</time>
      </div>
      <p>{i.title}</p>
      <div className="inline">
        <span className="review">
          {isPermission(i) ? 'Review permission' : 'Review'} <ArrowRight size={14} />
        </span>
        {deps.length > 0 && (
          <small>
            Blocks {deps.length} {deps.length === 1 ? 'task' : 'tasks'}
          </small>
        )}
      </div>
    </button>
  )
}
function InboxAttention({ projects, go }: { projects: Project[]; go: Go }) {
  const { urgent } = attentionSignals(projects, Date.now())
  const tasks = urgent.filter((u) => u.panel.kind === 'task').length
  const messages = urgent.length - tasks
  const alerts = [
    tasks && tasks + (tasks === 1 ? ' task' : ' tasks'),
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
          {alerts
            ? 'Review ' + alerts + ' across the workspace.'
            : 'Review decisions, catch up on activity and manage snoozed threads.'}
        </small>
      </span>
      <ChevronRight size={16} />
    </button>
  )
}
export function Feed({ p, go, nav }: { p: Project; go: Go; nav: Nav }) {
  const alerts = p.issues.filter((i) => !i.closed)
  const first = priorityIssue(alerts)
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
          <Attention p={p} i={first} go={go} />
        </section>
      )}
      <div className="activity-head">
        <h3>
          <Activity size={18} />
          Activity
          <button
            className="icon-btn"
            aria-label="Expand activity"
            title="Expand activity"
            onClick={() => nav('activity')}
          >
            <ArrowUpRight size={17} />
          </button>
        </h3>
      </div>
      <div className="events">
        {p.events.slice(0, 24).map((e) => (
          <EventRow key={e.id} e={e} p={p} go={go} />
        ))}
        {!p.events.length && <div className="blank">New activity will appear here.</div>}
      </div>
      <button className="feed-end" onClick={() => nav('activity')}>
        View all activity <ArrowRight size={14} />
      </button>
    </aside>
  )
}
function waitingOn(p: Project, t: Task) {
  if (!live(t)) return ''
  const gate = workGate(p, t)
  if (gate) {
    const { label, hint } = gateAction(p, gate)
    return gate.direct ? hint : label + ' · ' + hint
  }
  if (t.waitReason) return t.waitReason
  const reasons = t.deps.flatMap((key) => {
    const d = p.tasks.find((x) => x.id === key)
    return d && d.status !== 'completed' && !(d.status === 'cancelled' && d.parent === t.id)
      ? [label(p, d.worker) + ' · ' + d.title + (d.status === 'cancelled' ? ' (cancelled)' : '')]
      : []
  })
  for (const m of p.messages)
    if (m.task === t.id && !m.dismissed && m.kind === 'question' && m.state !== 'acted')
      reasons.push(label(p, m.to) + ' · ' + m.text)
  return reasons.length ? 'Waiting for ' + reasons.join(', ') : ''
}
function TaskItem({ p, t, go, mission }: { p: Project; t: Task; go: Go; mission?: string }) {
  const why = waitingOn(p, t)
  const parent = t.parent && p.tasks.find((v) => v.id === t.parent)
  const children = p.tasks.filter((v) => v.parent === t.id)
  return (
    <button
      className={'record task-item' + (parent ? ' child' : '')}
      onClick={() => go({ kind: 'task', id: t.id }, p)}
    >
      {parent && <CornerDownRight size={15} />}
      <div className="grow">
        <strong>{t.title}</strong>
        {mission && (
          <small title={mission}>
            {p.name} · {mission}
          </small>
        )}
        <small>
          {[
            !mission && p.name,
            why ||
              (children.length
                ? children.filter((v) => v.status === 'completed').length +
                  ' of ' +
                  children.filter((v) => v.status !== 'cancelled').length +
                  ' subtasks complete'
                : t.files),
          ]
            .filter(Boolean)
            .join(' · ')}
        </small>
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
  dismissed: CircleX,
  failed: CircleAlert,
  deferred: Clock3,
  sent: Check,
  received: CheckCheck,
  acted: CheckCheck,
}
function MessageItem({ p, m, go, mission }: { p: Project; m: Message; go: Go; mission?: string }) {
  const state = deliveryState(m)
  const Icon = receiptIcons[state]
  return (
    <button className="record" onClick={() => go({ kind: 'message', id: m.id }, p)}>
      <Face p={p} id={m.from} size={34} />
      <div className="grow">
        <strong className="inline">
          {label(p, m.from)}
          <ArrowRight size={14} />
          {label(p, m.to)}
        </strong>
        <small title={[p.name, mission, m.kind].filter(Boolean).join(' · ')}>
          {p.name} · {mission && mission + ' · '}
          {m.kind}
        </small>
        <span>{m.text}</span>
      </div>
      <div
        className={'receipt ' + state}
        title={
          state === 'deferred'
            ? 'Saved for ' + label(p, m.to) + '’s next assignment. No turn starts automatically.'
            : undefined
        }
      >
        <Icon size={15} />
        {deliveryLabel(m)}
      </div>
      <time>{elapsed(m.at)}</time>
    </button>
  )
}
function threadSummary(p: Project, w: Worker, unread: boolean, query: string, scope?: MissionScope) {
  const t = currentTask(p, w)
  const issue = priorityIssue(p.issues.filter((i) => i.worker === w.id))
  const gate = workGate(p, t)
  const blocker = issue && blocksWorker(issue) ? issue : gate?.direct ? gate.issue : undefined
  const why = blocker?.title || (t && waitingOn(p, t))
  const state = status(p, w)
  const work = scope && missionWork(scope, w, t)
  const prefix = work === 'other' ? 'Other work · ' : work === 'input' ? 'Prerequisite · ' : ''
  const title = prefix + (t?.title || (w.run ? 'Reviewing message' : '+ Assign a task'))
  const reply = unread ? 'New reply unread' : undefined
  const fields = (
    w.archived
      ? [w.name, w.role, 'Archived', reply]
      : [w.name, w.role, title, statuses[state], why, blocker?.kind, reply]
  )
    .join(' ')
    .toLowerCase()
  const direct = fields.includes(query)
  const goal = direct ? undefined : matchWorkerGoal(w, query.split(/\s+/), fields)
  return { w, t, why, title, state, blocker, unread, goal, matches: direct || !!goal }
}
function ThreadItem({ p, entry, go }: { p: Project; entry: ReturnType<typeof threadSummary>; go: Go }) {
  const { w, t, why, title, state, blocker, unread, goal } = entry
  const reply = unread ? 'New reply' : undefined
  const marker = unread && <Mail className="reply-marker" size={13} strokeWidth={2.5} aria-hidden />
  if (w.archived)
    return (
      <div className="record thread-item">
        <button
          className="inline archived-thread"
          aria-label={'Open archived thread · ' + w.name}
          title={reply}
          aria-description={[reply, w.role, goal?.label].filter(Boolean).join(' · ')}
          onClick={() => go({ kind: 'thread', id: w.id }, p)}
        >
          <Avatar skin={w.skin} size={38} />
          <div className="grow">
            <strong>
              {marker}
              {w.name}
            </strong>
            <small>{w.role}</small>
            {goal && <WorkerGoalMatch match={goal} inThread />}
          </div>
          <span className="pill">Archived</span>
          <ChevronRight size={16} />
        </button>
      </div>
    )
  const review =
    blocker && [isPermission(blocker) ? 'Review permission' : 'Review', w.name, blocker.title].join(' · ')
  return (
    <div className="record thread-item">
      <button
        className="inline"
        title={reply}
        aria-description={[statuses[state], reply, title, why, goal?.label].filter(Boolean).join(' · ')}
        onClick={() => go({ kind: 'thread', id: w.id }, p)}
      >
        <Avatar skin={w.skin} size={38} />
        <div>
          <strong>
            {marker}
            {w.name} {w.lead && <Crown size={13} />}
          </strong>
          <small>{w.role}</small>
          {goal && <WorkerGoalMatch match={goal} inThread />}
        </div>
      </button>
      <button
        className="grow"
        aria-label={[title, w.name, why].filter(Boolean).join(' · ')}
        title={[title, why].filter(Boolean).join(' · ')}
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
        <small className={why ? 'thread-reason' : undefined}>{why || t?.files || p.name}</small>
      </button>
      {blocker ? (
        <button
          className="thread-review"
          title={review}
          aria-label={'Needs you · ' + review}
          onClick={() => go({ kind: 'issue', id: blocker.id }, p)}
        >
          <Pill value={state} />
        </button>
      ) : (
        <Pill value={state} />
      )}
      <button
        className="icon-btn"
        title={'Message ' + w.name}
        onClick={() => go({ kind: 'thread', id: w.id }, p)}
      >
        <MessagesSquare size={17} />
      </button>
    </div>
  )
}
export function Work({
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
  ui: WorkspacePrefs
  scope?: MissionScope
  requested?: ViewFilters & { page: Page }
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
  const [selection, setSelection] = useState(page === 'list' ? p.id : 'all')
  const [filter, setFilter] = useState(page === 'inbox' ? 'Open' : page === 'list' ? 'Active' : 'All')
  const set = selection === 'all' ? projects : projects.filter((x) => x.id === selection)
  const canFilterRuns = page === 'tasks' || page === 'messages'
  const [runs, setRuns] = useState<RunRef[]>([])
  const selectedRuns = canFilterRuns ? runSelection(projects, runs) : undefined
  const filters = { query, selection, filter, ...agent, ...(selectedRuns && { runs }) }
  function apply(view: ViewFilters) {
    // A damaged saved filter must stay visibly unavailable until cleared.
    setRuns(view.runs === undefined ? [] : view.runs)
    setSelection(view.selection)
    setFilter(view.filter)
    setAgent({ agent: view.agent, agentProject: view.agentProject })
    setQuery(view.query)
  }
  useLayoutEffect(() => {
    if (requested?.page === page) apply(requested)
  }, [requested, page])
  const { matches: matchesAgent, control: agentPicker } = agentFilter(set, agent, setAgent)
  const matches = (...terms: (string | undefined)[]) =>
    !query.trim() || terms.join(' ').toLowerCase().includes(query.toLowerCase().trim())
  const options =
    page === 'inbox'
      ? ['Open', 'Resolved']
      : page === 'messages'
        ? ['All', 'Questions', 'Handoffs', 'Awaiting action']
        : page === 'tasks'
          ? ['All', 'Open', 'Needs action', 'Queued', 'Waiting', 'Blocked', 'Completed']
          : page === 'list'
            ? ['Active', 'Archived']
            : ['All', 'Work', 'Communication', 'Decisions']
  const content = () => {
    if (page === 'list') {
      const phrase = query.trim().toLowerCase()
      return (filter === 'Archived' ? p.workers : arrange(p, ui.prefs))
        .filter((w) => (!scope || scope.participants.has(w.id)) && !!w.archived === (filter === 'Archived'))
        .map((w) => threadSummary(p, w, unread.has(w.id), phrase, scope))
        .filter((entry) => entry.matches)
        .map((entry) => <ThreadItem key={entry.w.id} entry={entry} p={p} go={go} />)
    }
    if (page === 'inbox')
      return set
        .flatMap((p) => {
          const proposal = proposalSearch(p, query)
          return p.issues
            .filter((i) => matchesAgent(p, i.worker) && !!i.closed === (filter === 'Resolved'))
            .map((i) => ({ p, i, plan: proposal(i) }))
        })
        .filter(({ i, p, plan }) =>
          matches(i.title, i.reason, i.closed, i.kind, p.name, label(p, i.worker), plan?.source),
        )
        .map((row) => ({ ...row, deps: impact(row.p, row.i.task) }))
        .sort(
          (a, b) =>
            Number(!b.i.closed && isPermission(b.i)) - Number(!a.i.closed && isPermission(a.i)) ||
            b.deps.length - a.deps.length ||
            b.i.at - a.i.at,
        )
        .map(({ i, p, plan, deps }) => (
          <button
            key={JSON.stringify([p.id, i.id])}
            className="record decision-row"
            onClick={() => go(plan?.panel ?? { kind: 'issue', id: i.id }, p)}
          >
            <Face p={p} id={i.worker} size={36} />
            <div className="grow">
              <small>
                {p.name} · {label(p, i.worker)} · {plan && !i.closed ? i.title : (plan?.state ?? i.kind)}
              </small>
              <strong title={plan?.title}>{plan?.title ?? i.title}</strong>
              <span title={plan?.context}>{plan?.context || i.closed || i.reason}</span>
              {!i.closed && !!deps.length && (
                <small className="blocks">
                  Blocks {deps.map((t) => label(p, t.worker) + ' · ' + t.title).join(', ')}
                </small>
              )}
            </div>
            <time>{elapsed(i.at)}</time>
            <ChevronRight size={17} />
          </button>
        ))
    if (page === 'tasks')
      return set.flatMap((p) => {
        const selected = selectedRuns?.get(p.id)
        if (selectedRuns && !selected) return []
        const missions = taskMissionNames(p)
        const roots = p.tasks.filter((t) => !t.parent || !p.tasks.find((x) => x.id === t.parent))
        const sorted = roots
          .sort((a, b) => Number(live(b)) - Number(live(a)) || b.at - a.at)
          .flatMap((t) => [t, ...p.tasks.filter((x) => x.parent === t.id)])
        return [...sorted, ...p.tasks.filter((x) => !sorted.includes(x))]
          .filter(
            (t) =>
              (!selected || selected.tasks.has(t.id)) &&
              matchesAgent(p, t.worker) &&
              (filter === 'All' ||
                (filter === 'Open'
                  ? live(t)
                  : filter === 'Needs action'
                    ? workGate(p, t)?.direct
                    : t.status === filter.toLowerCase())) &&
              matches(t.title, t.files, t.context, t.expected, label(p, t.worker), missions.get(t.id)),
          )
          .map((t) => (
            <TaskItem key={JSON.stringify([p.id, t.id])} t={t} p={p} go={go} mission={missions.get(t.id)} />
          ))
      })
    if (page === 'messages')
      return set
        .flatMap((p) => {
          const selected = selectedRuns?.get(p.id)
          if (selectedRuns && !selected) return []
          const names = taskMissionNames(p)
          const sources = names.size ? messageTaskIds(p.messages) : undefined
          return p.messages
            .filter((m) => !selected || selected.messages.has(m.id))
            .map((m) => ({
              p,
              m,
              mission: names.get(sources?.get(m.id) ?? ''),
            }))
        })
        .filter(
          ({ p, m, mission }) =>
            matchesAgent(p, m.to, m.from) &&
            matches(
              label(p, m.from),
              label(p, m.to),
              m.text,
              m.files,
              m.remaining,
              m.result,
              mission,
              deliveryLabel(m),
            ) &&
            (filter === 'All' ||
              (filter === 'Awaiting action'
                ? m.state !== 'acted' && !m.dismissed
                : m.kind + 's' === filter.toLowerCase())),
        )
        .sort((a, b) => b.m.at - a.m.at)
        .map(({ p, m, mission }) => (
          <MessageItem key={JSON.stringify([p.id, m.id])} p={p} m={m} go={go} mission={mission} />
        ))
    return set
      .flatMap((p) =>
        Array.from(new Map([...p.events, ...(history[p.id] || [])].map((e) => [e.id, e])).values()).map(
          (e) => ({ p, e }),
        ),
      )
      .filter(
        ({ p, e }) =>
          matchesAgent(p, e.worker) &&
          matches(label(p, e.worker), e.kind, e.text, e.detail) &&
          (filter === 'All' ||
            (filter === 'Communication'
              ? ['handoff', 'message', 'question']
              : filter === 'Decisions'
                ? ['decision', 'issue']
                : ['task', 'worker', 'command', 'file', 'reply', 'steer']
            ).includes(e.kind)),
      )
      .sort((a, b) => b.e.at - a.e.at)
      .map(({ p, e }) => <EventRow key={JSON.stringify([p.id, e.id])} p={p} e={e} go={go} full />)
  }
  const rows = page === 'overview' ? [] : content()
  return (
    <section className="work">
      <div className="work-inner">
        {page === 'overview' ? (
          <Overview projects={projects} go={go} nav={nav} />
        ) : (
          <>
            {page === 'inbox' && <InboxAttention projects={projects} go={go} />}
            <div className="inline list-controls">
              <div className="seg">
                {options.map((f) => (
                  <button
                    key={f}
                    aria-pressed={f === filter}
                    className={f === filter ? 'chosen' : ''}
                    onClick={() => setFilter(f)}
                  >
                    {f}
                  </button>
                ))}
              </div>
              {page !== 'list' && projects.length > 1 && (
                <select
                  aria-label="Filter by project"
                  value={selection}
                  onChange={(e) => {
                    setSelection(e.target.value)
                    setAgent({ agent: '' })
                  }}
                >
                  <option value="all">All projects</option>
                  {selection !== 'all' && !projects.some((v) => v.id === selection) && (
                    <option value={selection} disabled>
                      Missing project
                    </option>
                  )}
                  {projects.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </select>
              )}
              {page !== 'list' && agentPicker}
              {canFilterRuns && <RunPicker projects={projects} value={runs} onChange={setRuns} />}
              <div className={page === 'list' ? 'search worker-search' : 'search'}>
                <Search size={15} />
                <input
                  type="search"
                  value={query}
                  aria-label={page === 'list' ? 'Search agents by name, role, or goal' : undefined}
                  placeholder={page === 'list' ? 'Name, role, or goal' : 'Search'}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              {page !== 'list' && <SavedViews page={page} ui={ui} apply={apply} current={filters} />}
            </div>
            <div className="records">
              {rows.length ? (
                rows
              ) : (
                <div className="blank" role={page === 'inbox' ? 'status' : undefined}>
                  {page === 'inbox'
                    ? emptyInbox(projects, filters)
                    : query || selectedRuns
                      ? 'No matches found.'
                      : 'Nothing here yet.'}
                </div>
              )}
            </div>
            {page === 'list' && (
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
