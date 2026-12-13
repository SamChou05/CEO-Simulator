import { unique } from '../records'
import { projectTags } from '../projectLabels'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlarmClock,
  BellRing,
  CheckCheck,
  ChevronRight,
  History,
  Moon,
  ShieldQuestion,
  X,
} from 'lucide-react'
import { Avatar } from '../Avatar'
import { useLocalText } from '../localDrafts'
import { assignment, priorityIssue, status, statuses } from '../model'
import type { DetailProps, Project } from '../types'
import { catchUp, type Change } from './catchup.mjs'
import { allUpdates, filterUpdates, reportDirectory } from './catchupFilter'
import { categories, ReportFilters } from './ReportFilters'
import { decisionGroups, nextDecision, type DecisionGroup } from './decisions.mjs'
import { Age, permission, projectLabel, Review, stamp, type Jump } from './Review'
import { ProjectSnooze, useProjectSnoozes, type ProjectSnoozes } from './ProjectSnooze'
import { useGroupReports, type GroupReport } from './groupReports'
import { PreviousAnswer, SharedAnswer, type ActFor } from './SharedAnswer'
import { attentionScope, threadKey, visitTime } from './signals.mjs'
import { useAttention, type AttentionState } from './useAttention'
import './attention.css'

function emptyReport(unavailable: string, filtering: boolean, earlier: boolean) {
  if (unavailable === 'Project unavailable') return 'Choose another project or clear filters.'
  if (unavailable === 'Agent archived')
    return 'Choose All agents to include available history for archived agents.'
  if (unavailable) return 'Choose another agent or clear filters.'
  if (earlier)
    return filtering
      ? 'Clear filters or choose All recent to include earlier updates.'
      : 'Choose All recent to see earlier updates.'
  return filtering
    ? 'Try a different search or clear filters.'
    : 'New results, decisions and messages will appear here.'
}

function Report({
  projects,
  rows,
  since,
  jump,
  snooze,
  manage,
}: {
  projects: Project[]
  rows: Change[]
  since: number
  jump: Jump
  snooze: ProjectSnoozes
  manage: (project: Project) => void
}) {
  const [recent, setRecent] = useState(false)
  const [filters, setFilters] = useState(allUpdates)
  const scroll = useRef<HTMLDivElement>(null)
  const directory = useMemo(() => reportDirectory(projects), [projects])
  const { matching, unavailable, target, scope, filtering } = filterUpdates(
    rows,
    recent ? 0 : since,
    filters,
    directory,
  )
  const [limit, setLimit] = useState(20)
  const [revealed, setRevealed] = useState<string>()
  const hiddenProjects = new Set<string>()
  const visible = !snooze.active.length
    ? matching
    : matching.filter((row) => {
        if (!snooze.hidden(row)) return true
        hiddenProjects.add(row.project.id)
        return false
      })
  const hidden = matching.length - visible.length
  // A search can isolate one project's timer without a project selection.
  const active = snooze.active.filter((p) => {
    if (unavailable) return false
    if (target) return p.id === target
    return !filtering || hiddenProjects.has(p.id)
  })
  const revealKey = filtering
    ? JSON.stringify([snooze.revision, ...active.map((p) => p.id)])
    : snooze.revision
  const include = revealed === revealKey
  const filtered = include ? matching : visible
  function change(next: Partial<typeof allUpdates>) {
    setFilters({ ...filters, ...next })
    setLimit(20)
    setRevealed(undefined)
    if (scroll.current) scroll.current.scrollTop = 0
  }
  useEffect(() => {
    if (unavailable) {
      setLimit(20)
      setRevealed(undefined)
    }
  }, [unavailable])
  return (
    <div className={'ac-scroll' + (filters.query.trim() ? ' ac-searching' : '')} ref={scroll}>
      <ReportFilters
        directory={directory}
        filters={filters}
        change={change}
        since={since}
        recent={recent}
        toggle={() => {
          setRecent(!recent)
          change({})
        }}
        count={filtering ? matching.length : undefined}
      />
      {!!active.length && (
        <div className="ac-line ac-snooze-status">
          <span className="ac-muted ac-grow">
            {active.length === 1
              ? (directory.labels.get(active[0].id) ?? snooze.label(active[0])) +
                ' · Progress snoozed until ' +
                stamp(snooze.until(active[0])!)
              : active.length + ' projects snoozed · Next expiry ' + stamp(snooze.until(active[0])!)}
          </span>
          {hidden > 0 && (
            <button
              type="button"
              className="ac-text"
              aria-pressed={include}
              onClick={() => setRevealed(include ? undefined : revealKey)}
            >
              {include ? 'Hide again' : 'Show ' + hidden + ' snoozed'}
            </button>
          )}
          <button type="button" className="ac-text" onClick={() => manage(active[0])}>
            Manage snoozes
          </button>
        </div>
      )}
      {filtered.slice(0, limit).map((row) => {
        const [label, Icon] = categories[row.kind]
        return (
          <button className="ac-report ac-line" key={row.key} onClick={() => jump(row.project, row.panel)}>
            <span className="ac-symbol" data-kind={row.kind}>
              <Icon size={17} />
            </span>
            <span className="ac-grow">
              <span className="ac-line ac-meta">
                <span>{label}</span>
                <span className="ac-origin">{directory.origin(row)}</span>
                <Age at={row.at} />
              </span>
              <strong className="ac-clamp">{row.title}</strong>
              {row.detail && <span className="ac-clamp ac-muted">{row.detail}</span>}
            </span>
            <ChevronRight size={16} />
          </button>
        )
      })}
      {filtered.length > limit && (
        <button className="btn ac-more" onClick={() => setLimit(limit + 20)}>
          Show {Math.min(20, filtered.length - limit)} more
        </button>
      )}
      {!filtered.length && hidden > 0 && (
        <div className="ac-empty">
          <Moon size={23} />
          <h3>Routine updates are snoozed</h3>
          <p>Show snoozed updates above without changing any timers.</p>
        </div>
      )}
      {!matching.length && (
        <div className="ac-empty">
          <History size={23} />
          <h3>{unavailable || (filtering ? 'No matching updates' : 'You’re caught up')}</h3>
          {scope && <small>{scope}</small>}
          <p>{emptyReport(unavailable, filtering, !!since && !recent)}</p>
        </div>
      )}
    </div>
  )
}

