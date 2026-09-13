import { checkoutObservation } from '../../server/move-source.mjs'
import { unique } from '../records'
import type { Task } from '../types'
import { usePanel } from './context'

export type CommitEvidence = {
  worker?: string
  attempt?: string
  revision?: string
  base?: string
  move?: { version: string; branch: string }
  differences?: number[]
}

export function matchesMove(task: Task, item: CommitEvidence) {
  const pin = task.moveCommit
  if (!pin || !task.assignmentVersion || !item.move) return false
  const attempt = unique(task.attempts ?? [], pin.attempt)
  return (
    task.status === 'waiting' &&
    pin.worker === task.worker &&
    !!attempt &&
    ['interrupted', 'failed'].includes(attempt.status) &&
    item.worker === attempt.worker &&
    item.attempt === attempt.id &&
    item.move.version === task.assignmentVersion &&
    item.move.branch === pin.branch &&
    item.revision === pin.revision &&
    item.base === pin.base &&
    (item.differences === undefined ||
      (Array.isArray(item.differences) &&
        item.differences.every((i) => Number.isInteger(i) && i >= 0 && i < pin.files.length)))
  )
}

export function MoveInspection({ task, differences }: { task: Task; differences?: number[] }) {
  const { p } = usePanel()
  const pin = task.moveCommit
  if (!pin) return null
  const attempts = task.attempts ?? []
  const source = unique(attempts, pin.attempt)
  if (!source) return null
  const worker = unique(p.workers, source.worker)
  return (
    <>
      <p>
        Source ·{' '}
        <bdi>
          {worker?.name || 'Unavailable agent'} ({source.worker})
        </bdi>{' '}
        · Run {attempts.indexOf(source) + 1} · {source.status}
      </p>
      <span className="rd-muted">
        {checkoutObservation(source.after)?.revision === pin.revision
          ? 'Recorded at the end of this run.'
          : 'Source checkout revision selected during reassignment.'}{' '}
        Required on <bdi>{pin.branch}</bdi>.
      </span>
      <details className="cr-recorded">
        <summary>Required files · {pin.count}</summary>
        <div className="rd-stack rd-tight">
          <span>
            Source attempt <code>{pin.attempt}</code>
          </span>
          <span>
            Common ancestor <code dir="ltr">{pin.base}</code>
          </span>
          <p>
            {differences
              ? 'Compared with the destination commit. Local edits are excluded.'
              : 'Reviewed file list only. No file comparison available.'}
          </p>
          {pin.files.map((file, i) => (
            <div key={file}>
              <code className="rd-copy" dir="ltr">
                {/[\x00-\x1f\x7f]/.test(file) ? JSON.stringify(file) : file}
              </code>
              {differences && <span>{differences.includes(i) ? ' · Differs' : ' · Matches'}</span>}
            </div>
          ))}
          {pin.count > pin.files.length && <span>{pin.count - pin.files.length} more paths not shown</span>}
        </div>
      </details>
    </>
  )
}
