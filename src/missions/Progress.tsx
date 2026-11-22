import { prerequisiteReview } from '../attention/codeWait.mjs'
import { ChevronRight, CopyPlus, Network, Plus } from 'lucide-react'
import type { DetailProps, Panel, Project, Task, Worker } from '../types'
import { codexStatus } from '../codexStatus'
import { blocksWorker, statuses } from '../model'
import { peerLabels } from '../peerLabels'
import { gateAction } from '../attention/workGate.mjs'
import { delegatedWait } from '../attention/delegatedWait.mjs'
import { pausedRecipient } from '../../server/paused-recipient.mjs'
import { missionStalls } from './ProgressStalls.mjs'
import ProgressBlockers from './ProgressBlockers'
import ProgressPins from './ProgressPins'
import ProgressCompare from './ProgressCompare'
import MissionConversation from './MissionConversation'
import { missionChoices } from './missionChoices'
import { Flow, ViewPicker, type Stage, type View } from './Flow'
import { missionTurns } from './missionUsage.mjs'
import MissionReport from './MissionReport'
import { ProcessButtons } from './Processes'
import ProposalOrigin from './ProposalOrigin'
import { decisionNotice, type Mission } from './plan'

type Summary = ReturnType<typeof missionStalls>
type Link = { label: string; panel: Panel }
type Row = Stage & { links: Link[]; priority: number; number: number }
type UsageWait = { workspace?: boolean; task?: string; worker: string; kind: string; reason: string }

function pausedQueue({ id, name }: Worker): Link {
  return { label: 'Queue paused · Open ' + name + ' to resume', panel: { kind: 'thread', id } }
}

