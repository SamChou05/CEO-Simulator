import { ChevronRight, CircleAlert, ClipboardList, Network, Plus } from 'lucide-react'
import { Avatar } from '../Avatar'
import { manualLead } from '../../server/manual-delegation.mjs'
import { assignment, by as byId, label as name } from '../model'
import type { Task } from '../types'
import { usePanel } from './context'

export const active = (t: Task) => t.status === 'working' || t.status === 'blocked'

export const done = (t: Task) => t.status === 'completed' || t.status === 'cancelled'

export function resumeTarget(task: Task) {
  return {
    expectedAssignmentVersion: task.assignmentVersion,
    expectedAttemptId: task.attempts?.at(-1)?.id ?? null,
  }
}

export function Status({ task }: { task: Task }) {
  return (
    <span className="rd-pill" data-status={task.status}>
      {task.status}
    </span>
  )
}

export function TaskRow({
  task,
  person = false,
  dependency,
}: {
  task: Task
  person?: boolean
  dependency?: string
}) {
  const { p, open } = usePanel()
  return (
    <button type="button" className="rd-row" onClick={() => open({ kind: 'task', id: task.id })}>
      {person ? <Avatar skin={byId(p, task.worker)?.skin} size={23} /> : <ClipboardList size={16} />}
      <span className="rd-fill">
        {task.title}
        {person && (
          <span className="rd-muted" style={{ display: 'block' }}>
            {name(p, task.worker)}
            {dependency && ' · ' + dependency}
          </span>
        )}
      </span>
      <Status task={task} />
      <ChevronRight size={14} />
    </button>
  )
}

export function Delegation({ task, compact = false }: { task: Task; compact?: boolean }) {
  const { p, open } = usePanel()
  const children = p.tasks.filter((t) => t.parent === task.id)
  const live = children.filter((t) => t.status !== 'cancelled')
  const count = live.filter((t) => t.status === 'completed').length
  const issues = p.issues.filter((i) => !i.closed && live.some((t) => t.id === i.task))
  const lead = manualLead(p, task)
  const candidates = p.workers.filter((w) => w.id !== task.worker && !w.archived)
  const next = candidates.find((w) => !assignment(p, w)) || candidates[0]
  if (!children.length && !lead) return null
  return (
    <div className="rd-stack rd-tight">
      <div className="rd-inline rd-wrap">
        <span className="rd-name rd-inline">
          <Network size={15} />
          Delegation
        </span>
        {!!live.length && (
          <span className="rd-muted">
            {count} of {live.length} done
          </span>
        )}
        <span className="rd-fill" />
        {lead && (
          <button
            type="button"
            className="rd-link"
            onClick={() =>
              open(
                next
                  ? {
                      kind: 'task',
                      worker: next.id,
                      source: task.id,
                      expectedParentAttempt: lead.run?.key,
                    }
                  : { kind: 'worker' },
              )
            }
          >
            <Plus size={14} />
            {next ? 'Delegate task' : 'Add agent'}
          </button>
        )}
      </div>
      {!!live.length && (
        <div className="rd-progress">
          {live.map((t) => (
            <span key={t.id} data-status={t.status} title={name(p, t.worker) + ' · ' + t.status} />
          ))}
        </div>
      )}
      {compact && !!live.length && (
        <button
          className="rd-link"
          style={{ alignSelf: 'flex-start' }}
          onClick={() => open({ kind: 'task', id: task.id })}
        >
          {issues.length
            ? issues.length + (issues.length === 1 ? ' task needs you' : ' tasks need you')
            : 'View delegated tasks'}
          <ChevronRight size={13} />
        </button>
      )}
      {!compact && children.map((t) => <TaskRow key={t.id} task={t} person />)}
      {!compact &&
        issues.map((i) => (
          <button key={i.id} className="rd-row rd-callout" onClick={() => open({ kind: 'issue', id: i.id })}>
            <CircleAlert size={15} />
            <span className="rd-fill">
              {name(p, i.worker)} · {i.title}
            </span>
            <ChevronRight size={15} />
          </button>
        ))}
    </div>
  )
}