function Threads({
  projects,
  focus,
  jump,
  initial,
  snooze,
}: {
  projects: Project[]
  focus: AttentionState
  jump: Jump
  initial: Project
  snooze: ProjectSnoozes
}) {
  const [minutes, setMinutes] = useState(60)
  const rows = projects
    .flatMap((p) =>
      p.workers
        .filter((w) => !w.archived)
        .map((w) => {
          const key = threadKey(p, w.id)
          return { p, w, key, quiet: focus.quiet.get(key), reason: focus.reason(p, w) }
        }),
    )
    .sort(
      (a, b) =>
        Number(!!b.quiet) - Number(!!a.quiet) ||
        (a.quiet?.until ?? Infinity) - (b.quiet?.until ?? Infinity) ||
        a.p.name.localeCompare(b.p.name) ||
        a.w.name.localeCompare(b.w.name),
    )
  return (
    <div className="ac-scroll">
      <div className="ac-toolbar ac-line">
        <div className="ac-grow">
          <strong>{focus.quiet.size ? focus.quiet.size + ' snoozed or settled' : 'Manage threads'}</strong>
          <p className="ac-muted">
            Settle a thread until the next reply, assignment or alert. Snooze adds a timer. Work continues.
          </p>
        </div>
        <label className="ac-line ac-muted">
          Snooze for
          <select
            aria-label="Snooze for"
            value={minutes}
            onChange={(e) => setMinutes(Number(e.target.value))}
          >
            <option value={15}>15 minutes</option>
            <option value={60}>1 hour</option>
            <option value={240}>4 hours</option>
            <option value={1440}>24 hours</option>
          </select>
        </label>
      </div>
      <ProjectSnooze projects={projects} initial={initial} minutes={minutes} snooze={snooze} />
      {rows.map(({ p, w, key, quiet, reason }) => {
        const task = assignment(p, w)
        const state = quiet
          ? quiet.until
            ? 'Snoozed until ' + stamp(quiet.until)
            : 'Settled'
          : reason || statuses[status(p, w)]
        return (
          <div className="ac-thread ac-line" key={key}>
            <button className="ac-grow ac-line" onClick={() => jump(p, { kind: 'thread', id: w.id })}>
              <Avatar skin={w.skin} size={30} />
              <span className="ac-grow">
                <span className="ac-line">
                  <strong className="ac-clip">{w.name}</strong>
                  <small className="ac-clip">{projectLabel(p)}</small>
                </span>
                <span className="ac-clip ac-muted">{task?.title || w.role}</span>
              </span>
            </button>
            <span className="ac-state" data-required={!!reason} data-quiet={!!quiet}>
              {state}
            </span>
            {quiet ? (
              <button className="btn" aria-label={'Wake ' + w.name} onClick={() => focus.wake(p, w)}>
                <BellRing size={14} />
                Wake
              </button>
            ) : reason ? (
              <button
                className="btn"
                onClick={() => {
                  const issue = priorityIssue(p.issues.filter((i) => i.worker === w.id))
                  const urgent = focus.urgent.find((u) => u.project.id === p.id && u.worker === w.id)
                  jump(p, issue ? { kind: 'issue', id: issue.id } : urgent?.panel)
                }}
              >
                Review
                <ChevronRight size={14} />
              </button>
            ) : (
              <div className="ac-line ac-controls">
                <button
                  className="btn"
                  aria-label={'Snooze ' + w.name}
                  onClick={() => focus.snooze(p, w, minutes)}
                >
                  <AlarmClock size={14} />
                  Snooze
                </button>
                <button className="btn" aria-label={'Settle ' + w.name} onClick={() => focus.settle(p, w)}>
                  <CheckCheck size={14} />
                  Settle
                </button>
              </div>
            )}
          </div>
        )
      })}
      {!rows.length && (
        <div className="ac-empty">
          <Moon size={23} />
          <h3>No active threads</h3>
        </div>
      )}
    </div>
  )
}