function describe(
  p: Project,
  task: Task,
  owner: Worker | undefined,
  connectionWait: string | undefined,
  queuePaused: boolean,
  summary: Summary,
  peers: ReturnType<typeof peerLabels>,
) {
  const { id, worker, status } = task
  const action = (label: string, panel: Panel = { kind: 'task', id }): Link => ({ label, panel })
  const thread = action('Open thread', { kind: 'thread', id: worker })
  const gate = summary.gates.get(task.id)
  // The blockers list owns the single action, even through a dependency diamond.
  if (gate && summary.stalled?.has(gate.issue.id))
    return { priority: gate.direct ? 0 : 1, hint: 'Waiting for an answer. See mission blockers.', links: [] }
  if (gate) {
    const { label, hint, panel } = gateAction(p, gate)
    const links = [action(label, panel)]
    // Keep any other open requests for this specific stage individually
    // accessible without counting downstream stages as new requests.
    if (gate.direct) {
      for (const i of p.issues) {
        if (i.closed || i.task !== id || i.worker !== worker || i.kind === 'budget' || i.id === gate.issue.id)
          continue
        links.push(action(i.title, { kind: 'issue', id: i.id }))
      }
    } else if (panel.kind !== 'task') {
      links.push(action('Open prerequisite', { kind: 'task', id: gate.task }))
    }
    // Dismissing a failed turn's issue leaves the task recoverable even
    // when a delegate still has a separate request.
    if (!gate.direct && (status === 'failed' || status === 'interrupted')) {
      links.unshift(action('Inspect task'))
      return { priority: 0, hint, links }
    }
    return { priority: gate.direct ? 0 : 1, hint, links }
  }
  // A thread-level request can stop the next start even when no assignment
  // owns it. Keep this distinct from a decision about the stage itself.
  const first = summary.first.get(worker)
  const requests = summary.threads.get(id)
  if (requests)
    return {
      priority: 0,
      hint: requests.some((i) => i.task)
        ? 'Another stage needs review before this agent can start queued work.'
        : 'The owner has an open inbox item.',
      links: requests.map((i) => action(i.title, { kind: 'issue', id: i.id })),
    }
  if (status === 'failed' || status === 'interrupted' || status === 'blocked')
    return {
      priority: 0,
      hint: 'Check the last turn before continuing.',
      links: [action('Inspect task'), thread],
    }
  if (status === 'completed') return { priority: 4, hint: task.result, links: [action('View result')] }
  if (status === 'cancelled')
    return { priority: 4, hint: 'Cancelled stages do not count as completed.', links: [] }
  if (status === 'working')
    return { priority: 3, hint: owner?.run?.finishing ? 'Finishing this turn.' : undefined, links: [thread] }
  const shared = delegatedWait(p, task)
  if (shared) return { priority: 1, hint: shared.text, links: [action('Open blocking task', shared.panel)] }
  const review = prerequisiteReview(p, task, summary.tasks)
  if (review)
    return {
      priority: 0,
      hint: review.hint,
      links: review.panel
        ? [action(review.action, review.panel)]
        : [action(review.action), action('Inspect checkout', { kind: 'git', worker })],
    }
  const waits = (p as Project & { usage?: { waits?: UsageWait[] } }).usage?.waits
  const held =
    !connectionWait &&
    !queuePaused &&
    status === 'queued' &&
    Array.isArray(waits) &&
    waits.find((wait) => wait.kind === 'capacity' && wait.task === id && wait.worker === worker)
  if (held && held.workspace && !p.demo)
    return { priority: 1, hint: held.reason + ' Manage the workspace limit in Overview.', links: [] }
  if (held)
    return {
      priority: 1,
      hint: held.reason,
      links: [action('Usage & limits', { kind: 'usage' })],
    }
  if (status === 'waiting') {
    const check = task.requireCheck && task.checkRuns?.at(-1)
    if (check && check.status === 'running' && check.worker === worker)
      return {
        priority: 1,
        hint: 'Project check running · ' + check.name,
        links: [action('View check', { kind: 'task', id, tab: 'checks', source: check.id })],
      }
    // Live prerequisites may include tasks outside this mission, including
    // work delegated by a lead. A cancelled child is reported back to its lead.
    const deps = new Set(task.deps)
    const waiting = p.tasks.filter(
      (t) => deps.has(t.id) && t.status !== 'completed' && !(t.status === 'cancelled' && t.parent === id),
    )
    const cancelled = waiting.some((t) => t.status === 'cancelled')
    const missing = task.deps.some((dep) => !summary.tasks.has(dep))
    if (missing)
      return {
        priority: 0,
        hint: 'A prerequisite is missing.',
        links: [action('Edit prerequisites', { kind: 'task', id, tab: 'edit' })],
      }
    if (waiting.length)
      return {
        priority: cancelled ? 0 : 1,
        hint: cancelled
          ? 'Replace or remove the cancelled prerequisite.'
          : 'Waiting for ' + waiting.map((t) => t.title).join(', '),
        links: cancelled
          ? [action('Edit prerequisites', { kind: 'task', id, tab: 'edit' })]
          : waiting.map((t) => action(t.title + ' · ' + statuses[t.status], { kind: 'task', id: t.id })),
      }
    if (owner?.run?.checking && owner.run.task === id)
      return {
        priority: 1,
        hint: task.requireCheck
          ? 'Verifying the project check before starting.'
          : 'Verifying code in the owner’s checkout.',
        links: task.requireCheck
          ? [action('View check', { kind: 'task', id, tab: 'checks' })]
          : [action('Check prerequisites')],
      }
  }
  const questions = p.messages.filter(
    (m) => m.task === id && m.from === worker && m.kind === 'question' && !m.dismissed && m.state !== 'acted',
  )
  if (questions.length) {
    const links = questions.map((m) =>
      action('Question for ' + (peers.worker(m.to)?.name || 'teammate'), { kind: 'message', id: m.id }),
    )
    // A sent question can be waiting in another agent's paused queue.
    // Received questions and messages already in delivery are unaffected.
    const linked = new Set([worker])
    for (const m of questions) {
      const recipient = peers.worker(m.to)
      if (!recipient || linked.has(m.to) || !pausedRecipient(p, m)) continue
      links.push(pausedQueue(recipient))
      linked.add(m.to)
    }
    return { priority: 1, hint: 'Waiting for a reply.', links }
  }
  if (p.paused) return { priority: 2, hint: 'The project queue is paused.', links: [] }
  if (connectionWait) return { priority: 2, hint: connectionWait, links: [] }
  if (queuePaused) return { priority: 1, links: [] }
  const busy = p.tasks.find(
    (t) => t.worker === worker && t.id !== id && ['working', 'blocked'].includes(t.status),
  )
  const ahead = busy || (status === 'queued' && first !== task && first)
  if (ahead)
    return {
      priority: 2,
      hint: 'Behind “' + ahead.title + '” in the owner’s queue.',
      links: [action('Open earlier task', { kind: 'task', id: ahead.id })],
    }
  return {
    priority: 2,
    hint: owner?.run
      ? 'The owner is finishing another turn.'
      : status === 'waiting'
        ? 'Waiting for the scheduler to release this task.'
        : 'Queued for the next available turn.',
    links: [thread],
  }
}

