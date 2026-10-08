import { useState } from 'react'
import { ChartNoAxesColumn, ChevronRight } from 'lucide-react'
import { attemptAccount } from '../../server/accounts/routing.mjs'
import { identifier } from '../../server/attempt-evidence.mjs'
import { attemptReceipts } from '../deferredAttachments'
import type { Panel } from '../types'
import { goalUsage, type GoalUsageRow } from '../usage/goalUsage.mjs'
import { TokenMix } from '../usage/TokenMix'
import { displayId, unique, uniqueById } from '../records'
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

// The current task already owns the history. Target only its visible panel,
// since other task frames can remain mounted below it in the navigation stack.
function revealAttempt(button: HTMLButtonElement, id: string) {
  const item = button
    .closest('.rd-body')
    ?.querySelector<HTMLElement>('.rd-evidence > article[data-attempt="' + CSS.escape(id) + '"]')
  const history = item?.closest('details')
  if (!item || !history) return
  history.open = true
  item.focus({ preventScroll: true })
  item.scrollIntoView({ block: 'start' })
}

function UsageDetails({ taskId }: { taskId: string }) {
  const { p, snapshot, open, panel: owner } = usePanel()
  const [limit, setLimit] = useState(5)
  const usage = goalUsage(p, taskId)
  if (!usage)
    return <p className="rd-muted">Goal unavailable. The original assignment could not be verified.</p>
  const { root, tokens, partial, confirmed, reported, unconfirmed, ambiguous, starts, rows } = usage
  const rootId = root.slice('task:'.length)
  const tasks = new Map(uniqueById(p.tasks).map((t) => [t.id, t.title]))
  const current = !p.activityStale && snapshot && unique(snapshot.projects, p.id) === p
  const receipts = attemptReceipts(p)
  const messages = new Map(uniqueById(p.messages).map((m) => [m.id, m]))
  // goalUsage already excludes duplicate Relay attempts and ambiguous records.
  // A historical message belongs to its recipient, never a task with the same ID.
  function source({ kind, id, attempt }: GoalUsageRow): Panel | undefined {
    const accountId = attemptAccount(attempt, receipts.worker(attempt.worker))
    if (!current || !identifier(id) || !accountId) return
    if (kind === 'message') {
      const message = messages.get(id)
      if (!message || message.to !== attempt.worker || (message.from && !receipts.worker(message.from)))
        return
      return { kind, id }
    }
    if (attempt.status !== 'completed' || !attempt.turn) return { kind, id }
    const run = receipts.confirmed(attempt.id)
    if (run?.task.id === id && run.attempt === attempt)
      return {
        kind,
        id,
        tab: 'attempt',
        source: attempt.id,
        worker: attempt.worker,
        expectedRun: { turn: attempt.turn, accountId },
      }
  }
  const labels = attemptLabels(p.workers, snapshot?.accounts ?? [])
  const short = displayId(rows.map((row) => row.attempt.id))
  return (
    <>
      {rootId !== taskId &&
        (current && identifier(rootId) ? (
          <button
            key={rootId}
            type="button"
            className="rd-link"
            onClick={() => open({ kind: 'task', id: rootId })}
          >
            <span>
              Whole goal · <bdi>{tasks.get(rootId)}</bdi>
            </span>
            <ChevronRight size={13} aria-hidden />
          </button>
        ) : (
          <p>
            Whole goal · <bdi>{tasks.get(rootId)}</bdi>
          </p>
        ))}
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
            const panel = source(row)
            const local = owner.kind === 'task' && kind === 'task' && id === owner.id
            const label = local
              ? 'Show in Run history'
              : kind === 'message'
                ? 'Open message receipt'
                : panel?.tab
                  ? 'Open task attempt'
                  : 'Open task'
            const content = (
              <span className="rd-fill">
                <span className="rd-inline rd-wrap rd-space">
                  <bdi>{agent}</bdi>
                  <strong>{confirmed ? reading(tokens, partial) : 'Unconfirmed'}</strong>
                </span>
                <span className="rd-muted">
                  <bdi>{account}</bdi> · {kind === 'task' ? <bdi>{tasks.get(id)}</bdi> : 'Message'} · Attempt{' '}
                  {number} · <bdi>#{short(attempt.id)}</bdi>
                </span>
              </span>
            )
            return (
              <li
                key={JSON.stringify([
                  kind,
                  id,
                  attempt.id,
                  attempt.worker,
                  attempt.accountId,
                  attempt.turn,
                  panel?.tab,
                ])}
              >
                {panel ? (
                  <button
                    type="button"
                    title={label}
                    onClick={(e) => (local ? revealAttempt(e.currentTarget, attempt.id) : open(panel))}
                  >
                    <span className="goal-usage-action">{label}</span>
                    {content}
                    <ChevronRight size={14} aria-hidden />
                  </button>
                ) : (
                  content
                )}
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
