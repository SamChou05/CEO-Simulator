import { useState } from 'react'
import { ChartNoAxesColumn, ChevronRight } from 'lucide-react'
import { goalUsage } from '../usage/goalUsage.mjs'
import { TokenMix } from '../usage/TokenMix'
import { displayId, uniqueById } from '../records'
import { attemptLabels } from '../usage/taskAccounts'
import { usePanel } from './context'
import './GoalUsage.css'

function reading(tokens: number | undefined, partial: boolean, reported = false) {
  if (tokens == null) return 'Tokens unknown'
  const unit = tokens === 1 ? 'token' : 'tokens'
  return tokens.toLocaleString() + (reported ? ' reported ' : ' ') + unit + (partial ? ' (partial)' : '')
}

export function GoalUsage({ taskId }: { taskId: string }) {
  const [expanded, setExpanded] = useState(false)
  return (
    <details className="rd-deps" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>
        <ChartNoAxesColumn size={16} aria-hidden />
        Goal token usage
        <ChevronRight size={15} aria-hidden />
      </summary>
      {expanded && (
        <section className="rd-box" aria-label="Goal token usage">
          <UsageDetails taskId={taskId} />
        </section>
      )}
    </details>
  )
}

function UsageDetails({ taskId }: { taskId: string }) {
  const { p, snapshot } = usePanel()
  const [limit, setLimit] = useState(5)
  const usage = goalUsage(p, taskId)
  if (!usage)
    return <p className="rd-muted">Goal unavailable. The original assignment could not be verified.</p>
  const { root, tokens, partial, confirmed, reported, unconfirmed, ambiguous, starts, rows } = usage
  const rootId = root.slice('task:'.length)
  const tasks = new Map(uniqueById(p.tasks).map((t) => [t.id, t.title]))
  const labels = attemptLabels(p.workers, snapshot?.accounts ?? [])
  const short = displayId(rows.map((row) => row.attempt.id))
  return (
    <>
      {rootId !== taskId && (
        <p>
          Whole goal · <bdi>{tasks.get(rootId)}</bdi>
        </p>
      )}
      <strong>{reading(tokens, partial, true)}</strong>
      <p className="rd-muted">
        Includes retries, delegated work and linked message turns for this goal. Only confirmed turns with
        reported usage contribute tokens.
      </p>
      <p>
        {confirmed
          ? 'Confirmed turns with usage · ' + reported + ' of ' + confirmed
          : 'No confirmed turns recorded'}
        {starts != null &&
          ' · ' + starts.toLocaleString() + (starts === 1 ? ' recorded start' : ' recorded starts')}
      </p>
      {partial && tokens != null && (
        <p className="rd-muted">
          {starts == null
            ? 'Lifetime start count unavailable. Coverage is unverified.'
            : starts !== confirmed
              ? 'Recorded starts differ from confirmed turns.'
              : 'Some readings are incomplete or unavailable.'}
        </p>
      )}
      {!!(unconfirmed || ambiguous) && (
        <p className="rd-muted">
          Excluded · {unconfirmed} unconfirmed · {ambiguous} ambiguous
        </p>
      )}
      {tokens != null && <TokenMix workers={[usage]} total={tokens} />}
      {rows.length > 0 && (
        <ul className="goal-usage-runs" aria-label="Usage by attempt">
          {rows.slice(0, limit).map((row) => {
            const { kind, id, number, attempt, confirmed, tokens, partial } = row
            const { agent, account } = labels(row)
            return (
              <li key={attempt.id}>
                <div className="rd-inline rd-wrap rd-space">
                  <bdi>{agent}</bdi>
                  <strong>{confirmed ? reading(tokens, partial) : 'Unconfirmed'}</strong>
                </div>
                <span className="rd-muted">
                  <bdi>{account}</bdi> · {kind === 'task' ? <bdi>{tasks.get(id)}</bdi> : 'Message'} · Attempt{' '}
                  {number} · <bdi>#{short(attempt.id)}</bdi>
                </span>
              </li>
            )
          })}
        </ul>
      )}
      {rows.length > limit && (
        <button type="button" className="rd-link" onClick={() => setLimit(limit + 10)}>
          Show more attempts ({rows.length - limit} left)
        </button>
      )}
    </>
  )
}
