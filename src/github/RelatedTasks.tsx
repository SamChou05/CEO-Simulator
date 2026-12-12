import { useState } from 'react'
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react'
import { live, statuses } from '../model'
import type { Task, Worker } from '../types'
import './related.css'

const pageSize = 4

type Links = {
  tasks: Task[]
  workers: Worker[]
  onOpenTask?: (taskId: string) => void
}

export function RelatedTasks({ tasks, workers, onOpenTask }: Links) {
  const [start, setStart] = useState(0)
  if (!tasks.length) return null
  const offset = start < tasks.length ? start : 0
  return (
    <section className="gh-related" aria-label="Related tasks">
      <div className="gh-related-head">
        <h3>Related tasks</h3>
        {tasks.length > pageSize && (
          <>
            <button
              className="icon-btn"
              disabled={!offset}
              aria-label="Previous tasks"
              onClick={() => setStart(offset - pageSize)}
            >
              <ChevronLeft size={14} />
            </button>
            <span>
              {offset + 1}–{Math.min(offset + pageSize, tasks.length)} of {tasks.length}
            </span>
            <button
              className="icon-btn"
              disabled={offset + pageSize >= tasks.length}
              aria-label="Next tasks"
              onClick={() => setStart(offset + pageSize)}
            >
              <ChevronRight size={14} />
            </button>
          </>
        )}
      </div>
      {tasks.slice(offset, offset + pageSize).map((task) => {
        const owner = workers.find((worker) => worker.id === task.worker)
        const person = owner ? owner.name + (owner.archived ? ' (archived)' : '') : 'Owner unavailable'
        const content = (
          <>
            <strong title={task.title}>{task.title}</strong>
            <span title={person}>{person}</span>
            <span className="gh-related-status" data-state={task.status}>
              {statuses[task.status]}
            </span>
          </>
        )
        return onOpenTask ? (
          <button key={task.id} className="gh-related-row" onClick={() => onOpenTask(task.id)}>
            {content}
            <ChevronRight size={14} />
          </button>
        ) : (
          <div key={task.id} className="gh-related-row">
            {content}
          </div>
        )
      })}
    </section>
  )
}

type DraftActionProps = {
  tasks: Task[]
  disabled: boolean
  owner?: Worker
  draft: () => void
}

// Reconfirm if the target owner or the set of outstanding assignments changes.
export function DraftAction({ tasks, ...props }: DraftActionProps) {
  const unfinished = tasks.filter(live)
  const key = JSON.stringify([props.owner?.id, unfinished.map((t) => [t.id, t.worker])])
  return <ConfirmDraft key={key} count={unfinished.length} {...props} />
}

function ConfirmDraft({
  count,
  disabled,
  owner,
  draft,
}: Omit<DraftActionProps, 'tasks'> & { count: number }) {
  const [confirm, setConfirm] = useState(false)
  if (confirm && !disabled)
    return (
      <>
        <div className="gh-duplicate">
          <span role="status">
            {count === 1
              ? 'One unfinished task already links to this item.'
              : count + ' unfinished tasks already link to this item.'}
          </span>
          <button
            className="btn"
            onClick={() => {
              setConfirm(false)
              draft()
            }}
          >
            Draft separate task
          </button>
        </div>
        <button className="btn" autoFocus onClick={() => setConfirm(false)}>
          Cancel
        </button>
      </>
    )
  return (
    <button
      className="btn primary"
      disabled={disabled}
      title={owner ? 'Draft task for ' + owner.name : disabled ? 'Choose an active owner first' : undefined}
      onClick={() => (count ? setConfirm(true) : draft())}
    >
      <Plus size={15} /> Draft task
    </button>
  )
}
