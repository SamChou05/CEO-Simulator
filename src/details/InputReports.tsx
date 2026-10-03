import { useState } from 'react'
import { identifier, timestamp } from '../../server/attempt-evidence.mjs'
import { checkoutObservation } from '../../server/move-source.mjs'
import { attemptCheck } from '../checks/attemptCheck'
import type { attemptReceipts } from '../deferredAttachments'
import type { Attempt, DetailProps } from '../types'
import { agentName } from './moveEndpoint'

type Props = Pick<DetailProps, 'p' | 'open'> & {
  attempt: Attempt
  commandTask?: string
  receipts: ReturnType<typeof attemptReceipts>
}

// Validate the original selection as a set. A gap can be deliberate and the
// task's current dependencies, owners and latest results can all be different.
function sources({ attempt, commandTask, receipts }: Props) {
  const run = receipts.confirmed(attempt.id)
  const refs = attempt.inputReports
  if (
    !run ||
    run.attempt !== attempt ||
    (commandTask && run.task.id !== commandTask) ||
    !Array.isArray(refs) ||
    !refs.length
  )
    return
  const omitted = attempt.moveNote?.omitResults ?? []
  if (!Array.isArray(omitted) || !omitted.every(identifier)) return
  const seen = new Set([run.task.id, ...omitted])
  let last = 0
  const rows = []
  for (const ref of refs) {
    if (
      !ref ||
      ![ref.id, ref.worker, ref.task, ref.attempt].every(identifier) ||
      !/^R[1-9]\d*$/.test(ref.id) ||
      typeof ref.truncated !== 'boolean' ||
      seen.has(ref.task)
    )
      return
    const number = Number(ref.id.slice(1))
    if (!Number.isSafeInteger(number) || number <= last) return
    last = number
    seen.add(ref.task)
    const source = receipts.confirmed(ref.attempt)
    const worker = receipts.worker(ref.worker)
    if (!source || source.task.id !== ref.task || !worker || source.attempt.worker !== ref.worker) return
    const { task, attempt: prior } = source
    if (
      prior.status !== 'completed' ||
      prior.endedAt == null ||
      !timestamp(prior.endedAt) ||
      prior.startedAt > prior.endedAt ||
      prior.endedAt > attempt.startedAt
    )
      return
    rows.push({ ref, worker, task, prior })
  }
  return rows
}

export function InputReports(props: Props) {
  const { p, open } = props
  const [expanded, setExpanded] = useState(false)
  const rows = expanded ? sources(props) : undefined
  return (
    <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>Prerequisite results at dispatch</summary>
      {expanded &&
        (!rows ? (
          <p className="rd-warn">Prerequisite records unavailable or ambiguous.</p>
        ) : (
          <div className="rd-stack rd-tight">
            <p className="rd-muted">
              These result excerpts went to this turn. Open a task for its source attempt. Checks apply to the
              source checkout.
            </p>
            {rows.map(({ ref, task, worker, prior }) => {
              const after = checkoutObservation(prior.after)
              const check = identifier(prior.checkRunId) && attemptCheck(task, prior)
              return (
                <div key={ref.id} className="rd-box rd-tight">
                  <div className="rd-inline rd-wrap">
                    <strong>{ref.id}</strong>
                    <button
                      type="button"
                      className="rd-link"
                      onClick={() =>
                        open({
                          kind: 'task',
                          id: task.id,
                          tab: 'attempt',
                          source: prior.id,
                          worker: worker.id,
                        })
                      }
                    >
                      <bdi>{task.title}</bdi>
                    </button>
                  </div>
                  <span>
                    <bdi>{agentName(p, worker)}</bdi>
                    {worker.archived && ' · Archived'}
                    {ref.truncated && ' · Excerpt shortened'}
                  </span>
                  <span className="rd-muted">
                    Source attempt <code>{prior.id}</code>
                  </span>
                  {after && (
                    <span className="rd-muted">
                      After work · {after.dirty ? 'Uncommitted changes' : 'Clean checkout'}
                      <code>{after.revision}</code>
                    </span>
                  )}
                  {check ? (
                    <div>
                      <button
                        type="button"
                        className="rd-link"
                        onClick={() => open({ kind: 'task', id: task.id, tab: 'checks', source: check.id })}
                      >
                        Passed before work · <bdi>{check.name}</bdi>
                      </button>
                      {check.revision !== after?.revision && <code>{check.revision}</code>}
                    </div>
                  ) : (
                    prior.checkRunId && <span className="rd-muted">Check record unavailable.</span>
                  )}
                </div>
              )
            })}
          </div>
        ))}
    </details>
  )
}
