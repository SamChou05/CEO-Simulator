import { useId, useState } from 'react'
import {
  BellRing,
  BookOpen,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Folder,
  Gauge,
  GitBranch,
  History,
  Pause,
  Target,
  TriangleAlert,
  Users,
  Waypoints,
} from 'lucide-react'
import { identifier } from '../../server/attempt-evidence.mjs'
import { openPeerIssue } from '../../server/peer-exchange.mjs'
import { questionAuthor } from '../work/peerQuestion'
import { peerLabels } from '../peerLabels'
import { inboxQuestions } from '../inboxQuestions'
import { projectTags } from '../projectLabels'
import { uniqueById } from '../records'
import { assignmentLabels } from '../work/assignmentLabels'
import { Avatar } from '../Avatar'
import { activityLabels } from '../work/activityLabels'
import { fullEventRows } from '../EventRow'
import type { Go, Nav } from '../Work'
import { downstreamLabel } from '../attention/decisions.mjs'
import { visitTime } from '../attention/signals.mjs'
import { by, elapsed } from '../model'
import { ProjectRecap } from '../recap/ProjectRecap'
import type { Action, Issue, Project, Worker, WorkspaceCapacity } from '../types'
import { assignments, capacity, decisionRows, missionProgress, reviewActivity, type Row } from './summary.mjs'
import { cardPeers } from './cardPeers'
import { workSignals } from './waits.mjs'
import { AtAGlance } from './AtAGlance'
import { GitHubChanges } from './githubChanges'
import { DuplicateWork } from './DuplicateWork'
import { ResultHandoffs } from './ResultHandoffs'
import { TurnBudgets } from './TurnBudgets'
import { WorkspaceTurns } from './WorkspaceTurns'
import { workspaceWaiting } from './budgets'
import './overview.css'

type Props = {
  snapshot?: import('./accountWaits.mjs').Connections
  projects: Project[]
  go: Go
  nav: Nav
  capacity?: WorkspaceCapacity
  act?: Action
}

type Peer = { owner: Worker; from: string; to: string; mission?: string; task?: string; note?: string }

// inboxQuestions verifies both endpoints, task ownership and the unique open issue.
// Index once per project, even when many escalations are expanded together.
function peerCues(projects: Project[]) {
  const cues = new Map<Issue, Peer | null>()
  for (const p of uniqueById(projects)) {
    if (!identifier(p.id) || !p.issues.some(openPeerIssue)) continue
    const questions = new Map(Array.from(inboxQuestions(p), (m) => [m.id, m]))
    const peers = peerLabels(p.workers)
    const assignment = assignmentLabels(p)
    for (const issue of uniqueById(p.issues)) {
      if (!openPeerIssue(issue) || !identifier(issue.id)) continue
      // A unique issue may still be inspected if the exchange has gone stale.
      cues.set(issue, null)
      const m = issue.message && questions.get(issue.message)
      if (!m || !m.from) continue
      const asker = peers.worker(m.from)
      const specialist = peers.worker(m.to)
      if (!asker || !specialist) continue
      const work = assignment(m.task)
      cues.set(issue, {
        owner: asker,
        from: questionAuthor(m, asker.name),
        to: specialist.name,
        mission: work?.mission,
        task: work?.label,
      })
    }
  }
  return cues
}

