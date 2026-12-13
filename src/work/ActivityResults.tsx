import { useLayoutEffect, useRef, useState } from 'react'
import type { activityLabels } from './activityLabels'
import { fullEventRows } from '../EventRow'
import type { Go } from '../Work'
import type { activityRows } from './projection'

// Search and filter the full project history, then render the newest matches
// first. Excess activity should not slow typing or opening a receipt.
export function ActivityResults({
  rows,
  labels,
  go,
  scope,
}: {
  rows: ReturnType<typeof activityRows>
  labels: ReturnType<typeof activityLabels>
  go: Go
  scope: string
}) {
  const pageSize = 100
  const [expanded, setExpanded] = useState<{ scope: string; limit: number }>()
  const limit = expanded?.scope === scope ? expanded.limit : pageSize
  const next = Math.min(pageSize, rows.length - limit)
  const last = useRef<Element | null>(null)
  useLayoutEffect(() => {
    const firstNew = last.current?.nextElementSibling
    last.current = null
    if (firstNew instanceof HTMLButtonElement && firstNew.isConnected) {
      firstNew.focus({ preventScroll: true })
      firstNew.scrollIntoView({ block: 'nearest' })
    }
  }, [limit])
  return (
    <>
      {rows.length > limit && (
        <div className="activity-count">
          Showing {limit} of {rows.length} events. Search includes older events.
        </div>
      )}
      {rows.slice(0, limit).map(fullEventRows(labels, go))}
      {rows.length > limit && (
        <button
          className="record inline"
          type="button"
          onClick={(event) => {
            last.current = event.currentTarget.previousElementSibling
            setExpanded({ scope, limit: limit + pageSize })
          }}
        >
          <span className="grow">
            Show {next} older {next === 1 ? 'event' : 'events'}
          </span>
          <small>
            {limit} of {rows.length}
          </small>
        </button>
      )}
    </>
  )
}
