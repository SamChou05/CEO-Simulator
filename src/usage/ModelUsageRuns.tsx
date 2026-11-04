import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, MessagesSquare, Network } from 'lucide-react'
import { useWakeAt } from '../attention/useAttention'
import { AttemptMeter } from '../details/AttemptMeter'
import type { DetailProps, Worker } from '../types'
import { TokenMix } from './TokenMix'
import {
  selectRuns,
  validStart,
  type Model,
  type ModelRun,
  type RunFilter,
  type Selection,
} from './modelHistory'

const pageSize = 6
const origins = {
  task: 'Task',
  peer: 'Peer message',
  requested: 'Requested separate update',
  message: 'Other message',
}

type Props = Pick<DetailProps, 'open'> & {
  rows: [string, Model][]
  workers: Worker[]
  runs: ModelRun[]
  initial: Selection
  back: () => void
}

function agents(workers: Worker[]) {
  const byId = new Map<string, Worker | undefined>()
  const names = new Set<string>()
  const duplicates = new Set<string>()
  for (const worker of workers) {
    byId.set(worker.id, byId.has(worker.id) ? undefined : worker)
    if (names.has(worker.name)) duplicates.add(worker.name)
    names.add(worker.name)
  }
  return (id: string) => {
    const worker = byId.get(id)
    if (!worker) return { name: 'Agent unavailable' }
    const suffix = duplicates.has(worker.name) ? ' (' + id + ')' : ''
    return { name: worker.name + suffix + (worker.archived ? ' (archived)' : ''), run: worker.run }
  }
}

function rangeLabel(first: number, total: number) {
  if (!total) return 'No confirmed runs match these filters.'
  if (total === 1) return '1 confirmed run'
  const count = total.toLocaleString() + ' confirmed runs'
  if (total <= pageSize) return count
  return (
    (first + 1).toLocaleString() + '–' + Math.min(first + pageSize, total).toLocaleString() + ' of ' + count
  )
}

