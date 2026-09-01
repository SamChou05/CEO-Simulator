import { ChevronRight, ClipboardList, Network, Plus } from 'lucide-react'
import { Avatar } from '../Avatar'
import { manualLead } from '../../server/manual-delegation.mjs'
import { assignment, by as byId, label as name } from '../model'
import type { Task } from '../types'
import { childRequests } from './leadReports'
import { LeadProgress } from './LeadProgress'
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
  const live = compact ? children.filter((t) => t.status !== 'cancelled') : []
  const count = live.filter((t) => t.status === 'completed').length
  const held = compact && live.length ? childRequests(p, task, live).byTask.size : 0
  const lead = manualLead(p, task)
  const candidates = lead ? p.workers.filter((w) => w.id !== task.worker && !w.archived) : []
  const next = candidates.find((w) => !assignment(p, w)) || candidates[0]
  if (!children.length && !lead) return null
  return (
    <div className="rd-stack rd-tight">
      <div className="rd-inline rd-wrap">
        <span className="rd-name rd-inline">
          <Network size={15} />
          Delegation
        </span>
        {compact && !!live.length && (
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
      {compact && !!live.length && (
        <div className="rd-progress">
          {live.map((t) => (
            <span
              key={t.id}
              data-status={t.status}
              title={(byId(p, t.worker)?.name || 'Unavailable agent') + ' · ' + t.status}
            />
          ))}
        </div>
      )}
      {compact && !!children.length && (
        <button
          className="rd-link"
          style={{ alignSelf: 'flex-start' }}
          onClick={() => open({ kind: 'task', id: task.id })}
        >
          {held ? held + (held === 1 ? ' task needs you' : ' tasks need you') : 'View delegated tasks'}
          <ChevronRight size={13} />
        </button>
      )}
      {!compact && children.length > 0 && <LeadProgress task={task} />}
    </div>
  )
}
