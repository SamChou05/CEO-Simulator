import { useLayoutEffect, useRef, useState } from 'react'
import { useWakeAt } from '../attention/useAttention'
import type { Task, Worker } from '../types'
import { useQuotaUpdates } from '../usage/quotaObservation'
import { usePanel } from './context'
import { moveAdvice } from './moveAdvice'
import { moveEndpoint } from './moveEndpoint'

type Props = {
  task: Task
  startOpen?: boolean
  choose: (worker: Worker) => void
}

// This only fills the ordinary recipient picker. The developer still
// reviews the handoff and explicitly submits the existing reassign action.
export function MoveAdvicePanel({ task, choose, startOpen = false }: Props) {
  const { p, snapshot } = usePanel()
  const [changed, setChanged] = useState(false)
  const [expanded, setExpanded] = useState(startOpen)
  const panel = useRef<HTMLDetailsElement>(null)
  useLayoutEffect(() => {
    if (startOpen) panel.current?.scrollIntoView({ block: 'start' })
  }, [startOpen])
  useQuotaUpdates()
  const advice = moveAdvice(p, task, snapshot, Date.now())
  useWakeAt(advice?.until ?? Infinity)
  if (!advice) return null
  const { suggestion, wait, rows } = advice
  const endpoint = suggestion && moveEndpoint(p, snapshot, suggestion.to)
  return (
    <details
      ref={panel}
      className="rd-move-advice"
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>Compare agents on approved accounts</summary>
      <div className="rd-stack">
        {changed && (
          <p className="rd-warn" role="status">
            Availability changed. Review the latest comparison.
          </p>
        )}
        {suggestion && endpoint ? (
          <div className="rd-box rd-outline">
            <strong>
              <bdi>{endpoint.agent}</bdi> · <bdi>{suggestion.account}</bdi>
            </strong>
            <div>{suggestion.reason}</div>
            <div className="rd-muted">
              <bdi>{endpoint.branch}</bdi> · <bdi>{endpoint.cwd}</bdi>
            </div>
            <button
              type="button"
              className="rd-btn rd-mini"
              key={suggestion.stamp}
              onClick={() => {
                // A quota can expire between rendering and the next timer tick.
                const latest = moveAdvice(p, task, snapshot, Date.now())?.suggestion
                if (!latest || latest.stamp !== suggestion.stamp) {
                  setChanged(true)
                  return
                }
                choose(latest.to)
              }}
            >
              Review with {endpoint.agent}
            </button>
            <p className="rd-muted">Review the handoff before choosing Reassign task.</p>
          </div>
        ) : (
          <p>{wait || 'No idle match on the approved accounts.'}</p>
        )}
        {rows.length > 0 && (
          <dl>
            {rows.map((row) => (
              <div key={row.id}>
                <dt>
                  <bdi>{row.name}</bdi>
                </dt>
                <dd>{row.detail}</dd>
              </div>
            ))}
          </dl>
        )}
        <p className="rd-muted">
          Relay checks account preferences and file conflicts. Queues and prerequisites can still delay a
          start.
        </p>
      </div>
    </details>
  )
}
