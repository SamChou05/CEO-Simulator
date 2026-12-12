import { lazy, Suspense, useId, useState, type ReactNode } from 'react'
import { AppWindow, ArrowRight, RotateCw } from 'lucide-react'
import type { DetailProps, Issue, Task } from '../types'
import { type ReproCheck, useReproChecks } from './repro'
import { earlierTasks, unique, type ReviewPreview } from './taskReceipt'
import { actionKey, linkedRetest, retestSummary, verdict, type LinkedRetest } from './linkedRetests'

const ReviewChecks = lazy(() => import('./ReviewChecks'))

// Unmount both the disclosure and its consent when the last link goes away.
function Disclosure({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  const [expanded, expand] = useState(false)
  return (
    <details className="rd-output" onToggle={(event) => expand(event.currentTarget.open)}>
      <summary>{summary}</summary>
      {expanded && <Suspense fallback={<p>Loading checks…</p>}>{children}</Suspense>}
    </details>
  )
}

type Props = Pick<DetailProps, 'p' | 'open' | 'foreground'> & { task: Task; review?: Issue }

export function LinkedChecks({ p, task, open, review, foreground }: Props) {
  const store = useReproChecks(p.id)
  const [stale, setStale] = useState<ReproCheck>()
  const id = useId()
  const checks = store.checks.filter(
    (check) => check.taskId === task.id || (!review && earlierTasks(p, check).includes(task.id)),
  )
  if (!checks.length) return null
  if (!unique(p.tasks, task.id))
    return review ? (
      <p className="rd-muted" role="status">
        Preview evidence unavailable. The task link is ambiguous.
      </p>
    ) : null
  if ((stale && checks.includes(stale)) || !store.current())
    return (
      <p className="rd-muted rd-warn" role="status">
        Preview checks changed.{' '}
        {store.temporary
          ? 'The temporary copy in this tab conflicts with saved checks. Copy your notes from Preview before reloading.'
          : 'Review the latest check in Preview.'}
      </p>
    )

  function follow({ check, target }: LinkedRetest) {
    // The storage event for an edit in another tab may still be in flight.
    if (!store.current()) return setStale(check)
    setStale(undefined)
    if (check.taskId === task.id) {
      const next: ReviewPreview = {
        kind: 'preview',
        task: task.id,
        target: check.id,
        reviewedEdit: check.editVersion ?? 0,
        reviewTarget: target,
      }
      open(next)
    } else if (unique(p.tasks, check.taskId)) open({ kind: 'task', id: check.taskId })
  }

  const links = checks.map((check) => linkedRetest(p, task, check, review))
  const summary = retestSummary(task, links)
  const location = store.temporary ? 'This tab only' : 'This browser'
  if (review)
    return (
      <Disclosure
        summary={
          <>
            Preview evidence · {links.length === 1 ? '1 check' : links.length + ' checks'} · {location}
            <br />
            <span className="rd-name">{summary}</span>
          </>
        }
      >
        <ReviewChecks p={p} links={links} foreground={foreground} follow={follow} />
      </Disclosure>
    )

  return (
    <section className="rd-box rd-outline" aria-labelledby={id}>
      <div className="rd-inline rd-wrap">
        <AppWindow size={15} />
        <span id={id} className="rd-name">
          Preview checks
        </span>
        <span className="rd-muted">
          {location}
          {links.length === 1 && links[0].target && ' · Attempt ' + task.attempts?.length}
        </span>
      </div>
      {links.length > 1 && summary && <p className="rd-muted">{summary}</p>}
      {links.map((link, index) => {
        const { check, status } = link
        return (
          <div className="rd-inline" key={actionKey(link)}>
            <div className="rd-fill" id={id + '-' + index}>
              {check.annotation.label}
              <span className="rd-muted"> · {check.annotation.viewport.name}</span>
              <p className={status === 'fail' ? 'rd-muted rd-warn' : 'rd-muted'}>{verdict(p, task, link)}</p>
            </div>
            {unique(p.tasks, check.taskId) && (
              <button
                type="button"
                className="rd-btn rd-mini"
                aria-describedby={id + '-' + index}
                onClick={() => follow(link)}
              >
                {status === 'earlier' ? <ArrowRight size={13} /> : <RotateCw size={13} />}
                {status === 'earlier' ? 'View current task' : 'Retest fix'}
              </button>
            )}
          </div>
        )
      })}
    </section>
  )
}
