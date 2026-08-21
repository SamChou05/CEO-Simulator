import { useMemo, useState } from 'react'
import { ChevronRight, MessagesSquare, Network } from 'lucide-react'
import type { DetailProps } from '../types'
import { modelHistory, type Model, type Totals } from './modelHistory'
import './ModelUsage.css'

type Props = Pick<DetailProps, 'p' | 'open'>

function Counts({ row }: { row: Totals }) {
  return (
    <>
      <td>{row.runs.toLocaleString()}</td>
      <td>
        {row.tokens?.toLocaleString() ?? 'Unknown'}
        {row.tokens != null && row.partial && <small>Partial</small>}
      </td>
    </>
  )
}

function ModelRow({ model, open }: { model: Model; open: Props['open'] }) {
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
        <Counts row={model} />
      </tr>
      {expanded &&
        efforts.map(([key, effort]) => {
          const { kind, id, title } = effort.latest
          const Icon = kind === 'task' ? Network : MessagesSquare
          return (
            <tr key={key} className="model-effort">
              <th scope="row">
                {effort.name} effort
                <button
                  type="button"
                  aria-label={'Latest ' + kind + ' · ' + title}
                  onClick={() => open({ kind, id })}
                >
                  <Icon size={13} aria-hidden />
                  <span title={title}>{title}</span>
                </button>
              </th>
              <Counts row={effort} />
            </tr>
          )
        })}
    </tbody>
  )
}

function Breakdown({ p, open }: Props) {
  const { confirmed, named, unconfirmed, ambiguous, rows } = useMemo(
    () => modelHistory({ tasks: p.tasks, messages: p.messages }),
    [p.tasks, p.messages],
  )
  return (
    <>
      {confirmed > 0 ? (
        <p>
          Relay recorded the model sent for {named.toLocaleString()} of {confirmed.toLocaleString()} confirmed
          task and message runs. Codex controls unspecified settings.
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
          <table aria-label="Usage by recorded model">
            <thead>
              <tr>
                <th>Model &amp; reasoning</th>
                <th aria-sort="descending">Runs</th>
                <th>Tokens</th>
              </tr>
            </thead>
            {rows.map(([key, model]) => (
              <ModelRow key={key} model={model} open={open} />
            ))}
          </table>
          <p>
            Expand a model to see the latest work for each effort. Each confirmed retry counts. Partial means
            some token reports are missing, incomplete or still updating.
          </p>
        </>
      )}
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