export function ModelUsageRuns({ rows, workers, runs, initial, open, back }: Props) {
  const [filter, setFilter] = useState<RunFilter>({
    ...initial,
    days: 0,
    order: 'tokens',
  })
  const [page, setPage] = useState(0)
  const backButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    backButton.current?.focus()
  }, [])

  const agent = useMemo(() => agents(workers), [workers])
  const date = useMemo(
    () => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
    [],
  )
  const models = new Map(rows)
  const levels = new Set<string>()
  for (const [key, model] of rows) {
    if (filter.model && key !== filter.model) continue
    for (const level of model.efforts.keys()) levels.add(level)
  }
  if (filter.effort !== undefined) levels.add(filter.effort)
  const now = filter.days ? Date.now() : 0
  const { matches, wakeAt, summary, reported } = useMemo(
    () => selectRuns(runs, filter, now),
    [runs, filter, now],
  )
  useWakeAt(wakeAt)
  const current = Math.min(page, Math.max(0, Math.ceil(matches.length / pageSize) - 1))
  const first = current * pageSize
  const shown = matches.slice(first, first + pageSize)
  function update(change: Partial<typeof filter>) {
    setFilter({ ...filter, ...change })
    setPage(0)
  }

  return (
    <section className="usage-model-runs" aria-label="Confirmed runs">
      <button type="button" ref={backButton} onClick={back}>
        <ChevronLeft size={14} aria-hidden />
        Model summary
      </button>
      <div className="model-run-filters">
        <label>
          Run source
          <select
            value={filter.origin ?? ''}
            onChange={(e) => update({ origin: (e.target.value || undefined) as RunFilter['origin'] })}
          >
            <option value="">All sources</option>
            {Object.entries(origins).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Model
          <select
            value={filter.model ?? ''}
            onChange={(e) => update({ model: e.target.value || undefined, effort: undefined })}
          >
            <option value="">All models</option>
            {filter.model && !models.has(filter.model) && (
              <option value={filter.model}>Model unavailable</option>
            )}
            {rows.map(([key, model]) => (
              <option key={key} value={key}>
                {model.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Reasoning
          <select
            value={filter.effort === undefined ? '' : ':' + filter.effort}
            onChange={(e) => update({ effort: e.target.value ? e.target.value.slice(1) : undefined })}
          >
            <option value="">All efforts</option>
            {[...levels].sort().map((level) => (
              <option key={level} value={':' + level}>
                {level || 'No recorded effort'}
              </option>
            ))}
          </select>
        </label>
        <label>
          Started
          <select
            value={filter.days}
            onChange={(e) => update({ days: Number(e.target.value) as typeof filter.days })}
          >
            <option value="0">All time</option>
            <option value="1">Last 24 hours</option>
            <option value="7">Last 7 days</option>
          </select>
        </label>
        <label>
          Sort by
          <select
            value={filter.order}
            onChange={(e) => update({ order: e.target.value as typeof filter.order })}
          >
            <option value="tokens">Most tokens</option>
            <option value="newest">Newest first</option>
          </select>
        </label>
      </div>
      {filter.origin === 'peer' && (
        <p>
          Includes retries for messages from agents. Requested separate updates have their own filter. Replies
          that resume a task count under Task. Attached messages add no runs.
        </p>
      )}
      {summary.runs > 0 && (
        <div className="model-run-total">
          <strong>
            {summary.tokens == null
              ? 'Token total unknown'
              : summary.tokens.toLocaleString() + ' reported ' + (summary.tokens === 1 ? 'token' : 'tokens')}
            {summary.tokens != null && summary.partial && ' (partial)'}
          </strong>
          <p>
            Token reports from {reported.toLocaleString()} of {summary.runs.toLocaleString()} matching{' '}
            {summary.runs === 1 ? 'run' : 'runs'}.
          </p>
          {summary.tokens != null && (
            <TokenMix
              label="Matching run token breakdown"
              workers={matches.map(({ attempt }) => attempt.meter ?? {})}
              total={summary.tokens}
            />
          )}
        </div>
      )}
      <div className="model-run-pages">
        <p role="status">{rangeLabel(first, matches.length)}</p>
        {matches.length > pageSize && (
          <>
            <button type="button" disabled={!current} onClick={() => setPage(current - 1)}>
              Previous
            </button>
            <button
              type="button"
              disabled={first + shown.length >= matches.length}
              onClick={() => setPage(current + 1)}
            >
              Next
            </button>
          </>
        )}
      </div>
      <ol start={first + 1}>
        {shown.map(({ source, origin, sender, attempt, number, model, effort }) => {
          const { kind, id, title, at } = source
          const owner = agent(attempt.worker)
          const Icon = kind === 'task' ? Network : MessagesSquare
          const group = models.get(model)!
          return (
            <li key={attempt.id}>
              <button
                type="button"
                aria-label={'Open ' + kind + ' · ' + title + ' · Run ' + number}
                onClick={() => open({ kind, id })}
              >
                <Icon size={14} aria-hidden />
                <span title={title}>{title}</span>
              </button>
              <p>
                {origins[origin]} · Run {number} ·{' '}
                {validStart(at) ? (
                  <time dateTime={new Date(at).toISOString()}>{date.format(at)}</time>
                ) : (
                  'Start time unknown'
                )}{' '}
                · {attempt.status}
                {attempt.recoveredAt != null && ' (recovered)'}
              </p>
              <div>
                {sender && <span title={sender}>{agent(sender).name} → </span>}
                <span title={attempt.worker}>{owner.name}</span> · {group.name} ·{' '}
                {group.efforts.get(effort)!.name} effort
              </div>
              <AttemptMeter attempt={attempt} run={owner.run} />
            </li>
          )
        })}
      </ol>
    </section>
  )
}
