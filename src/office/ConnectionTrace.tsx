import { ChevronRight, ListFilter, Waypoints, X } from 'lucide-react'
import type { Worker } from '../types'
import { matchesStatus, type ConnectionStatus, type Pair } from './connections'
import './connection-trace.css'

export type Trace = { agent: Pick<Worker, 'id' | 'name'>; filter: ConnectionStatus }

// The map and pair dialog must use exactly the same links. In particular, a
// receipt on a parallel exchange must not appear on an open-only trace.
export function tracedConnections(trace: Trace, workers: Worker[], pairs: Pair[]) {
  const { agent, filter } = trace
  const matches = workers.filter((w) => w.id === agent.id)
  const worker = matches.length === 1 ? matches[0] : undefined
  const unavailable = !worker ? 'Unavailable' : worker.archived ? 'Archived' : undefined
  const peers = new Set<string>()
  const visible: Pair[] = []
  let count = 0
  if (!unavailable) {
    for (const pair of pairs) {
      const { a, b } = pair.links[0]
      if (a !== agent.id && b !== agent.id) continue
      const links = pair.links.filter((l) => matchesStatus(l, filter))
      if (!links.length) continue
      peers.add(a === agent.id ? b : a)
      visible.push({ ...pair, links })
      count += links.length
    }
  }
  return {
    agent: { id: agent.id, name: worker?.name ?? agent.name },
    unavailable,
    peers,
    visible,
    count,
    filter,
  }
}

export function TraceBar({
  view,
  filtered,
  inspect,
  end,
}: {
  view: ReturnType<typeof tracedConnections>
  filtered: boolean
  inspect: () => void
  end: () => void
}) {
  const { agent, unavailable, peers, count, filter } = view
  const links = filter === 'All' ? (count === 1 ? 'link' : 'links') : filter.toLowerCase()
  const summary =
    unavailable ||
    (count
      ? peers.size + (peers.size === 1 ? ' peer' : ' peers') + ' · ' + count + ' ' + links
      : '0 ' + links + ' shown')
  const title =
    'View connections for ' +
    agent.name +
    ' · ' +
    summary +
    (filtered ? ' · Some connection layers hidden' : '')
  return (
    <div className="trace-bar" role="group" aria-label="Office trace">
      <button onClick={inspect} title={title} aria-label={title} aria-haspopup="dialog" aria-live="polite">
        <Waypoints size={16} />
        <strong>
          <span>Tracing </span>
          {agent.name}
        </strong>
        <span>{summary}</span>
        {filtered && <ListFilter size={14} />}
        <ChevronRight className="trace-arrow" size={14} />
      </button>
      <button title="End trace" onClick={end}>
        <X size={14} /> End trace
      </button>
    </div>
  )
}