function Signal({
  row,
  go,
  local,
  peer,
  tag,
}: {
  row: Row
  go: Go
  local?: boolean
  peer?: Peer | null
  tag?: string
}) {
  const { project, worker, label, panel, at, secondary, compare, reply, impact } = row
  const unverified = local && peer === null
  const noReceipt = unverified && panel.kind === 'message'
  const title = noReceipt ? 'Question details unavailable' : row.title
  const owner = row.peerIssue || peer !== undefined ? peer?.owner : by(project, worker)
  const projectName = tag ? project.name + ' · ' + tag : project.name
  const source = [!local && projectName, !local && project.demo && 'Demo', !peer && owner?.name]
    .filter(Boolean)
    .join(' · ')
  const attribution = reply && (reply.byUser ? 'You replied on behalf of ' : 'Reply from ') + reply.sender
  const detail = row.peerIssue
    ? 'Exchange details unavailable'
    : [attribution, row.detail].filter(Boolean).join(' · ')
  // A pending return belongs to the original conversation. Only ordinary
  // assignments can offer a comparison with a different recipient.
  const route = reply
    ? { label: 'Open reply', panel: { kind: 'message', id: reply.id }, context: attribution }
    : compare && { label: 'Compare agents', panel: compare, context: owner?.name || worker }
  const secondaryLink = !unverified && secondary && (
    <button
      key={JSON.stringify([project.id, worker, secondary.panel])}
      className="ov-secondary"
      title={secondary.label}
      onClick={() => go(secondary.panel, project)}
    >
      <span className="ov-truncate">{secondary.label}</span>
      <ChevronRight size={13} />
    </button>
  )
  return (
    <div className="ov-signal" data-local={local}>
      {owner && (
        <button
          className="ov-owner"
          title={'Open ' + owner.name + ' thread in ' + projectName}
          onClick={() => go({ kind: 'thread', id: owner.id }, project)}
        >
          <Avatar skin={owner.skin} size={25} />
        </button>
      )}
      <button
        className="ov-main"
        disabled={noReceipt || (!!row.peerIssue && peer === undefined)}
        onClick={() => go(panel, project)}
      >
        <span className="ov-meta">
          <b>{unverified ? 'Exchange unverified' : label}</b>
          <span className={tag && !local ? 'ov-qualified' : 'ov-clamp'} title={source}>
            {source}
          </span>
          {(!row.peerIssue || peer) && !!impact?.length && (
            <span className="ov-impact" title={impact.map((t) => t.title).join('\n')}>
              <Waypoints size={13} /> {downstreamLabel(impact.length)}
            </span>
          )}
          {!local && at > 0 && <time title={new Date(at).toLocaleString()}>{elapsed(at)}</time>}
        </span>
        <strong className="ov-clamp" title={title}>
          {title}
        </strong>
        {row.guidance && <span className="ov-guidance">{row.guidance}</span>}
        {peer ? (
          <span className="ov-peer">
            <span>
              <bdi>{peer.from}</bdi> → <bdi>{peer.to}</bdi>
            </span>
            {peer.note && (
              <span className="ov-detail ov-clamp" title={peer.note}>
                {peer.note}
              </span>
            )}
            {peer.mission && (
              <span className="ov-detail ov-qualified">
                Mission · <bdi>{peer.mission}</bdi>
              </span>
            )}
            {peer.task && (
              <span className="ov-detail ov-clamp" title={peer.task}>
                Task · {peer.task}
              </span>
            )}
          </span>
        ) : (
          !unverified &&
          detail && (
            <span className="ov-clamp ov-detail" title={detail}>
              {detail}
            </span>
          )
        )}
        <ChevronRight size={15} />
      </button>
      {route ? (
        <div className="ov-routes">
          {secondaryLink}
          <button
            key={JSON.stringify([project.id, worker, owner?.accountId, panel.id, route.panel, reply])}
            type="button"
            className="ov-secondary"
            aria-label={[route.label, route.context, title, projectName, route.panel.id].join(' · ')}
            onClick={() => go(route.panel, project)}
          >
            {route.label}
            <ChevronRight size={13} />
          </button>
        </div>
      ) : (
        secondaryLink
      )}
    </div>
  )
}

function More({
  count,
  expanded,
  toggle,
  what,
}: {
  count: number
  expanded: boolean
  toggle: () => void
  what?: string
}) {
  if (!count) return null
  return (
    <button className="ov-more" aria-expanded={expanded} onClick={toggle}>
      <ChevronDown size={14} />{' '}
      {expanded
        ? 'Show less'
        : 'Show ' + count + ' more' + (what ? ' ' + what + (count === 1 ? '' : 's') : '')}
    </button>
  )
}

function Priorities({
  rows,
  go,
  tags,
  decisionProjects,
}: {
  rows: Row[]
  go: Go
  tags: Map<string, string>
  decisionProjects?: Project[]
}) {
  const [expanded, setExpanded] = useState(false)
  if (!rows.length) return null
  const decisions = !!decisionProjects
  const shown = rows.slice(0, expanded ? undefined : 3)
  const cues = decisionProjects && shown.some((r) => r.peerIssue) ? peerCues(decisionProjects) : undefined
  const title = decisions ? 'Needs you' : 'Work to check'
  const Icon = decisions ? BellRing : TriangleAlert
  return (
    <section aria-label={title} className="ov-card ov-actions" data-alert={!decisions}>
      <h2>
        <Icon size={17} /> {title} <span>{rows.length}</span>
      </h2>
      {shown.map((row) => (
        <Signal
          row={row}
          key={row.key}
          go={go}
          tag={tags.get(row.project.id)}
          peer={row.peerIssue && cues?.get(row.peerIssue)}
        />
      ))}
      <More
        count={Math.max(0, rows.length - 3)}
        what={decisions ? 'decision' : 'alert'}
        expanded={expanded}
        toggle={() => setExpanded(!expanded)}
      />
    </section>
  )
}