function stagesFor(
  p: Project,
  mission: Mission,
  connection: DetailProps['snapshot'],
  summary: Summary,
): Row[] {
  const peers = peerLabels(p.workers)
  const ids = new Set(mission.steps.map((s) => s.task))
  return mission.steps.map(({ task: id }, i) => {
    const task = summary.tasks.get(id)
    if (!task)
      return {
        id,
        number: i + 1,
        title: 'Task unavailable',
        deps: [],
        priority: 0,
        links: [],
        unavailable: true,
      }
    const owner = peers.worker(task.worker)
    // Keep a running turn or checkout verification distinct from future work.
    const queuePaused =
      !!owner?.queuePaused &&
      !owner.archived &&
      (task.status === 'queued' || task.status === 'waiting') &&
      owner.run?.task !== task.id
    // A removed account can outlive the pool, even on a connected single-account host.
    const connectionWait = !p.demo && connection ? codexStatus(connection, owner).queue : undefined
    const detail = describe(p, task, owner, connectionWait, queuePaused, summary, peers)
    return {
      id,
      number: i + 1,
      title: task.title,
      owner,
      queuePaused,
      status: task.status,
      review: task.review,
      deps: task.deps.filter((d) => ids.has(d)),
      codeDeps: task.codeDeps?.filter((d) => ids.has(d)),
      ...detail,
      links: queuePaused ? [...detail.links, pausedQueue(owner)] : detail.links,
    }
  })
}

type Props = Pick<DetailProps, 'p' | 'open' | 'snapshot' | 'act' | 'missionMapLink'> & {
  missions: Mission[]
  run?: string
  show: (id: string) => void
  plan: () => void
  reuse: (id: string) => void
  processes?: (run: string, save: boolean) => void
  display: { view: View; change: (v: View) => void }
}

