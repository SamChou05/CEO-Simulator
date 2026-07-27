import { useId, useState } from 'react'
import { AppWindow, ArrowRight, RotateCw } from 'lucide-react'
import type { DetailProps, Project, Task } from '../types'
import { type ReproCheck, useReproChecks } from './repro'
import { captureTaskReceipt, earlierTasks, recordedRun, taskReceiptState, unique } from './taskReceipt'

function verdict(p: Project, check: ReproCheck, task: Task) {
  const { result } = check
  if (check.taskId !== task.id) {
    const run = recordedRun(p, check)
    return result && run?.task === task.id
      ? 'Earlier feedback · Manual ' + result.status + ' · Turn ' + run.turn
      : 'Earlier feedback task'
  }
  if (!result) return 'Not retested'
  if (taskReceiptState(p, check, result.receipt) === 'current')
    return 'Manual ' + result.status + ' · Latest run'
  if (!captureTaskReceipt(p, check))
    return (result.receipt ? 'Prior manual ' : 'Manual ') + result.status + ' · No verified current run'
  return 'Prior manual ' + result.status + ' · Awaiting retest'
}

type Props = Pick<DetailProps, 'p' | 'open'> & { task: Task }

export function LinkedChecks({ p, task, open }: Props) {
  const store = useReproChecks(p.id)
  const [stale, setStale] = useState<ReproCheck>()
  const id = useId()
  const links = store.checks.filter(
    (check) => check.taskId === task.id || earlierTasks(p, check).includes(task.id),
  )
  if (!links.length || !unique(p.tasks, task.id)) return null

  function follow(check: ReproCheck) {
    // The storage event for an edit in another tab may still be in flight.
    if (!store.current()) return setStale(check)
    setStale(undefined)
    if (check.taskId === task.id) open({ kind: 'preview', task: task.id, target: check.id })
    else if (unique(p.tasks, check.taskId)) open({ kind: 'task', id: check.taskId })
  }

  return (
    <section className="rd-box rd-outline" aria-labelledby={id}>
      <div className="rd-inline rd-wrap">
        <AppWindow size={15} />
        <span id={id} className="rd-name">
          Preview checks
        </span>
        <span className="rd-muted">This browser</span>
      </div>
      {links.map((check, index) => (
        <div className="rd-inline" key={check.id}>
          <div className="rd-fill" id={id + '-' + index}>
            {check.annotation.label}
            <span className="rd-muted"> · {check.annotation.viewport.name}</span>
            <p className="rd-muted">{verdict(p, check, task)}</p>
          </div>
          {unique(p.tasks, check.taskId) && (
            <button
              type="button"
              className="rd-btn rd-mini"
              aria-describedby={id + '-' + index}
              onClick={() => follow(check)}
            >
              {check.taskId === task.id ? <RotateCw size={13} /> : <ArrowRight size={13} />}
              {check.taskId === task.id ? 'Retest fix' : 'View current task'}
            </button>
          )}
        </div>
      ))}
      {stale && links.includes(stale) && (
        <p role="status" className="rd-muted">
          Preview checks changed. Review the latest check in Preview.
        </p>
      )}
    </section>
  )
}