function ProjectSummary({
  p,
  go,
  nav,
  signals,
  tag,
}: Omit<Props, 'projects'> & { p: Project; signals: Row[]; tag?: string }) {
  const name = tag ? p.name + ' · ' + tag : p.name
  const [expanded, setExpanded] = useState(false)
  const [reviewing, setReviewing] = useState(false)
  const reviewId = useId()
  const { active, limit } = capacity(p)
  const turns =
    (limit ? active + ' of ' + limit : active) + ((limit || active) === 1 ? ' turn active' : ' turns active')
  const agents = p.workers.filter((w) => !w.archived).length
  const missions = missionProgress(p)
  const rows = assignments(p, signals)
  const shown = rows.slice(0, expanded ? undefined : 1)
  const peers = !p.demo && shown.some((r) => r.peerWait) ? cardPeers(p) : undefined
  const hidden = Math.max(0, missions.length - 1) + Math.max(0, rows.length - 1)
  const counts = ['working', 'queued', 'waiting']
    .map((state) => {
      const count = p.tasks.filter((t) => t.status === state).length
      return count ? count + ' ' + state : ''
    })
    .filter(Boolean)
  const open = p.issues.filter((i) => !i.closed).length
  if (open) counts.push(open + (open === 1 ? ' open request' : ' open requests'))
  return (
    <article aria-label={name}>
      <div className="ov-project">
        <button
          className="ov-name"
          onClick={() => nav('office', p)}
          aria-label={'Open ' + name + ' office' + (p.paused ? ', queue paused' : '')}
          title={p.cwd || name}
        >
          <Folder size={17} />
          <strong className={tag ? 'ov-qualified' : 'ov-truncate'}>{name}</strong>
          {p.paused && (
            <b title="New work and deliveries are paused. Open the office for queue controls.">
              <Pause size={12} /> Paused
            </b>
          )}
          <span className="ov-branch" title={p.branch}>
            <GitBranch size={13} />
            <span className="ov-truncate">{p.branch}</span>
          </span>
        </button>
        <div className="ov-tools">
          <button onClick={() => nav('list', p)} title={'Agent list for ' + name}>
            <Users size={14} /> {agents} {agents === 1 ? 'agent' : 'agents'}
          </button>
          <button
            aria-label={'Usage & limits for ' + name + ', ' + turns}
            onClick={() => go({ kind: 'usage' }, p)}
            title={limit === 0 ? 'No project concurrency limit' : 'Usage & limits'}
            data-full={!!limit && active >= limit}
          >
            <Gauge size={15} /> {turns}
          </button>
          <button
            title="Project brief"
            aria-label={'Project brief for ' + name}
            onClick={() => go({ kind: 'brief' }, p)}
          >
            <BookOpen size={15} />
          </button>
        </div>
      </div>
      {missions.slice(0, expanded ? undefined : 1).map((m) => (
        <button key={m.id} className="ov-mission" onClick={() => go({ kind: 'missions', id: m.id }, p)}>
          <Target size={16} />
          <strong className="ov-truncate" title={m.goal}>
            {m.goal}
          </strong>
          <span className="ov-meter">
            <progress value={m.complete} max={m.total || 1} aria-label="Completed stages" />
            {m.complete} of {m.total} complete
            {!!m.cancelled && ' · ' + m.cancelled + ' cancelled'}
            {!!m.missing && ' · ' + m.missing + ' unavailable'}
          </span>
          <ChevronRight size={15} />
        </button>
      ))}
      {shown.map((row) => (
        <Signal row={row} key={row.key} local tag={tag} go={go} peer={peers?.(row)} />
      ))}
      <div className="ov-totals recap-tools">
        <button
          className="recap-toggle"
          aria-label={'Since last review for ' + name}
          aria-expanded={reviewing}
          aria-controls={reviewing ? reviewId : undefined}
          onClick={() => setReviewing(!reviewing)}
        >
          <History size={14} /> Since last review <ChevronDown size={13} />
        </button>
        {!!counts.length && <span>{counts.map((c) => c.replaceAll(' ', '\u00a0')).join(' · ')}</span>}
        <More count={hidden} expanded={expanded} toggle={() => setExpanded(!expanded)} />
      </div>
      {reviewing && <ProjectRecap id={reviewId} p={p} go={go} />}
    </article>
  )
}

