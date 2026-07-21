import { useId, useState } from 'react'
import { AppWindow, RotateCw } from 'lucide-react'
import type { DetailProps, Project, Task } from '../types'
import { type ReproCheck, useReproChecks } from './repro'
import { taskReceiptState } from './taskReceipt'

function verdict(p: Project, check: ReproCheck) {
  const { result } = check
  if (!result) return 'Not retested'
  return taskReceiptState(p, check, result.receipt) === 'current'
    ? 'Manual ' + result.status + ' · Latest run'
    : 'Prior manual ' + result.status
}

type Props = Pick<DetailProps, 'p' | 'open'> & { task: Task }

export function LinkedChecks({ p, task, open }: Props) {
  const store = useReproChecks(p.id)
  const [stale, setStale] = useState<ReproCheck>()
  const id = useId()
  const links = store.checks.filter((check) => check.taskId === task.id)
  if (!task.id || !links.length || p.tasks.filter((t) => t.id === task.id).length !== 1) return null

  function retest(check: ReproCheck) {
    // The storage event for an edit in another tab may still be in flight.
    if (!store.current()) return setStale(check)
    setStale(undefined)
    open({ kind: 'preview', task: task.id, target: check.id })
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
            <p className="rd-muted">{verdict(p, check)}</p>
          </div>
          <button
            type="button"
            className="rd-btn rd-mini"
            aria-describedby={id + '-' + index}
            onClick={() => retest(check)}
          >
            <RotateCw size={13} />
            Retest fix
          </button>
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
