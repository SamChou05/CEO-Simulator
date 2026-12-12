import { useMemo, useState } from 'react'
import { Network } from 'lucide-react'
import { AttemptMeter } from '../details/AttemptMeter'
import type { DetailProps } from '../types'
import { validStart } from './modelHistory'
import { attemptLabels, crossAccountTasks, taskReadings, type AccountTask } from './taskAccounts'
import './CrossAccountUsage.css'

type Props = Pick<DetailProps, 'p' | 'snapshot' | 'open'>
const pageSize = 6

function Attempts({ group, p, snapshot, open }: Props & { group: AccountTask }) {
  const { rows, task, skipped, accounts } = group
  const { confirmed, tokens, partial } = taskReadings(group)
  const labels = useMemo(
    () => attemptLabels(p.workers, snapshot?.accounts ?? []),
    [p.workers, snapshot?.accounts],
  )
  const [page, setPage] = useState(0)
  const current = Math.min(page, Math.ceil(rows.length / pageSize) - 1)
  const first = current * pageSize
  const shown = rows.slice(first, first + pageSize)
  return (
    <>
      <button type="button" onClick={() => open({ kind: 'task', id: task.id })}>
        <Network size={14} aria-hidden />
        <span>Open task · {task.title}</span>
      </button>
      <p role="status">
        {accounts} known accounts · {confirmed} of {rows.length} attempts confirmed ·{' '}
        {tokens == null
          ? 'Tokens unknown'
          : tokens.toLocaleString() + ' reported tokens' + (partial ? ' (partial)' : '')}
      </p>
      {!!skipped && (
        <p>
          Excluded {skipped} {skipped === 1 ? 'record' : 'records'} with missing or duplicate IDs.
        </p>
      )}
      {rows.length > pageSize && (
        <div className="usage-attempt-pages">
          <span>
            Showing {first + 1}–{first + shown.length} of {rows.length}
          </span>
          <button type="button" disabled={!current} onClick={() => setPage(current - 1)}>
            Previous
          </button>
          <button
            type="button"
            disabled={first + shown.length >= rows.length}
            onClick={() => setPage(current + 1)}
          >
            Next
          </button>
        </div>
      )}
      <ol aria-label="Task attempts" start={first + 1}>
        {shown.map((row) => {
          const { attempt: a, confirmed, number } = row
          const { agent, account, run } = labels(row)
          // A lost end cannot establish a complete reading, even if older
          // snapshots omitted the per-meter partial flag.
          const display =
            a.meter && (a.status === 'interrupted' || a.meter.timePartial)
              ? { ...a, meter: { ...a.meter, partial: true } }
              : a
          return (
            <li key={a.id}>
              <div>
                <strong>
                  Attempt {number} · {a.status || 'Status unknown'}
                </strong>
                {a.recoveredAt != null && ' (recovered)'} ·{' '}
                {validStart(a.startedAt) ? new Date(a.startedAt).toLocaleString() : 'Start time unknown'}
              </div>
              <div>
                <bdi>{agent}</bdi> · <bdi>{account}</bdi>
              </div>
              <p>
                {a.settings ? (
                  <>
                    {a.settings.model || 'Model unspecified'} ·{' '}
                    {a.settings.effort ? a.settings.effort + ' effort' : 'Effort unspecified'}
                  </>
                ) : (
                  'Settings unknown'
                )}
              </p>
              {confirmed ? (
                <AttemptMeter attempt={display} run={run} />
              ) : (
                <p>Turn unconfirmed · Usage unknown</p>
              )}
            </li>
          )
        })}
      </ol>
      <p>
        Only confirmed task attempts contribute to this subtotal. Message turns are separate. Counts already
        overlap project totals and may be low after interruptions.
      </p>
    </>
  )
}

export default function CrossAccountUsage({ p, open, snapshot }: Props) {
  const groups = useMemo(() => crossAccountTasks(p), [p.demo, p.tasks, p.messages, p.workers])
  const [id, select] = useState('')

  if (!groups.length) return null
  const selected = groups.find((g) => g.task.id === id)
  return (
    <details
      className="usage-cross-accounts"
      onToggle={(e) => select(e.currentTarget.open ? groups[0].task.id : '')}
    >
      <summary>Tasks across accounts · {groups.length}</summary>
      {id && (
        <>
          {(groups.length > 1 || !selected) && (
            <label>
              Task
              <select value={id} onChange={(e) => select(e.target.value)}>
                {!selected && (
                  <option disabled value={id}>
                    Task no longer available
                  </option>
                )}
                {groups.map(({ task }) => (
                  <option key={task.id} value={task.id}>
                    {task.title} · {task.id}
                  </option>
                ))}
              </select>
            </label>
          )}
          {selected && (
            <Attempts key={selected.task.id} p={p} open={open} snapshot={snapshot} group={selected} />
          )}
        </>
      )}
    </details>
  )
}
