import { useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react'
import { statuses } from '../model'
import type { Worker } from '../types'
import { taskOwner, type linkedTasks } from './taskLinks'
import './related.css'

const pageSize = 4

type Links = {
  work: ReturnType<typeof linkedTasks>
  workers: Worker[]
  onOpenTask?: (taskId: string) => void
  openMission: (id: string) => void
}

function RelatedPage<T>({
  kind,
  rows,
  children,
}: {
  kind: 'tasks' | 'missions'
  rows: T[]
  children: (row: T) => ReactNode
}) {
  const [start, setStart] = useState(0)
  if (!rows.length) return null
  const offset = start < rows.length ? start : 0
  const label = 'Related ' + kind
  return (
    <section className="gh-related" aria-label={label}>
      <div className="gh-related-head">
        <h3>{label}</h3>
        {rows.length > pageSize && (
          <>
            <button
              className="icon-btn"
              disabled={!offset}
              aria-label={'Previous ' + kind}
              onClick={() => setStart(offset - pageSize)}
            >
              <ChevronLeft size={14} />
            </button>
            <span>
              {offset + 1}–{Math.min(offset + pageSize, rows.length)} of {rows.length}
            </span>
            <button
              className="icon-btn"
              disabled={offset + pageSize >= rows.length}
              aria-label={'Next ' + kind}
              onClick={() => setStart(offset + pageSize)}
            >
              <ChevronRight size={14} />
            </button>
          </>
        )}
      </div>
      {rows.slice(offset, offset + pageSize).map(children)}
    </section>
  )
}

export function RelatedTasks({ work, workers, onOpenTask, openMission }: Links) {
  return (
    <>
      <RelatedPage kind="missions" rows={work.missions}>
        {(run) => {
          const detail = [
            run.unfinished && run.unfinished + ' unfinished',
            run.unavailable && run.unavailable + ' unavailable',
            run.done && run.done + ' completed',
            run.cancelled && run.cancelled + ' cancelled',
          ]
            .filter(Boolean)
            .join(' · ')
          return (
            <button
              key={run.id}
              className="gh-related-row gh-related-run"
              onClick={() => openMission(run.id)}
            >
              <strong title={run.name}>{run.name}</strong>
              <span>{run.timestamp}</span>
              <span>{detail}</span>
              <ChevronRight size={14} />
            </button>
          )
        }}
      </RelatedPage>
      <RelatedPage kind="tasks" rows={work.tasks}>
        {(task) => {
          const person = taskOwner(workers, task.worker)
          const run = work.taskRuns.get(task.id)
          const content = (
            <>
              <strong title={task.title}>
                {task.title}
                {run && <small title={run}>{run}</small>}
              </strong>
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
        }}
      </RelatedPage>
    </>
  )
}

type DraftActionProps = {
  count: number
  disabled: boolean
  owner?: Worker
  draft: () => void
}

// Reconfirm if the target owner or the set of outstanding assignments changes.
export function DraftAction({ scope, ...props }: DraftActionProps & { scope: string }) {
  return <ConfirmDraft key={JSON.stringify([props.owner?.id, scope])} {...props} />
}

function ConfirmDraft({ count, disabled, owner, draft }: DraftActionProps) {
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
