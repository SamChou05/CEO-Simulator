import { ArrowLeft, Check, ChevronRight, Eye, EyeOff } from 'lucide-react'
import type { Worker } from '../types'
import { label, type Detail, type Item } from './model'
import { Notice } from './Shared'
import { acknowledgeWatch, changes, startWatch, watchLimit, type Watch } from './watch'
import type { Target, Tracking } from './useWatches'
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
  tracking,
  workers,
  items,
  choose,
}: {
  tracking: Tracking
  workers: Worker[]
  items: Item[]
  choose: (target: Target, button: HTMLButtonElement) => void
}) {
  const records = [...tracking.records].sort((a, b) => Number(!!b.current) - Number(!!a.current))
  if (!records.length)
    return (
      <Notice
        title="No tracked items"
        message="Open an issue or pull request, choose its owner and select Track locally."
      />
    )
  return (
    <div className="gh-scroll">
      <div className="gh-tracked-hint">
        <strong>
          {records.length} tracked in this {tracking.temporary ? 'tab' : 'browser'}
        </strong>
        <p>Refresh compares items on the current results page. Open any item to check its latest details.</p>
        {tracking.temporary && <StorageHint />}
      </div>
      {records.map((row) => {
        const owner = workers.find((w) => w.id === row.worker && !w.archived)
        const item = items.find((i) => i.kind === row.kind && i.number === row.number)
        const type = row.kind === 'pr' ? 'Pull request' : 'Issue'
        return (
          <div key={row.number} className="gh-tracked-row">
            <button className="gh-tracked-item" onClick={(e) => choose(row, e.currentTarget)}>
              <span>
                <strong>
                  {item?.title || type} #{row.number}
                </strong>
                <span className="gh-owner-info">
                  {label((row.current ?? row.baseline).state)} · {owner?.name || 'Owner unavailable'}
                  {!item && ' · Outside current results'}
                </span>
                {row.current && <Deltas watch={row} />}
              </span>
              <ChevronRight size={15} />
            </button>
            <button
              className="icon-btn"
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
