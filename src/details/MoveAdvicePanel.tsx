import { useLayoutEffect, useRef, useState } from 'react'
import { useWakeAt } from '../attention/useAttention'
import type { Task, Worker } from '../types'
import { useQuotaUpdates } from '../usage/quotaObservation'
import { usePanel } from './context'
import { moveAdvice, type MoveChoice } from './moveAdvice'
import { moveEndpoint } from './moveEndpoint'

type Props = {
  task: Task
  startOpen?: boolean
  choose: (worker: Worker) => void
}

function Recipient({
  to,
  choice,
  wait,
  review,
}: {
  to: Worker
  choice?: MoveChoice
  wait?: string
  review: (choice: MoveChoice) => void
}) {
  const { p, snapshot } = usePanel()
  const { agent, account, branch, cwd } = moveEndpoint(p, snapshot, to)
  return (
    <>
      <strong>
        <bdi>{agent}</bdi> · <bdi>{account}</bdi>
      </strong>
      <div>
        {to.role && (
          <>
            <bdi>{to.role}</bdi> ·{' '}
          </>
        )}
        {choice?.reason ?? wait}
      </div>
      <div className="rd-muted">
        <bdi>{branch}</bdi> · <bdi>{cwd}</bdi>
      </div>
      {choice && (
        <button type="button" className="rd-btn rd-mini" key={choice.stamp} onClick={() => review(choice)}>
          Review with {agent}
        </button>
      )}
    </>
  )
}

// This only fills the ordinary recipient picker. The developer still
// reviews the handoff and explicitly submits the existing reassign action.
export function MoveAdvicePanel({ task, choose, startOpen = false }: Props) {
  const { p, snapshot } = usePanel()
  const [changed, setChanged] = useState(false)
  const [expanded, setExpanded] = useState(startOpen)
  const [showOthers, setShowOthers] = useState(false)
  const panel = useRef<HTMLDetailsElement>(null)
  useLayoutEffect(() => {
    if (startOpen) panel.current?.scrollIntoView({ block: 'start' })
  }, [startOpen])
  useQuotaUpdates()
  const advice = moveAdvice(p, task, snapshot, Date.now())
  useWakeAt(advice?.until ?? Infinity)
  if (!advice) return null
  const { suggestion, wait, rows } = advice
  const others = rows.flatMap((row) => row.agents).filter((a) => a.to.id !== suggestion?.to.id)
  const idle = others.filter((a) => a.choice)
  const waiting = others.filter((a) => !a.choice)

  function review(choice: MoveChoice) {
    // Quota observations can expire between render and the next timer tick.
    // Never substitute a new recommendation for the agent the user chose.
    const fresh = moveAdvice(p, task, snapshot, Date.now())
    const latest = fresh?.rows.flatMap((row) => row.agents).find((a) => a.to.id === choice.to.id)?.choice
    if (!latest || latest.stamp !== choice.stamp) {
      setChanged(true)
      return
    }
    choose(latest.to)
  }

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
        {suggestion ? (
          <div className="rd-box rd-outline">
            <Recipient to={suggestion.to} choice={suggestion} review={review} />
            <p className="rd-muted">Review the handoff before choosing Reassign task.</p>
          </div>
        ) : (
          <p>{wait || 'No idle match on the approved accounts.'}</p>
        )}
        {others.length > 0 && (
          <details onToggle={(event) => setShowOthers(event.currentTarget.open)}>
            <summary>
              {suggestion ? 'Other matching agents' : 'Matching agents'} · {idle.length} idle
              {waiting.length > 0 && ' · ' + waiting.length + ' waiting'}
            </summary>
            {showOthers && (
              <ul className="rd-move-matches">
                {[...idle, ...waiting].map((agent) => (
                  <li className="rd-stack rd-tight" key={agent.to.id}>
                    <Recipient {...agent} review={review} />
                  </li>
                ))}
              </ul>
            )}
          </details>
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
