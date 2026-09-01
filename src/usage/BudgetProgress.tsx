import { ChevronRight, MessagesSquare, Network } from 'lucide-react'
import { Avatar } from '../Avatar'
import type { DetailProps } from '../types'
import type { Limits } from './Limits'
import type { ProgressRow } from './Usage'
import { nearLimit } from './progress.mjs'
import './BudgetProgress.css'

type Shared = { limits: Limits; open: DetailProps['open'] }

function Counter({ label, used, limit }: { label: string; used: number; limit: number }) {
  const value = used.toLocaleString()
  const cap = limit.toLocaleString()
  return (
    <div
      className="budget-progress-count"
      data-attention={limit > 0 && (used >= limit || nearLimit(used, limit))}
    >
      <div>
        <span>{label}</span>
        <span>
          <strong>{value}</strong>
          {limit ? ' / ' + cap : ' · No cap'}
        </span>
      </div>
      {limit > 0 && (
        <div
          className="budget-progress-meter"
          role="meter"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={limit}
          aria-valuenow={Math.min(used, limit)}
          aria-valuetext={value + ' of ' + cap + ' used'}
        >
          <span style={{ width: Math.min(used / limit, 1) * 100 + '%' }} />
        </div>
      )}
    </div>
  )
}

export function BudgetSource({
  row,
  open,
  ledger = false,
}: Pick<Shared, 'open'> & { row: ProgressRow; ledger?: boolean }) {
  const { task, message, owner } = row
  const title = task?.title ?? message?.text
  const state = row.atLimit ? 'At limit' : row.near ? 'Near limit' : 'Active'
  const target = task
    ? { kind: 'task', id: task.id }
    : message
      ? { kind: 'message', id: message.id }
      : undefined
  return (
    <div className="budget-progress-source">
      {target ? (
        <button
          type="button"
          className="budget-progress-title"
          aria-label={'Open ' + target.kind + ' ' + title}
          onClick={() => open(target)}
        >
          {task ? <Network size={14} /> : <MessagesSquare size={14} />}
          <span title={title}>{title}</span>
        </button>
      ) : (
        <strong>Unlinked work</strong>
      )}
      <div className="budget-progress-meta">
        {owner && (
          <button
            type="button"
            aria-label={'Open owner ' + owner.name}
            onClick={() => open({ kind: 'thread', id: owner.id })}
          >
            <Avatar skin={owner.skin} size={17} />
            <span title={owner.name}>{owner.name}</span>
          </button>
        )}
        {row.highlight && <span data-attention={row.atLimit || row.near}>{state}</span>}
        {ledger && row.held && <span data-attention="true">On hold</span>}
      </div>
    </div>
  )
}

export function ProgressItem({ row, limits, open }: Shared & { row: ProgressRow }) {
  const { root, task, message } = row
  return (
    <div className="budget-progress-item">
      <div
        className="budget-progress-grid"
        role="group"
        aria-label={task?.title ?? message?.text ?? 'Unlinked work'}
      >
        <BudgetSource row={row} open={open} />
        <Counter label="Turns" used={root.turns} limit={limits.turns} />
        <Counter label="Peer turns" used={root.peer} limit={limits.peer} />
      </div>
      {row.ceiling && <Counter label="Lifetime starts" used={root.total} limit={row.ceiling} />}
    </div>
  )
}

export default function BudgetProgress({
  rows,
  limits,
  open,
  showAll,
}: Shared & { rows: ProgressRow[]; showAll: () => void }) {
  if (!rows.length) return null
  return (
    <section className="budget-progress" aria-label="Budget progress">
      <div className="budget-progress-heading">
        <h3>Budget progress</h3>
        <button type="button" onClick={showAll}>
          View all budgets <ChevronRight size={14} />
        </button>
      </div>
      {rows.slice(0, 3).map((row) => (
        <ProgressItem key={row.root.root} row={row} limits={limits} open={open} />
      ))}
      <p>Turns include peer turns. Near limit means at least 80% used or one turn left.</p>
    </section>
  )
}
