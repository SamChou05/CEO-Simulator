import { useId, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, CircleAlert, CircleHelp, GitFork } from 'lucide-react'
import { gateAction } from '../attention/workGate.mjs'
import { workerWait } from '../attention/workerWait'
import { pausedRecipient } from '../../server/paused-recipient.mjs'
import { deliveryLabel, deliveryHolds } from '../messageDelivery'
import { inboxQuestions } from '../inboxQuestions'
import { peerLabels } from '../peerLabels'
import { live, statuses } from '../model'
import type { Task, Worker } from '../types'
import { usePanel } from './context'
import { active, TaskRow } from './TaskRows'
import { taskPath } from './dependencyPath'
import './taskPath.css'

export function TaskPath({ task, highlighted }: { task: Task; highlighted?: string }) {
  const { p, open } = usePanel()
  const path = useMemo(() => taskPath(p, task, highlighted), [p, task, highlighted])
  const [expanded, setExpanded] = useState(false)
  const showing = expanded && !!path
  const deps = p.tasks.filter(
    (t) =>
      t.id !== task.id &&
      task.deps.includes(t.id) &&
      t.parent !== task.id &&
      (!path || path.tasks.has(t.id)) &&
      (!showing || !live(t)),
  )
  const hold = useMemo(() => deliveryHolds(p), [p])
  const { name: owner } = useMemo(() => peerLabels(p.workers), [p.workers])
  // Check the original snapshot before the path filters out conflicting records.
  const inbox = useMemo(() => (path?.questions.length ? inboxQuestions(p) : undefined), [p, path])
  const peers = path?.questions.filter((m) => m.task === task.id) ?? []
  return (
    <>
      {path && (
        <Path
          owner={owner}
          inbox={inbox}
          hold={hold}
          task={task}
          path={path}
          expanded={expanded}
          toggle={() => setExpanded(!expanded)}
        />
      )}
      {!!deps.length && (
        <div className="rd-stack rd-tight">
          <span className="rd-name">Prerequisites</span>
          {deps.map((t) => (
            <TaskRow
              task={t}
              key={t.id}
              person
              dependency={task.codeDeps?.includes(t.id) ? 'Requires code' : 'Result only'}
            />
          ))}
        </div>
      )}
      {!showing &&
        peers.map((m) => {
          const held = hold(m)
          const escalated = inbox?.has(m)
          return (
            <button className="rd-row" key={m.id} onClick={() => open({ kind: 'message', id: m.id })}>
              <CircleHelp size={15} />
              <span className="rd-fill">
                <span>
                  {held === 'stop' ? 'Question on hold for' : escalated ? 'Question for' : 'Waiting for'}{' '}
                  {owner(m.to)}
                </span>
                {escalated && ' · Answer in Inbox'}
                {held && held !== 'stop' && ' · On hold'}
              </span>
              <ChevronRight size={14} />
            </button>
          )
        })}
    </>
  )
}

