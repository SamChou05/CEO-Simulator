import { ChevronRight, CircleAlert, CopyPlus, Plus } from 'lucide-react'
import type { DetailProps, Panel, Project, Task, Worker } from '../types'
import { blocksWorker, by, statuses } from '../model'
import { gateAction, workGate } from '../attention/workGate.mjs'
import { Flow, ViewPicker, type Stage, type View } from './Flow'
import { missionTurns } from './missionUsage.mjs'
import MissionReport from './MissionReport'
import ProposalOrigin from './ProposalOrigin'
import type { Mission } from './plan'

type Link = { label: string; panel: Panel }
type Row = Stage & { links: Link[]; priority: number; number: number }
type UsageWait = { task?: string; worker: string; kind: string; reason: string }

function pausedQueue({ id, name }: Worker): Link {
  return { label: 'Queue paused · Open ' + name + ' to resume', panel: { kind: 'thread', id } }
}

function describe(p: Project, task: Task, owner: Worker | undefined, offline: boolean, queuePaused: boolean) {
  const { id, worker, status } = task
  const action = (label: string, panel: Panel = { kind: 'task', id }): Link => ({ label, panel })
  const thread = action('Open thread', { kind: 'thread', id: worker })
  const gate = workGate(p, task)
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
    return { priority: gate.direct ? 0 : 1, hint, links }
  }
  // A thread-level request can stop the next start even when no assignment
  // owns it. Keep this distinct from a decision about the stage itself.
  const first = p.tasks.find((t) => t.worker === worker && t.status === 'queued')
  if (first === task) {
    const requests = p.issues.filter(
      (i) => !i.task && i.worker === worker && i.kind !== 'budget' && blocksWorker(i),
    )
    if (requests.length)
      return {
        priority: 0,
        hint: 'The owner has an open inbox item.',
        links: requests.map((i) => action(i.title, { kind: 'issue', id: i.id })),
      }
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
  if (task.waitReason)
    return {
      priority: 0,
      hint: task.waitReason,
      links: [action('Review prerequisites'), action('Inspect checkout', { kind: 'git', worker })],
    }
  const waits = (p as Project & { usage?: { waits?: UsageWait[] } }).usage?.waits
  const held =
    !queuePaused &&
    status === 'queued' &&
    Array.isArray(waits) &&
    waits.find((wait) => wait.kind === 'capacity' && wait.task === id && wait.worker === worker)
  if (held)
    return {
      priority: 1,
      hint: held.reason,
      links: [action('Usage & limits', { kind: 'usage' })],
    }
  if (status === 'waiting') {
    // Live prerequisites may include tasks outside this mission, including
    // work delegated by a lead. A cancelled child is reported back to its lead.
    const waiting = p.tasks.filter(
      (t) =>
        task.deps.includes(t.id) &&
        t.status !== 'completed' &&
        !(t.status === 'cancelled' && t.parent === id),
    )
    const cancelled = waiting.some((t) => t.status === 'cancelled')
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
        hint: 'Verifying code in the owner’s checkout.',
        links: [action('Check prerequisites')],
      }
  }
  const questions = p.messages.filter(
    (m) => m.task === id && m.from === worker && m.kind === 'question' && !m.dismissed && m.state !== 'acted',
  )
  if (questions.length) {
    const links = questions.map((m) =>
      action('Question for ' + (by(p, m.to)?.name || 'teammate'), { kind: 'message', id: m.id }),
    )
    // A sent question can be waiting in another agent's paused queue.
    // Received questions and messages already in delivery are unaffected.
    const linked = new Set([worker])
    for (const m of questions) {
      if (m.state !== 'sent' || m.attempt || m.failed || m.defer || linked.has(m.to)) continue
      const recipient = by(p, m.to)
      if (
        !recipient?.queuePaused ||
        recipient.archived ||
        recipient.run?.delivery === m.id ||
        recipient.run?.deliveries?.includes(m.id)
      )
        continue
      links.push(pausedQueue(recipient))
      linked.add(m.to)
    }
    return { priority: 1, hint: 'Waiting for a reply.', links }
  }
  if (p.paused) return { priority: 2, hint: 'The project queue is paused.', links: [] }
  if (offline) return { priority: 2, hint: 'Waiting for a signed-in Codex connection.', links: [] }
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

function stagesFor(p: Project, mission: Mission, offline: boolean): Row[] {
  const ids = new Set(mission.steps.map((s) => s.task))
  return mission.steps.map(({ task: id }, i) => {
    const task = p.tasks.find((t) => t.id === id)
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
    const owner = by(p, task.worker)
    // Keep a running turn or checkout verification distinct from future work.
    const queuePaused =
      !!owner?.queuePaused &&
      !owner.archived &&
      (task.status === 'queued' || task.status === 'waiting') &&
      owner.run?.task !== task.id
    const detail = describe(p, task, owner, offline, queuePaused)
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

type Props = Pick<DetailProps, 'p' | 'open' | 'snapshot'> & {
  missions: Mission[]
  run?: string
  show: (id: string) => void
  plan: () => void
  reuse: (id: string) => void
  display: { view: View; change: (v: View) => void }
}

export default function Progress({ p, snapshot, open, missions, run, show, plan, reuse, display }: Props) {
  const mission = run ? missions.find((m) => m.id === run) : missions[0]
  if (!mission)
    return (
      <div className="ms-empty">
        <h3>{run ? 'Mission unavailable' : 'No missions yet'}</h3>
        <p className="ms-muted">
          {run
            ? 'This mission is missing from the current project snapshot.'
            : 'Plan a goal and launch its stages to track them here.'}
        </p>
        {missions.length ? (
          <button className="btn" onClick={() => show(missions[0].id)}>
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
  const stages = stagesFor(p, mission, offline)
  const completed = stages.filter((s) => s.status === 'completed').length
  const cancelled = stages.filter((s) => s.status === 'cancelled').length
  const attention = stages.filter((s) => s.priority === 0).length
  const ordered = [...stages].sort((a, b) => a.priority - b.priority)
  const limit = mission.turnLimit
  const used = limit ? missionTurns(p, mission) : undefined
  const receipt = mission.schedule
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
            {missions.map((m) => (
              <option key={m.id} value={m.id}>
                {m.goal} · {new Date(m.at).toLocaleString()}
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
      </div>
      <div className="ms-body" key={mission.id}>
        <section className="ms-workflow" aria-label="Mission progress">
          <div className="ms-toolbar ms-row ms-wrap">
            <ViewPicker {...display} />
            <MissionReport p={p} run={mission.id} offline={offline} />
            {mission.steps.length > 1 && (
              <button className="btn" data-reuse-layout onClick={() => reuse(mission.id)}>
                <CopyPlus size={14} aria-hidden="true" /> Reuse stage layout
              </button>
            )}
            {!!attention && (
              <span className="ms-row ms-warning">
                <CircleAlert size={14} />
                {attention === 1 ? '1 stage needs attention' : attention + ' stages need attention'}
              </span>
            )}
          </div>
          <Flow stages={stages} choose={task} view={display.view} />
          <p className="ms-caption ms-muted">
            Open a stage for task details, controls and results.
            {display.view === 'graph' &&
              stages.some((s) => s.codeDeps?.length) &&
              ' Dashed arrows require code in the receiving checkout.'}
          </p>
        </section>
        <aside className="ms-side" aria-label="Stage updates">
          <h3>Stage updates</h3>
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