export default function Progress({
  p,
  act,
  snapshot,
  open,
  missionMapLink,
  missions,
  run,
  show,
  plan,
  reuse,
  processes,
  display,
}: Props) {
  const choices = missionChoices(missions)
  const mission = (run ? choices.find((c) => c.mission.id === run) : choices[0])?.mission
  if (!mission)
    return (
      <div className="ms-empty">
        <h3>{run ? 'Mission unavailable' : 'No missions yet'}</h3>
        <p className="ms-muted">
          {run
            ? 'This mission is missing or ambiguous in the current project snapshot.'
            : 'Plan a goal and launch its stages to track them here.'}
        </p>
        {choices.length ? (
          <button className="btn" onClick={() => show(choices[0].mission.id)}>
            View latest mission
          </button>
        ) : (
          !run && (
            <button className="btn primary" onClick={plan}>
              <Plus size={15} /> Plan a mission
            </button>
          )
        )}
      </div>
    )
  const offline = !!(!p.demo && snapshot && (!snapshot.online || !snapshot.signedIn))
  const requests = p.issues.filter((i) => !i.task && i.kind !== 'budget' && blocksWorker(i))
  // On single-account hosts, missing or empty rosters describe Default only.
  const connection = snapshot?.accounts?.length === 0 ? { ...snapshot, accounts: undefined } : snapshot
  const summary = missionStalls(p, mission, requests, {
    capacity: snapshot?.workspaceCapacity,
    offline: (worker) => !!connection && !!codexStatus(connection, worker).queue,
  })
  const stages = stagesFor(p, mission, connection, summary)
  const completed = stages.filter((s) => s.status === 'completed').length
  const cancelled = stages.filter((s) => s.status === 'cancelled').length
  const attention = stages.filter((s) => s.priority === 0).length
  const ordered = [...stages].sort((a, b) => a.priority - b.priority)
  const decisions = decisionNotice(mission)
  const limit = mission.turnLimit
  const used = limit ? missionTurns(p, mission) : undefined
  const receipt = mission.schedule
  const map = missionMapLink?.(mission)
  const task = (id: string) => open({ kind: 'task', id })
  return (
    <>
      {receipt && (
        <div className="ms-origin ms-row ms-wrap" data-schedule-receipt>
          <div className="ms-fill">
            <strong>Scheduled review · Launched once</strong>
            <p className="ms-muted">
              {receipt.first === receipt.through
                ? `Covered ${receipt.first}`
                : `Covered ${receipt.first} through ${receipt.through}`}
            </p>
          </div>
          {p.missionSchedules?.some((s) => s.id === receipt.id) && (
            <button
              className="ms-link"
              onClick={() => open({ kind: 'missions', tab: 'schedules', id: receipt.id })}
            >
              Manage schedule
            </button>
          )}
        </div>
      )}
      {mission.source && (
        <div className="ms-origin ms-row ms-wrap">
          <div className="ms-fill">
            <strong>
              {mission.source.github.repo} · {mission.source.github.kind === 'pr' ? 'PR' : 'Issue'} #
              {mission.source.github.number}
            </strong>
            <p className="ms-muted">
              Reference for stage {mission.steps.findIndex((s) => s.id === mission.source?.stepId) + 1}
            </p>
          </div>
          <button
            className="ms-link"
            onClick={() => open({ kind: 'github', github: mission.source?.github })}
          >
            Open GitHub item
          </button>
        </div>
      )}
      {mission.proposal && (
        <ProposalOrigin
          p={p}
          open={open}
          task={p.tasks.find((item) => item.id === mission.proposal?.task)}
          edited={mission.proposalEdited}
        />
      )}
      <div className="ms-goals">
        <label className="ms-field ms-fill ms-picker">
          Mission
          <select value={mission.id} title={mission.goal} onChange={(e) => show(e.target.value)}>
            {choices.map(({ mission: m, name, timestamp }) => (
              <option key={m.id} value={m.id}>
                {name} · {timestamp}
              </option>
            ))}
          </select>
        </label>
        <div className="ms-meter" role="status">
          <strong>
            {completed} of {stages.length} complete
          </strong>
          {!!cancelled && ' · ' + cancelled + ' cancelled'}
          <progress max={stages.length} value={completed} aria-label="Completed stages" />
        </div>
        {!!limit && (
          <div className="ms-meter">
            <div role="status">
              <strong>
                {used !== undefined && used.toLocaleString() + ' of '}
                {limit.toLocaleString()} lifetime {limit === 1 ? 'turn' : 'turns'}
              </strong>
              {used === undefined && ' · Usage unknown'}
              {used !== undefined && used >= limit && <span className="ms-warning"> · Limit reached</span>}
            </div>
            <button className="ms-link" onClick={() => open({ kind: 'usage' })}>
              Manage limit
            </button>
          </div>
        )}
        {map && (
          <button key={map.key} type="button" className="btn" onClick={map.open}>
            <Network size={15} aria-hidden /> Show on Map
          </button>
        )}
      </div>
      <div className="ms-body" key={JSON.stringify([p.id, mission.id, mission.at])}>
        <section className="ms-workflow" aria-label="Mission progress">
          <ProgressCompare
            p={p}
            run={mission.id}
            choices={choices}
            open={open}
            tools={
              <>
                <ViewPicker {...display} />
                <MissionReport p={p} run={mission.id} offline={offline} />
                {processes && (
                  <ProcessButtons p={p} run={mission.id} open={(save) => processes(mission.id, save)} />
                )}
                {mission.steps.length > 1 && (
                  <button className="btn" data-reuse-layout onClick={() => reuse(mission.id)}>
                    <CopyPlus size={14} aria-hidden="true" /> Reuse stage layout
                  </button>
                )}
              </>
            }
          >
            <MissionConversation
              act={act}
              p={p}
              run={mission.id}
              stages={stages}
              open={open}
              snapshot={connection}
            />
            <ProgressPins p={p} run={mission.id} open={open} />
            <ProgressBlockers summary={summary} open={open} />
            <Flow workers={p.workers} stages={stages} choose={task} view={display.view} />
            <p className="ms-caption ms-muted">
              Open a stage for task details, controls and results.
              {display.view === 'graph' &&
                stages.some((s) => s.codeDeps?.length) &&
                ' Dashed arrows require code in the receiving checkout.'}
            </p>
          </ProgressCompare>
        </section>
        <aside className="ms-side" aria-label="Stage updates">
          <div className="ms-row ms-wrap">
            <h3>Stage updates</h3>
            {!!attention && (
              <span className="ms-warning">
                {attention === 1 ? '1 stage needs attention' : attention + ' stages need attention'}
              </span>
            )}
          </div>
          {decisions && <p className="ms-muted">{decisions}</p>}
          {ordered.map((s) => (
            <div className="ms-update" data-alert={s.priority === 0} key={s.id}>
              <button className="ms-row ms-title" disabled={s.unavailable} onClick={() => task(s.id)}>
                <strong className="ms-fill">
                  {s.number}. {s.title}
                </strong>
                {s.status && (
                  <span className="ms-status" data-state={s.status}>
                    {statuses[s.status]}
                  </span>
                )}
                <ChevronRight size={14} />
              </button>
              {s.hint && (
                <p className="ms-muted" title={s.hint}>
                  {s.hint}
                </p>
              )}
              {s.links.map(({ label, panel }) => (
                <button className="ms-link" key={panel.kind + panel.id} onClick={() => open(panel)}>
                  {label}
                </button>
              ))}
            </div>
          ))}
        </aside>
      </div>
    </>
  )
}
