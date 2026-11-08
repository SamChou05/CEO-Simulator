import { ArrowLeft, Check, ChevronRight, Eye, EyeOff, RefreshCw, X } from 'lucide-react'
import type { Action, Worker } from '../types'
import { label, type Detail, type Item } from './model'
import { TrackingConflict } from './WatchReview'
import { Notice, Signal } from './Shared'
import { useTrackedRefresh } from './useTrackedRefresh'
import { acknowledgeWatch, changes, startWatch, watchLimit, type Watch } from './watch'
import type { Target, Tracking } from './useWatches'
import { reviewMark, sinceReview } from './reviewSince'
import './tracking.css'

export function TrackingButton({
  tracking,
  active,
  toggle,
}: {
  tracking: Tracking
  active: boolean
  toggle: () => void
}) {
  if (active)
    return (
      <button className="btn gh-tracked-toggle" onClick={toggle}>
        <ArrowLeft size={14} />
        All results
      </button>
    )
  const pending = tracking.records.filter((row) => row.current).length
  return (
    <button className="btn gh-tracked-toggle" onClick={toggle}>
      <Eye size={14} /> Tracked {pending ? <span>{pending} changed</span> : tracking.records.length}
    </button>
  )
}

function Deltas({ watch }: { watch: Watch }) {
  return (
    <span className="gh-deltas">
      {changes(watch).map((line) => (
        <span key={line}>{line}</span>
      ))}
    </span>
  )
}

function StorageHint() {
  return (
    <p className="gh-storage" role="status">
      Browser storage is unavailable. Changes to tracking will only last in this tab.
    </p>
  )
}

export function WatchList({
  act,
  repo,
  active,
  tracking,
  workers,
  items,
  choose,
}: {
  act: Action
  repo: string
  active: boolean
  tracking: Tracking
  workers: Worker[]
  items: Item[]
  choose: (target: Target, button: HTMLButtonElement) => void
}) {
  const refresh = useTrackedRefresh(tracking, items, repo, act, active)
  const records = [...tracking.records].sort((a, b) => Number(!!b.current) - Number(!!a.current))
  if (!records.length && tracking.conflict) return <TrackingConflict recovery={tracking.recovery} />
  if (!records.length)
    return (
      <Notice
        title="No tracked items"
        message="Open an issue or pull request, choose its owner and select Track locally."
      />
    )
  return (
    <>
      <div className="gh-tracked-hint">
        <div className="gh-tracked-bar">
          <strong>
            {records.length} tracked in this {tracking.temporary ? 'tab' : 'browser'}
          </strong>
          <button
            type="button"
            className="btn"
            disabled={refresh.stale || (!refresh.running && (tracking.conflict || refresh.waiting))}
            onClick={refresh.click}
          >
            {refresh.running ? <X size={14} /> : <RefreshCw size={14} />}
            {refresh.label}
          </button>
        </div>
        <label className="gh-monitor">
          <input
            type="checkbox"
            checked={refresh.monitoring}
            disabled={refresh.monitorDisabled}
            onChange={(e) => refresh.monitor(e.target.checked)}
          />
          Check every 2 minutes while Tracked is visible
        </label>
        <p role="status">
          {refresh.status ||
            `Read up to ${refresh.limit} items from GitHub at a time. Items outside the current results come first.`}
        </p>
        {tracking.conflict ? (
          <TrackingConflict recovery={tracking.recovery} />
        ) : (
          tracking.temporary && <StorageHint />
        )}
      </div>
      <div className="gh-scroll">
        {records.map((row) => {
          const owner = workers.find((w) => w.id === row.worker && !w.archived)
          const item = items.find((i) => i.kind === row.kind && i.number === row.number)
          const result = refresh.results[row.number]
          const latest = row.current ?? row.baseline
          const checksChanged = latest.checksState !== row.baseline.checksState
          const type = row.kind === 'pr' ? 'Pull request' : 'Issue'
          return (
            <div key={row.number} className="gh-tracked-row">
              <button className="gh-tracked-item" onClick={(e) => choose(row, e.currentTarget)}>
                <span>
                  <strong>
                    {item?.title || type} #{row.number}
                  </strong>
                  <span className="gh-owner-info">
                    {label(latest.state)} · {owner?.name || 'Owner unavailable'}
                    {!item && ' · Outside current results'}
                    {result === 'checked' && ' · Refreshed'}
                  </span>
                  <span className="gh-tracked-state">
                    {row.kind === 'pr' && !checksChanged && (
                      <>
                        {result === 'failed' ? 'Last known checks' : 'Checks'}
                        <Signal state={latest.checksState} fallback="No status" />
                      </>
                    )}
                    {result === 'partial' && (
                      <span className="gh-waiting">Partial read · Open for details</span>
                    )}
                    {result === 'failed' && (
                      <span className="gh-bad">Refresh failed · Last known status</span>
                    )}
                    {result === 'skipped' && <span className="gh-waiting">Skipped · Tracking changed</span>}
                  </span>
                  {row.current && <Deltas watch={row} />}
                </span>
                <ChevronRight size={15} />
              </button>
              <button
                className="icon-btn"
                disabled={tracking.conflict}
                aria-label={'Stop tracking #' + row.number}
                title="Stop tracking"
                onClick={() => tracking.remove(row)}
              >
                <EyeOff size={15} />
              </button>
            </div>
          )
        })}
      </div>
    </>
  )
}

