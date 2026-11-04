import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, MessagesSquare, Network } from 'lucide-react'
import type { DetailProps } from '../types'
import { modelHistory, validStart, type Model, type Selection, type Totals } from './modelHistory'
import { ModelUsageRuns } from './ModelUsageRuns'
import './ModelUsage.css'

type Props = Pick<DetailProps, 'p' | 'open'>
type Inspect = (selection: Selection, button: HTMLButtonElement) => void

function Counts({
  row,
  label,
  inspect,
}: {
  row: Totals
  label: string
  inspect: (button: HTMLButtonElement) => void
}) {
  return (
    <>
      <td>
        <button
          type="button"
          className="usage-run-count"
          aria-label={
            'Inspect ' + row.runs.toLocaleString() + (row.runs === 1 ? ' run for ' : ' runs for ') + label
          }
          onClick={(e) => inspect(e.currentTarget)}
        >
          {row.runs.toLocaleString()}
        </button>
      </td>
      <td>
        {row.tokens?.toLocaleString() ?? 'Unknown'}
        {row.tokens != null && row.partial && <small>Partial</small>}
      </td>
    </>
  )
}

function ModelRow({
  id,
  model,
  open,
  inspect,
}: {
  id: string
  model: Model
  open: Props['open']
  inspect: Inspect
}) {
  const [expanded, setExpanded] = useState(false)
  const efforts = [...model.efforts].sort(([, a], [, b]) => b.runs - a.runs || a.name.localeCompare(b.name))
  return (
    <tbody>
      <tr>
        <th scope="rowgroup">
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            <ChevronRight size={14} aria-hidden />
            {model.name}
          </button>
          {!expanded && (
            <small>{efforts.map(([, e]) => e.name + ' × ' + e.runs.toLocaleString()).join(' · ')}</small>
          )}
        </th>
        <Counts row={model} label={model.name} inspect={(button) => inspect({ model: id }, button)} />
      </tr>
      {expanded &&
        efforts.map(([key, effort]) => {
          const { kind, id: sourceId, title } = effort.latest
          const Icon = kind === 'task' ? Network : MessagesSquare
          return (
            <tr key={key} className="model-effort">
              <th scope="row">
                {effort.name} effort
                <button
                  type="button"
                  aria-label={(validStart(effort.latest.at) ? 'Latest ' : 'Open ') + kind + ' · ' + title}
                  onClick={() => open({ kind, id: sourceId })}
                >
                  <Icon size={13} aria-hidden />
                  <span title={title}>{title}</span>
                </button>
              </th>
              <Counts
                row={effort}
                label={model.name + ' · ' + effort.name + ' effort'}
                inspect={(button) => inspect({ model: id, effort: key }, button)}
              />
            </tr>
          )
        })}
    </tbody>
  )
}

function Breakdown({ p, open }: Props) {
  const [selection, setSelection] = useState<Selection>()
  const origin = useRef<HTMLButtonElement>(null)
  const all = useRef<HTMLButtonElement>(null)
  const inspect: Inspect = (value, button) => {
    origin.current = button
    setSelection(value)
  }
  useLayoutEffect(() => {
    if (!selection && origin.current) {
      const target = origin.current.isConnected ? origin.current : all.current
      target?.focus()
      origin.current = null
    }
  }, [selection])
  const { confirmed, peerRuns, named, unconfirmed, ambiguous, rows, runs } = useMemo(
    () => modelHistory({ tasks: p.tasks, messages: p.messages }, !!selection),
    [p.tasks, p.messages, selection],
  )
  return (
    <>
      {selection && (
        <ModelUsageRuns
          initial={selection}
          rows={rows}
          runs={runs}
          workers={p.workers}
          open={open}
          back={() => setSelection(undefined)}
        />
      )}
      <div hidden={!!selection}>
        {confirmed > 0 ? (
          <p>
            Relay recorded the model sent for {named.toLocaleString()} of {confirmed.toLocaleString()}{' '}
            confirmed task and message runs. Codex controls unspecified settings.
          </p>
        ) : (
          <p>No confirmed runs in task or message history.</p>
        )}
        {unconfirmed > 0 && (
          <p>
            Excluded {unconfirmed.toLocaleString()} {unconfirmed === 1 ? 'attempt' : 'attempts'} without turn
            confirmation.
          </p>
        )}
        {ambiguous > 0 && (
          <p>
            Skipped {ambiguous.toLocaleString()} {ambiguous === 1 ? 'record' : 'records'} with missing or
            duplicate IDs.
          </p>
        )}
        {rows.length > 0 && (
          <>
            <button
              type="button"
              ref={all}
              className="usage-inspect-all"
              onClick={(e) => inspect({}, e.currentTarget)}
            >
              Inspect all runs <ChevronRight size={14} aria-hidden />
            </button>
            {peerRuns > 0 && (
              <button
                type="button"
                className="usage-inspect-all"
                onClick={(e) => inspect({ origin: 'peer' }, e.currentTarget)}
              >
                Inspect {peerRuns.toLocaleString()} peer message {peerRuns === 1 ? 'run' : 'runs'}
                <ChevronRight size={14} aria-hidden />
              </button>
            )}
            <table aria-label="Usage by recorded model">
              <thead>
                <tr>
                  <th>Model &amp; reasoning</th>
                  <th aria-sort="descending">Runs</th>
                  <th>Tokens</th>
                </tr>
              </thead>
              {rows.map(([key, model]) => (
                <ModelRow key={key} id={key} model={model} open={open} inspect={inspect} />
              ))}
            </table>
            <p>
              Expand a model to see the latest work for each effort. Each confirmed retry counts. Partial
              means some token reports are missing, incomplete or still updating.
            </p>
          </>
        )}
      </div>
    </>
  )
}

export default function ModelUsage({ p, open }: Props) {
  const [expanded, setExpanded] = useState(false)
  if (p.demo || (!p.tasks.some((t) => t.attempts?.length) && !p.messages.some((m) => m.attempts?.length)))
    return null
  return (
    <details className="usage-models" onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>Usage by model</summary>
      {expanded && <Breakdown p={p} open={open} />}
    </details>
  )
}