type PathProps = {
  owner: ReturnType<typeof peerLabels>['name']
  inbox?: ReturnType<typeof inboxQuestions>
  hold: ReturnType<typeof deliveryHolds>
  task: Task
  path: NonNullable<ReturnType<typeof taskPath>>
  expanded: boolean
  toggle: () => void
}
function Path({ owner, inbox, hold, task, path, expanded, toggle }: PathProps) {
  const { open } = usePanel()
  const id = useId()
  const { p, workers, tasks, upstream, downstream, questions, requests, repairs, cyclic } = path
  const counts = [
    requests.length && requests.length + ' to review',
    upstream.length && upstream.length + ' upstream',
    questions.length && questions.length + (questions.length === 1 ? ' question' : ' questions'),
    downstream.length && downstream.length + ' downstream',
  ]
    .filter(Boolean)
    .join(' · ')
  const pauses = new Set<string>()
  function paused(w: Worker) {
    if (pauses.has(w.id)) return null
    pauses.add(w.id)
    return (
      <button type="button" className="rd-link" onClick={() => open({ kind: 'thread', id: w.id })}>
        {owner(w.id)}’s queue is paused <ChevronRight size={13} />
      </button>
    )
  }
  function row(t: Task, reason?: string, waitingFor?: Set<string>) {
    const w = workers.get(t.worker)
    const state =
      t.status === 'waiting' && waitingFor?.size
        ? 'Waiting for ' + [...waitingFor].map(owner).join(' + ')
        : statuses[t.status]
    const wait = t.delegatedWait || t.waitReason ? workerWait(p, t, undefined) : undefined
    const hint =
      wait?.text ||
      (t.checkWaitingForReports ? 'Check available after delegated work finishes.' : t.checkReason)
    return (
      <div key={t.id}>
        <button type="button" onClick={() => open({ kind: 'task', id: t.id })}>
          <span className="rd-fill">
            <strong>{t.title}</strong>
            <span>
              {owner(t.worker)} · {state}
              {reason && ' · ' + reason}
            </span>
            {hint && <span>{hint}</span>}
          </span>
          <ChevronRight size={14} />
        </button>
        {w?.queuePaused && !w.archived && ['queued', 'waiting'].includes(t.status) && paused(w)}
      </div>
    )
  }
  return (
    <div className="rd-path">
      <button type="button" aria-expanded={expanded} aria-controls={id} onClick={toggle}>
        <GitFork size={16} />
        <span className="rd-fill">
          <strong>Dependency path</strong>
          <span>{counts || 'Check prerequisites'}</span>
        </span>
        {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
      </button>
      <div id={id} role="region" aria-label="Dependency path" hidden={!expanded}>
        {expanded && (
          <>
            {cyclic && (
              <p className="rd-warn">Circular dependency. Check the prerequisites before continuing.</p>
            )}
            {p.paused && <p className="rd-muted">The project queue is paused. New work cannot start.</p>}
            {requests.map((g) => {
              const action = gateAction(p, g)
              return (
                <button
                  className="rd-path-request"
                  type="button"
                  key={g.issue.id}
                  onClick={() => open(action.panel)}
                >
                  <CircleAlert size={15} />
                  <span className="rd-fill">
                    <strong>{action.label}</strong>
                    <span>
                      {tasks.get(g.task)?.title} · {g.issue.title}
                    </span>
                  </span>
                  <ChevronRight size={14} />
                </button>
              )
            })}
            {[...repairs].map(([t, problems]) =>
              active(t) || t.checkRuns?.at(-1)?.status === 'running' ? (
                <p className="rd-warn" key={t.id}>
                  {t.title} · {problems.join(' · ')}
                </p>
              ) : (
                <button
                  className="rd-path-request"
                  type="button"
                  key={t.id}
                  onClick={() => open({ kind: 'task', id: t.id, tab: 'edit' })}
                >
                  <CircleAlert size={15} />
                  <span className="rd-fill">
                    <strong>Edit prerequisites · {t.title}</strong>
                    <span>{problems.join(' · ')}</span>
                  </span>
                  <ChevronRight size={14} />
                </button>
              ),
            )}
            {!!questions.length && <h4>Unanswered questions</h4>}
            {questions.map((m) => {
              const recipient = pausedRecipient(p, m)
              return (
                <div key={m.id}>
                  <button type="button" onClick={() => open({ kind: 'message', id: m.id })}>
                    <CircleHelp size={14} />
                    <span className="rd-fill">
                      <strong>
                        {owner(m.from)} → {owner(m.to)} · {deliveryLabel(m, hold(m), inbox?.has(m))}
                      </strong>
                      <span title={m.text} className="rd-path-quote">
                        {m.text}
                      </span>
                      {m.task !== task.id && <span>For {tasks.get(m.task!)?.title}</span>}
                    </span>
                    <ChevronRight size={14} />
                  </button>
                  {recipient && paused(recipient)}
                </div>
              )
            })}
            {!!upstream.length && <h4>Open prerequisites</h4>}
            {upstream.map((step) =>
              row(
                step.task,
                step.requiredBy
                  .map((link) => link.label + ' ' + (link.task === task ? 'this task' : link.task.title))
                  .join(' · '),
                step.waitingFor,
              ),
            )}
            {!!downstream.length && <h4>Could affect</h4>}
            {downstream.map((t) => row(t))}
          </>
        )}
      </div>
    </div>
  )
}