function Activity({
  projects,
  go,
  storageKey,
  tags,
}: Pick<Props, 'projects' | 'go'> & { storageKey: string; tags: Map<string, string> }) {
  const [cutoff, setCutoff] = useState(() => {
    try {
      return visitTime(localStorage.getItem(storageKey) || '', Date.now())
    } catch {
      return 0
    }
  })
  const [temporary, setTemporary] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const updates = reviewActivity(projects, cutoff)
  function mark() {
    const at = Math.min(Date.now(), updates[0].e.at)
    try {
      localStorage.setItem(storageKey, String(at))
    } catch {
      setTemporary(true)
    }
    setCutoff(at)
    setExpanded(false)
  }
  return (
    <section aria-label="Review activity">
      <div className="ov-heading">
        <h2>Since your last review</h2>
        <button
          className="link"
          disabled={!updates.length}
          onClick={mark}
          title={'Mark all ' + updates.length + ' updates reviewed'}
        >
          <CheckCheck size={16} /> Mark reviewed
        </button>
      </div>
      {temporary && (
        <p role="status">Your browser couldn’t save this review. It applies only to this view.</p>
      )}
      <div className="records">
        {updates.length ? (
          updates.slice(0, expanded ? undefined : 5).map(fullEventRows(activityLabels(projects, tags), go))
        ) : (
          <div className="blank">You’re up to date.</div>
        )}
        <More
          count={Math.max(0, updates.length - 5)}
          what="update"
          expanded={expanded}
          toggle={() => setExpanded(!expanded)}
        />
      </div>
    </section>
  )
}

export function Overview({ projects, go, nav, capacity, act, snapshot }: Props) {
  const real = projects.filter((p) => !p.demo)
  const visible = real.length ? real : projects
  const demo = !!visible[0]?.demo
  const storageKey = demo
    ? 'relay:read:demo:' +
      visible
        .map((p) => p.id)
        .sort()
        .join(',')
    : 'relay:read'
  const tags = projectTags(visible)
  const { decisions, interruptions } = decisionRows(visible)
  const signals = workSignals(visible, Date.now(), snapshot)
  const alerts = [...interruptions, ...signals.filter((row) => !row.routine)]
  return (
    <div className="ov" key={storageKey}>
      {!!real.length && (
        <AtAGlance projects={real} tags={tags} priority={[...decisions, ...alerts]} go={go} />
      )}
      {decisions.length || alerts.length ? (
        <div className="ov-priority">
          <Priorities tags={tags} rows={decisions} go={go} decisionProjects={visible} />
          <Priorities tags={tags} rows={alerts} go={go} />
        </div>
      ) : (
        <div className="ov-clear">
          <CircleCheck size={17} /> No open decisions or urgent work
        </div>
      )}
      <DuplicateWork projects={real} tags={tags} go={go} />
      <ResultHandoffs snapshot={snapshot} projects={visible} go={go} priorities={[...decisions, ...alerts]} />
      {capacity && real.length > 0 && (
        <WorkspaceTurns capacity={capacity} waiting={workspaceWaiting(real)} act={act} />
      )}
      <TurnBudgets projects={real} go={go} />
      <section aria-label="Projects">
        <div className="ov-heading">
          <h2>{demo ? 'Demo projects' : 'Projects'}</h2>
        </div>
        <div className="ov-card">
          {visible.map((p) => (
            <ProjectSummary tag={tags.get(p.id)} key={p.id} p={p} nav={nav} go={go} signals={signals} />
          ))}
          {!visible.length && <div className="blank">Open a repository to see work here.</div>}
        </div>
      </section>
      {real.length > 0 && <GitHubChanges projects={real} go={go} />}
      <Activity tags={tags} projects={visible} go={go} storageKey={storageKey} />
    </div>
  )
}
