import { useLayoutEffect, useRef, type ReactNode, type Ref } from 'react'
import { ChevronRight } from 'lucide-react'
import type { Project } from '../types'
import type { CheckRun } from './types'
import './history.css'

const status = {
  running: 'Running',
  passed: 'Passed',
  failed: 'Failed',
  timedOut: 'Timed out',
  cancelled: 'Cancelled',
  stale: 'Stale',
  interrupted: 'Interrupted',
}

function output(stream: CheckRun['stdout']) {
  if (!stream) return
  return (
    <>
      {stream.bytes.toLocaleString()} {stream.bytes === 1 ? 'byte' : 'bytes'}
      <span className="rd-muted"> · Digest</span>
      <code>{stream.digest}</code>
    </>
  )
}

function Run({ p, run, target }: { p: Project; run: CheckRun; target?: Ref<HTMLElement> }) {
  const owner = p.workers.find((w) => w.id === run.worker)
  const started = new Date(run.startedAt)
  const fields: [string, ReactNode][] = [
    ['Source', run.source],
    ['Agent', owner && owner.name !== run.worker ? owner.name + ' · ' + run.worker : run.worker],
    ['Checkout', <code>{run.cwd}</code>],
    ['Branch', run.branch],
    ['Revision', <code>{run.revision}</code>],
    ['Started', started.toISOString()],
    ['Ended', run.endedAt != null ? new Date(run.endedAt).toISOString() : undefined],
    ['Exit code', run.code],
    ['Signal', run.signal],
    ['Stdout', output(run.stdout)],
    ['Stderr', output(run.stderr)],
    ['Run ID', <code>{run.id}</code>],
  ]
  return (
    <details className="tc-run">
      <summary ref={target} className="rd-inline" data-check-run={run.id}>
        <ChevronRight size={14} aria-hidden="true" />
        <span className="rd-fill">
          <span className="rd-inline">
            <strong className="rd-fill">{run.name}</strong>
            <span className="rd-pill" data-status={run.status}>
              {status[run.status]}
            </span>
          </span>
          <span className="rd-muted">
            {owner?.name || run.worker} ·{' '}
            {started.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
            {run.revision && ' · ' + run.revision.slice(0, 8)}
          </span>
          {run.reason && <span className="tc-reason">{run.reason}</span>}
        </span>
      </summary>
      <dl>
        {fields.map(
          ([label, value]) =>
            value != null &&
            value !== '' && (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ),
        )}
      </dl>
    </details>
  )
}

export function RunHistory({
  p,
  runs,
  focusRun,
  children,
}: {
  p: Project
  runs: CheckRun[]
  focusRun?: string
  children?: ReactNode
}) {
  const target = useRef<HTMLElement>(null)
  const revealed = useRef(false)
  // Snapshot updates must not reopen a closed row or steal keyboard focus.
  useLayoutEffect(() => {
    const summary = target.current
    const detail = summary?.closest('details')
    if (!summary || !detail || revealed.current) return
    revealed.current = true
    if (detail.parentElement instanceof HTMLDetailsElement) detail.parentElement.open = true
    detail.open = true
    summary.focus({ preventScroll: true })
    summary.scrollIntoView({ block: 'center', inline: 'nearest' })
  }, [])
  // Append order determines which run is current, even when timestamps tie.
  const latest = runs.at(-1)
  if (!latest) return null
  const older = runs.slice(0, -1).reverse()
  const row = (run: CheckRun) => (
    <Run key={run.id} run={run} p={p} target={run.id === focusRun ? target : undefined} />
  )
  return (
    <section className="tc-history" aria-label="Check run history">
      <span className="rd-muted">Latest run</span>
      {row(latest)}
      {children}
      {older.length > 0 && (
        <details>
          <summary className="rd-inline">
            <ChevronRight size={14} aria-hidden="true" />
            Earlier runs ({older.length})
          </summary>
          {older.map(row)}
        </details>
      )}
    </section>
  )
}
