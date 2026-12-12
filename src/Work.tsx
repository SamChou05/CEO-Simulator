import { useState, useEffect } from 'react'
import { arrange, type SavedView, type WorkspacePrefs, type ViewFilters } from './preferences'
import { SavedViews } from './SavedViews'
import { attentionSignals } from './attention/signals.mjs'
import {
  BookOpen,
  ArrowUpRight,
  ArrowRight,
  ChevronRight,
  Search,
  GitBranch,
  CornerDownRight,
  Crown,
  UserRoundPlus,
  Folder,
  Check,
  CheckCheck,
  Activity,
  MessagesSquare,
  Bell,
  BellRing,
} from 'lucide-react'
import { Avatar } from './Avatar'
import { Pill } from './Office'
import { by, assignment, label, elapsed, status, live, destination } from './model'
import type { Panel, Project, Task, Issue, Message, Log, Worker } from './types'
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
export function Face({ p, id, size = 28 }: { p: Project; id?: string; size?: number }) {
  const w = by(p, id)
  return w ? (
    <Avatar skin={w.skin} size={size} />
  ) : (
    <span style={{ width: size }} className="user-badge">
      {id ? '?' : 'Y'}
    </span>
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
          Review <ArrowRight size={14} />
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
function EventRow({ p, e, go, full = false }: { p: Project; e: Log; go: Go; full?: boolean }) {
  return (
    <button className="event-row" onClick={() => go(destination(p, e), p)}>
      <Face p={p} id={e.worker} size={25} />
      <div>
        <div className="inline">
          <strong>{label(p, e.worker)}</strong>
          {full && <small>{p.name}</small>}
          <time title={new Date(e.at).toLocaleString()}>{elapsed(e.at)}</time>
        </div>
        <span>{e.text}</span>
        {e.detail && <code title={e.detail}>{e.detail}</code>}
      </div>
    </button>
  )
}
export function Feed({ p, go, nav }: { p: Project; go: Go; nav: Nav }) {
  const alerts = p.issues.filter((i) => !i.closed)
  return (
    <aside className="feed">
      {!!alerts.length && (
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
          <Attention p={p} i={alerts[0]} go={go} />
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
  const reasons = t.deps.flatMap((key) => {
    const d = p.tasks.find((x) => x.id === key)
    return d && d.status !== 'completed'
      ? [label(p, d.worker) + ' · ' + d.title + (d.status === 'cancelled' ? ' (cancelled)' : '')]
      : []
  })
  for (const m of p.messages)
    if (m.task === t.id && !m.dismissed && m.kind === 'question' && m.state !== 'acted')
      reasons.push(label(p, m.to) + ' · ' + m.text)
  const blocker = p.issues.find((i) => !i.closed && i.task === t.id)
  return blocker ? blocker.title : reasons.length ? 'Waiting for ' + reasons.join(', ') : ''
}
function TaskItem({ p, t, go }: { p: Project; t: Task; go: Go }) {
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
        <small>
          {why ||
            [
              p.name,
              children.length
                ? children.filter((v) => v.status === 'completed').length +
                  ' of ' +
                  children.filter((v) => v.status !== 'cancelled').length +
                  ' subtasks complete'
                : t.files,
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
function MessageItem({ p, m, go }: { p: Project; m: Message; go: Go }) {
  return (
    <button className="record" onClick={() => go({ kind: 'message', id: m.id }, p)}>
      <Face p={p} id={m.from} size={34} />
      <div className="grow">
        <strong className="inline">
          {label(p, m.from)}
          <ArrowRight size={14} />
          {label(p, m.to)}
          <small>
            {p.name} · {m.kind}
          </small>
        </strong>
        <span>{m.text}</span>
      </div>
      <div className={'receipt ' + m.state}>
        {m.state === 'sent' ? <Check size={15} /> : <CheckCheck size={16} />}
        {m.dismissed
          ? 'Closed'
          : m.failed
            ? 'Review'
            : m.state === 'acted'
              ? 'Acted on'
              : m.state === 'sent'
                ? 'Sent'
                : 'Received'}
      </div>
      <time>{elapsed(m.at)}</time>
    </button>
  )
}
function ThreadItem({ p, w, go }: { p: Project; w: Worker; go: Go }) {
  const t = assignment(p, w)
  const why = t && waitingOn(p, t)
  return (
    <div className="record thread-item">
      <button className="inline" onClick={() => go({ kind: 'thread', id: w.id }, p)}>
        <Avatar skin={w.skin} size={38} />
        <div>
          <strong>
            {w.name} {w.lead && <Crown size={13} />}
          </strong>
          <small>{w.role}</small>
        </div>
      </button>
      <button
        className="grow"
        onClick={() =>
          go(
            w.archived
              ? { kind: 'thread', id: w.id }
              : t
                ? { kind: 'task', id: t.id }
                : { kind: 'task', worker: w.id },
            p,
          )
        }
      >
        <strong>{w.archived ? 'Archived thread' : t?.title || '+ Assign a task'}</strong>
        <small>{why || t?.files || p.name}</small>
      </button>
      <Pill value={status(p, w)} />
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
function Overview({ projects, go, nav }: { projects: Project[]; go: Go; nav: Nav }) {
  const [cutoff, setCutoff] = useState(() => Number(localStorage.getItem('relay:read') || 0))
  const updates = projects
    .flatMap((p) =>
      p.events
        .filter(
          (e) =>
            e.at > cutoff &&
            ['decision', 'handoff', 'issue', 'warning', 'note', 'task', 'question'].includes(e.kind),
        )
        .map((e) => ({ p, e })),
    )
    .sort((a, b) => b.e.at - a.e.at)
  return (
    <>
      {projects.map((p) => {
        const active = p.workers.filter((w) => !w.archived)
        const issues = p.issues.filter((i) => !i.closed)
        const tasks = p.tasks.filter(live)
        return (
          <div className="project-summary" key={p.id}>
            <div className="inline">
              <button className="inline" onClick={() => nav('office', p)}>
                <Folder size={18} />
                <strong>{p.name}</strong>
                <ChevronRight size={16} />
              </button>
              <small>
                <GitBranch size={13} />
                {p.branch}
              </small>
              <button className="icon-btn" title="Project brief" onClick={() => go({ kind: 'brief' }, p)}>
                <BookOpen size={17} />
              </button>
            </div>
            <div className="metrics">
              <button onClick={() => nav('list', p)}>{active.length} agents</button>
              <span>{tasks.filter((t) => t.status === 'working').length} working</span>
              <span>{tasks.filter((t) => t.status === 'waiting').length} waiting</span>
              <button onClick={() => nav('inbox')}>{issues.length} need you</button>
            </div>
            {issues.map((i) => (
              <button key={i.id} className="mini-decision" onClick={() => go({ kind: 'issue', id: i.id }, p)}>
                <Bell size={15} />
                {i.title}
                <ArrowRight size={15} />
              </button>
            ))}
          </div>
        )
      })}
      <div className="inline section-title">
        <h3>Since your last review</h3>
        <button
          className="link"
          disabled={!updates.length}
          onClick={() => {
            const at = Date.now()
            localStorage.setItem('relay:read', String(at))
            setCutoff(at)
          }}
        >
          Mark reviewed
        </button>
      </div>
      <div className="records">
        {updates.length ? (
          updates.map(({ e, p }) => <EventRow key={e.id} p={p} e={e} go={go} full />)
        ) : (
          <div className="blank">You’re up to date.</div>
        )}
      </div>
    </>
  )
}
export function Work({
  ui,
  requested,
  page,
  p,
  projects,
  go,
  nav,
  history,
}: {
  ui: WorkspacePrefs
  requested?: SavedView
  page: Page
  p: Project
  projects: Project[]
  go: Go
  nav: Nav
  history: Record<string, Log[]>
}) {
  const [agent, setAgent] = useState('')
  const [query, setQuery] = useState('')
  const [selection, setSelection] = useState(page === 'list' ? p.id : 'all')
  const [filter, setFilter] = useState(page === 'inbox' ? 'Open' : page === 'list' ? 'Active' : 'All')
  const set = selection === 'all' ? projects : projects.filter((x) => x.id === selection)
  const filters = { query, selection, filter, agent }
  function apply(view: ViewFilters) {
    setSelection(view.selection)
    setFilter(view.filter)
    setAgent(view.agent)
    setQuery(view.query)
  }
  useEffect(() => {
    if (requested?.page === page) apply(requested)
  }, [requested, page])
  const matchesAgent = (...ids: (string | undefined)[]) => !agent || ids.includes(agent)
  const choices = set.flatMap((project) =>
    project.workers.map((w) => ({
      id: w.id,
      label: (set.length > 1 ? project.name + ' · ' : '') + w.name + (w.archived ? ' · Archived' : ''),
    })),
  )
  const matches = (...terms: (string | undefined)[]) =>
    !query.trim() || terms.join(' ').toLowerCase().includes(query.toLowerCase().trim())
  const options =
    page === 'inbox'
      ? ['Open', 'Resolved']
      : page === 'messages'
        ? ['All', 'Questions', 'Handoffs', 'Awaiting action']
        : page === 'tasks'
          ? ['All', 'Open', 'Queued', 'Waiting', 'Blocked', 'Completed']
          : page === 'list'
            ? ['Active', 'Archived']
            : ['All', 'Work', 'Communication', 'Decisions']
  const content = () => {
    if (page === 'list')
      return (filter === 'Archived' ? p.workers : arrange(p, ui.prefs))
        .filter(
          (w) => !!w.archived === (filter === 'Archived') && matches(w.name, w.role, assignment(p, w)?.title),
        )
        .map((w) => <ThreadItem key={w.id} w={w} p={p} go={go} />)
    if (page === 'inbox')
      return set
        .flatMap((p) => p.issues.map((i) => ({ i, p, deps: impact(p, i.task) })))
        .filter(
          ({ i, p }) =>
            matchesAgent(i.worker) &&
            !!i.closed === (filter === 'Resolved') &&
            matches(i.title, i.reason, label(p, i.worker)),
        )
        .sort((a, b) => b.deps.length - a.deps.length || b.i.at - a.i.at)
        .map(({ i, p, deps }) => (
          <button
            key={i.id}
            className="record decision-row"
            onClick={() => go({ kind: 'issue', id: i.id }, p)}
          >
            <Face p={p} id={i.worker} size={36} />
            <div className="grow">
              <small>
                {p.name} · {label(p, i.worker)} · {i.kind}
              </small>
              <strong>{i.title}</strong>
              <span>{i.closed || i.reason}</span>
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
        const roots = p.tasks.filter((t) => !t.parent || !p.tasks.find((x) => x.id === t.parent))
        const sorted = roots
          .sort((a, b) => Number(live(b)) - Number(live(a)) || b.at - a.at)
          .flatMap((t) => [t, ...p.tasks.filter((x) => x.parent === t.id)])
        return [...sorted, ...p.tasks.filter((x) => !sorted.includes(x))]
          .filter(
            (t) =>
              matchesAgent(t.worker) &&
              (filter === 'All' || (filter === 'Open' ? live(t) : t.status === filter.toLowerCase())) &&
              matches(t.title, t.files, t.context, t.expected, label(p, t.worker)),
          )
          .map((t) => <TaskItem key={t.id} t={t} p={p} go={go} />)
      })
    if (page === 'messages')
      return set
        .flatMap((p) => p.messages.map((m) => ({ p, m })))
        .filter(
          ({ p, m }) =>
            matchesAgent(m.to, m.from) &&
            matches(label(p, m.from), label(p, m.to), m.text, m.files, m.remaining, m.result) &&
            (filter === 'All' ||
              (filter === 'Awaiting action'
                ? m.state !== 'acted' && !m.dismissed
                : m.kind + 's' === filter.toLowerCase())),
        )
        .sort((a, b) => b.m.at - a.m.at)
        .map(({ p, m }) => <MessageItem key={m.id} p={p} m={m} go={go} />)
    return set
      .flatMap((p) =>
        Array.from(new Map([...p.events, ...(history[p.id] || [])].map((e) => [e.id, e])).values()).map(
          (e) => ({ p, e }),
        ),
      )
      .filter(
        ({ p, e }) =>
          matchesAgent(e.worker) &&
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
      .map(({ p, e }) => <EventRow key={e.id} p={p} e={e} go={go} full />)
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
                  <button key={f} className={f === filter ? 'chosen' : ''} onClick={() => setFilter(f)}>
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
                    setAgent('')
                  }}
                >
                  <option value="all">All projects</option>
                  {projects.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </select>
              )}
              {page !== 'list' && (
                <select aria-label="Filter by agent" value={agent} onChange={(e) => setAgent(e.target.value)}>
                  <option value="">All agents</option>
                  {agent && !choices.some((a) => a.id === agent) && (
                    <option value={agent}>Missing agent</option>
                  )}
                  {choices.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
                </select>
              )}
              <div className="search">
                <Search size={15} />
                <input
                  type="search"
                  value={query}
                  placeholder="Search"
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              {page !== 'list' && <SavedViews page={page} ui={ui} apply={apply} current={filters} />}
            </div>
            <div className="records">
              {rows.length ? (
                rows
              ) : (
                <div className="blank">
                  {query
                    ? 'No matches found.'
                    : page === 'inbox' && filter === 'Open'
                      ? 'No open decisions.'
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