export function TrackingControls({
  item,
  tracking,
  people,
  worker,
  choose,
  review,
}: {
  item: Detail
  tracking: Tracking
  people: Worker[]
  worker?: string
  choose: (id: string) => void
  review?: () => void
}) {
  const watch = tracking.find(item)
  const full = tracking.records.length >= watchLimit
  const hint = !people.length
    ? 'Add or restore an agent to track this item.'
    : !worker
      ? 'Owner unavailable. Choose an active agent to draft a task.'
      : !watch && full
        ? 'Stop tracking an item to free one of the ' + watchLimit + ' slots.'
        : watch
          ? 'Refresh manually to compare changes.'
          : ''
  return (
    <section className="gh-watch" aria-label="Local tracking">
      <div className="gh-watch-controls">
        <label>
          Owner
          <select
            aria-label="Tracking owner"
            title={people.find((person) => person.id === worker)?.name}
            value={worker || ''}
            disabled={!people.length}
            onChange={(e) => {
              const id = e.target.value
              choose(id)
              if (watch) tracking.put({ ...watch, worker: id })
            }}
          >
            {!worker && (
              <option value="" disabled>
                Choose agent
              </option>
            )}
            {people.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </label>
        {watch ? (
          <button className="btn" onClick={() => tracking.remove(item)}>
            <EyeOff size={14} />
            Stop tracking
          </button>
        ) : (
          <button
            className="btn"
            disabled={!worker || full}
            onClick={() => worker && tracking.put(startWatch(item, worker))}
          >
            <Eye size={14} />
            Track locally
          </button>
        )}
        {hint && <span>{hint}</span>}
      </div>
      {tracking.temporary && <StorageHint />}
      {watch?.current && (
        <div className="gh-changed">
          <div role="status">
            <strong>Unacknowledged changes</strong>
            <Deltas watch={watch} />
          </div>
          {review && (
            <button className="btn" onClick={review}>
              Review follow-up
            </button>
          )}
          <button className="btn" onClick={() => tracking.put(acknowledgeWatch(watch))}>
            <Check size={14} />
            Acknowledge
          </button>
        </div>
      )}
    </section>
  )
}

export function PersonalReview({
  item,
  at,
  watch,
  tracking,
  stale,
  priorMark,
}: {
  item: Detail
  at: Date
  watch: Watch
  tracking: Tracking
  stale: boolean
  priorMark?: string
}) {
  const now = reviewMark(item, at)
  const prior = watch.reviewed
  if (!now) return <p className="gh-partial">Refresh for a head revision before marking this PR reviewed.</p>
  const saved = JSON.stringify(prior)
  const marked = saved === JSON.stringify(now)
  // A mark made during this read can have the same head and rollup while
  // referring to a more complete review history in another tab.
  const outdated = stale || (prior && (prior.at > now.at || (!marked && saved !== priorMark)))
  const lines = prior && !outdated ? sinceReview(prior, now) : []
  const missingIds = !now.checkRunsHash || (prior && !prior.checkRunsHash)
  const limited =
    missingIds || !now.checks || !now.submissions || (prior && (!prior.checks || !prior.submissions))
  return (
    <section className="gh-personal" aria-label="Personal PR review">
      <div role="status">
        <strong>{prior ? 'Since your review' : 'Personal review'}</strong>
        {' · '}
        <code title={prior?.oid ?? now.oid}>{(prior?.oid ?? now.oid).slice(0, 8)}</code>
        {prior && <> · {new Date(prior.at).toLocaleString()}</>}
        {outdated ? (
          <div>Refresh this PR to compare a newer read.</div>
        ) : (
          <>
            {lines.length > 0 && (
              <div className="gh-deltas">
                {lines.map((line) => (
                  <span key={line}>{line}</span>
                ))}
              </div>
            )}
            {limited && (
              <div>
                Limited comparison ·{' '}
                {item.truncated !== false
                  ? 'This read is partial. Only the head can be marked.'
                  : missingIds && now.checks && (!prior || prior.checks)
                    ? 'At least one read lacks complete check IDs. Checks are compared by name and result only.'
                    : 'Check results or review submission details are missing.'}
              </div>
            )}
            {prior && !marked && !lines.length && !limited && (
              <div>No changes detected in the head, checks or submitted review metadata.</div>
            )}
            <div>
              {marked ? 'Marked reviewed' : 'Read ' + at.toLocaleString()}
              {' · '}
              {tracking.temporary ? 'This tab' : 'This browser'} only
            </div>
          </>
        )}
      </div>
      <button
        type="button"
        className="btn"
        key={saved}
        disabled={marked || outdated}
        onClick={() => tracking.put({ ...watch, reviewed: now })}
      >
        <Check size={14} /> Mark reviewed
      </button>
    </section>
  )
}