type Props = DetailProps & { jump: Jump; actFor?: ActFor }
type View = 'review' | 'catchup' | 'threads'

export default function Attention(props: Props) {
  const all = props.snapshot?.projects ?? [props.p]
  const focus = useAttention(all)
  const { projects, visitKey, quiet, urgent } = attentionScope(all, props.p, focus)
  // Switching between demo and live must discard the old review, its selected
  // recipients and its frozen catch-up date, even in a reused modal.
  return (
    <Inbox
      key={visitKey}
      {...props}
      projects={projects}
      visitKey={visitKey}
      focus={{ ...focus, quiet, urgent }}
    />
  )
}

type InboxProps = Props & { projects: Project[]; focus: AttentionState; visitKey: string }

function Inbox({ p, projects, visitKey, focus, panel, close, jump, actFor }: InboxProps) {
  const snooze = useProjectSnoozes(projects, focus)
  const threadsTab = useRef<HTMLButtonElement>(null)
  const [manageProject, setManageProject] = useState<string>()
  const tags = useMemo(() => projectTags(projects), [projects])
  const groups = useMemo(() => decisionGroups(projects), [projects])
  const permissions = groups.filter(permission)
  const needs = groups.reduce((n, group) => n + group.issues.length, focus.urgent.length)
  const [view, setView] = useState<View>(() =>
    panel.tab === 'threads' || panel.tab === 'catchup' ? panel.tab : needs ? 'review' : 'catchup',
  )
  const [selected, select] = useState('')
  // Keep the original recipients available even when the coordinator publishes
  // updated issues before the resolveGroup request returns.
  const [batch, setBatch] = useState<DecisionGroup>()
  const source = !p.demo ? unique(projects, p.id) : undefined
  const reportProject = source?.cwd === p.cwd ? source : undefined
  const reports = useGroupReports(reportProject)
  const [previous, setPrevious] = useState<GroupReport>()
  const restored =
    previous && reportProject && previous.project === reportProject.id && previous.cwd === reportProject.cwd
      ? previous
      : undefined
  useEffect(() => {
    if (previous && !restored) setPrevious(undefined)
  }, [previous, restored])
  const visit = useLocalText(visitKey)
  const [since] = useState(() => visitTime(visit.text, Date.now()))
  const visited = useRef(false)
  // Opening a decision or managing a thread doesn't consume the catch-up.
  // Freeze this visit's baseline so incoming updates never clear the report.
  useEffect(() => {
    if (view === 'catchup' && projects.length && !visited.current) {
      visited.current = true
      visit.setText(String(Date.now()))
    }
  }, [view, visit, projects.length])
  const changes = useMemo(() => catchUp(projects), [projects])
  const rows = changes.filter(
    (row) =>
      row.kind === 'risk' ||
      row.kind === 'decision' ||
      !row.worker ||
      !focus.quiet.has(threadKey(row.project, row.worker)),
  )
  const updates = rows.filter((r) => r.at > since).length
  const views = [
    ['review', 'Needs you', needs],
    ['catchup', 'Catch up', updates],
    ['threads', 'Threads', focus.quiet.size],
  ] as const
  const scope = p.demo
    ? projectLabel(p)
    : projects.length + (projects.length === 1 ? ' repository' : ' repositories')
  return (
    <div className="attention-center">
      <div className="ac-heading ac-line">
        <BellRing size={19} />
        <h2>Attention</h2>
        <small className="ac-clip" title={scope}>
          {scope}
        </small>
        {permissions.length > 0 && (
          <button
            className="ac-line ac-permission"
            onClick={() => {
              const first = nextDecision(permissions)
              jump(first.project, { kind: 'issue', id: first.issues[0].id })
            }}
          >
            <ShieldQuestion size={15} />
            {permissions.length} {permissions.length === 1 ? 'permission' : 'permissions'}
          </button>
        )}
        <button type="button" className="icon-btn" aria-label="Close" onClick={close}>
          <X size={18} />
        </button>
      </div>
      {!batch && !restored && (
        <div className="ac-tabs ac-line" role="group" aria-label="Attention views">
          {views.map(([key, label, count]) => (
            <button
              key={key}
              autoFocus={view === key}
              ref={key === 'threads' ? threadsTab : undefined}
              aria-pressed={view === key}
              className="ac-line"
              onClick={() => {
                setManageProject(undefined)
                setView(key)
              }}
            >
              {label}
              {count > 0 && <span>{count}</span>}
            </button>
          ))}
        </div>
      )}
      {(visit.temporary || focus.temporary || snooze.temporary) && (
        <p className="ac-warning" role="alert">
          Browser storage unavailable. Changes last only in this tab.
        </p>
      )}
      {!batch && !restored && reports.length > 0 && (
        <div className="ac-reports" role="group" aria-label="Shared answer reports">
          {reports.map((report) => (
            <button key={report.id} className="ac-warning ac-line" onClick={() => setPrevious(report)}>
              <span className="ac-grow">
                {report.result.receipt
                  ? 'Unconfirmed answer'
                  : report.result.resolved?.length + ' of ' + report.payload.ids.length + ' answered'}{' '}
                · {projectLabel(p, tags.get(p.id))}
                {reports.length > 1 && ' · #' + report.id}
                <span className="ac-clip">
                  {report.names.join(', ')} · {report.payload.title}
                </span>
              </span>
              Open report <ChevronRight size={14} />
            </button>
          ))}
        </div>
      )}
      {restored && reportProject ? (
        <PreviousAnswer
          project={reportProject}
          tag={tags.get(reportProject.id)}
          report={restored}
          actFor={actFor}
          done={() => setPrevious(undefined)}
        />
      ) : batch ? (
        <SharedAnswer
          original={batch}
          tag={tags.get(batch.project.id)}
          liveProject={unique(projects, batch.project.id)}
          current={groups.find((g) => g.key === batch.key)}
          actFor={actFor}
          done={() => setBatch(undefined)}
          jump={jump}
        />
      ) : view === 'review' ? (
        <Review
          groups={groups}
          tags={tags}
          urgent={focus.urgent}
          jump={jump}
          selected={selected}
          select={select}
          start={
            actFor &&
            ((group) => {
              select(group.key)
              setBatch(group)
            })
          }
        />
      ) : view === 'catchup' ? (
        <Report
          projects={projects}
          rows={rows}
          since={since}
          jump={jump}
          snooze={snooze}
          manage={(project) => {
            setManageProject(project.id)
            threadsTab.current?.focus()
            setView('threads')
          }}
        />
      ) : (
        <Threads
          key={p.id}
          projects={projects}
          focus={focus}
          jump={jump}
          snooze={snooze}
          initial={snooze.active.find((project) => project.id === manageProject) ?? snooze.active[0] ?? p}
        />
      )}
    </div>
  )
}
