import { lazy, Suspense, useId, useState, type ReactNode } from 'react'
import { AppWindow, ArrowRight, RotateCw } from 'lucide-react'
import type { DetailProps, Issue, Project, Task } from '../types'
import { type ReproCheck, useReproChecks } from './repro'
import {
  captureTaskReceipt,
  resolveRetest,
  earlierTasks,
  recordedRun,
  taskReceiptState,
  unique,
  type ReviewPreview,
  type TaskReceipt,
} from './taskReceipt'

const ReviewChecks = lazy(() => import('./ReviewChecks'))

// Unmount both the disclosure and its consent when the last link goes away.
function Disclosure({ count, children }: { count: number; children: ReactNode }) {
  const [expanded, expand] = useState(false)
  return (
    <details className="rd-output" onToggle={(event) => expand(event.currentTarget.open)}>
      <summary>Preview evidence · {count === 1 ? '1 check' : count + ' checks'} · This browser</summary>
      {expanded && <Suspense fallback={<p>Loading checks…</p>}>{children}</Suspense>}
    </details>
  )
}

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
  const target = resolveRetest(p, check)
  if (target?.conflict) return 'Prior manual ' + result.status + ' · Checkout mismatch'
  if (!target?.receipt)
    return (result.receipt ? 'Prior manual ' : 'Manual ') + result.status + ' · No verified current run'
  return 'Prior manual ' + result.status + ' · Awaiting retest'
}

type Props = Pick<DetailProps, 'p' | 'open' | 'foreground'> & { task: Task; review?: Issue }

export function LinkedChecks({ p, task, open, review, foreground }: Props) {
  const store = useReproChecks(p.id)
  const [stale, setStale] = useState<ReproCheck>()
  const id = useId()
  const links = store.checks.filter(
    (check) => check.taskId === task.id || (!review && earlierTasks(p, check).includes(task.id)),
  )
  if (!links.length) return null
  if (!unique(p.tasks, task.id))
    return review ? (
      <p className="rd-muted" role="status">
        Preview evidence unavailable. The task link is ambiguous.
      </p>
    ) : null

  function follow(check: ReproCheck, reviewTarget?: TaskReceipt | null) {
    // The storage event for an edit in another tab may still be in flight.
    if (!store.current()) return setStale(check)
    setStale(undefined)
    if (check.taskId === task.id) {
      const next: ReviewPreview = {
        kind: 'preview',
        task: task.id,
        target: check.id,
        reviewedEdit: check.editVersion ?? 0,
        reviewTarget: (review ? reviewTarget : captureTaskReceipt(p, check)) ?? null,
      }
      open(next)
    } else if (unique(p.tasks, check.taskId)) open({ kind: 'task', id: check.taskId })
  }

  if (review)
    return (
      <Disclosure count={links.length}>
        <ReviewChecks
          p={p}
          issue={review}
          checks={links}
          foreground={foreground}
          temporary={store.temporary}
          stale={() => (!!stale && links.includes(stale)) || !store.current()}
          follow={follow}
        />
      </Disclosure>
    )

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
