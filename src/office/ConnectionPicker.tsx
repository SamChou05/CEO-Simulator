import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight, Clock3, MessageSquare, Network, X } from 'lucide-react'
import type { Message, Panel, Worker } from '../types'
import { elapsed } from '../model'
import type { Link, Pair } from './connections'
import { colors, icons } from './Routes'

type Agent = Pick<Worker, 'id' | 'name'>
type Props = {
  pairs: Pair[]
  workers?: Agent[]
  close: () => void
  open: (panel: Panel) => void
}
const acted = (link: Link) => link.message?.state === 'acted' && !link.message.failed
const latest = (m?: Message) => m?.actedAt ?? m?.receivedAt ?? m?.at ?? 0

// Keep actionable holds ahead of ordinary traffic. Sorting the flattened
// rows prevents an old exchange resurfacing just because its pair is busy.
function rank(link: Link) {
  if (link.priority !== undefined) return link.priority
  if (link.message?.failed) return 2
  if (acted(link)) return 5
  if (!link.message || link.message.kind === 'question') return 3
  return 4
}
function connectionOrder(a: Link, b: Link) {
  return rank(a) - rank(b) || latest(b.message) - latest(a.message)
}

function ExchangeAge({ message }: { message: Message }) {
  const at = latest(message)
  if (!at) return null
  const event = message.actedAt ? 'Acted on' : message.receivedAt ? 'Received' : 'Sent'
  const label = event + ' ' + new Date(at).toLocaleString()
  return (
    <time title={label} aria-label={label}>
      {elapsed(at)}
    </time>
  )
}

export function ConnectionPicker({ pairs, workers, close, open }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const select = useRef<HTMLSelectElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [agent, setAgent] = useState<Agent>()
  const [filter, setFilter] = useState('All')
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    select.current?.focus()
    return () => el.close()
  }, [])
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0
  }, [agent, filter])

  const links = pairs.flatMap((pair) => pair.links)
  const counts = new Map<string, number>()
  for (const { a, b } of links) {
    counts.set(a, (counts.get(a) ?? 0) + 1)
    counts.set(b, (counts.get(b) ?? 0) + 1)
  }
  const people = new Map(workers?.map((w) => [w.id, w]))
  const current = agent && people.get(agent.id)
  const options = Array.from(people.values())
    .filter((w) => counts.has(w.id))
    .sort((a, b) => a.name.localeCompare(b.name))
  // A rename, archive or the last delivery disappearing must never silently
  // shift the selector to a different person.
  if (agent && !counts.has(agent.id)) options.unshift(current || agent)
  const scoped = agent ? links.filter((l) => l.a === agent.id || l.b === agent.id) : links
  const done = scoped.filter(acted).length
  const totals = {
    All: scoped.length,
    Open: scoped.length - done,
    'Acted on': done,
  }
  const visible = filter === 'All' ? scoped : scoped.filter((l) => acted(l) === (filter === 'Acted on'))
  visible.sort(workers ? connectionOrder : (a, b) => (a.priority ?? 2) - (b.priority ?? 2))

  function choose(w?: Agent) {
    setAgent(w && { id: w.id, name: w.name })
    setFilter('All')
  }
  function visit(target: Panel) {
    ref.current?.close()
    close()
    open(target)
  }
  return (
    <dialog
      ref={ref}
      role="dialog"
      aria-label="Office connections"
      className="office-links"
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div>
        <div className="office-links-head">
          <Network size={17} />
          <strong>Connections</strong>
          <span aria-live="polite">{visible.length}</span>
          <button className="icon-btn" aria-label="Close connections" onClick={close}>
            <X size={16} />
          </button>
        </div>
        {workers && (
          <div className="office-links-filter">
            <div>
              <select
                ref={select}
                aria-label="Filter connections by agent"
                value={agent?.id ?? ''}
                onChange={(e) => choose(people.get(e.target.value))}
              >
                <option value="">All agents</option>
                {options.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({counts.get(w.id) ?? 0})
                  </option>
                ))}
              </select>
              {current && (
                <button
                  className="btn"
                  aria-label={'Open ' + current.name + '’s thread'}
                  onClick={() => visit({ kind: 'thread', id: current.id })}
                >
                  <MessageSquare size={14} />
                  Thread
                </button>
              )}
            </div>
            {agent && scoped.length > 0 && (
              <div className="office-links-tabs" role="group" aria-label="Connection status">
                {Object.entries(totals).map(([key, count]) => (
                  <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>
                    {key} <span>{count}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <div className="office-links-list" ref={list}>
          {!visible.length && (
            <div className="office-links-empty">
              <p>
                {!agent
                  ? 'No visible connections.'
                  : !scoped.length
                    ? 'No visible connections for ' + (current || agent).name + '.'
                    : filter === 'Open'
                      ? 'No open connections.'
                      : 'No acted-on exchanges.'}
              </p>
              {agent && (
                <button
                  className="link"
                  onClick={() => {
                    choose()
                    select.current?.focus()
                  }}
                >
                  Show all connections
                </button>
              )}
            </div>
          )}
          {visible.map((l) => {
            const Icon = l.pending ? Clock3 : icons[l.kind]
            const exchange = agent && l.message
            const outgoing = agent?.id === l.a
            const peer = exchange && people.get(outgoing ? l.b : l.a)
            const awaitingReply =
              exchange?.kind === 'question' && exchange.state === 'received' && !exchange.failed
            return (
              <button key={l.key} onClick={() => visit(l.target)}>
                <Icon size={16} color={colors[l.kind]} />
                <span>
                  <strong>
                    {peer ? (outgoing ? 'To ' : 'From ') + peer.name : l.heading}
                    {exchange && <ExchangeAge message={exchange} />}
                  </strong>
                  <small>
                    {l.state}
                    {awaitingReply && ' · Reply pending'}
                  </small>
                  <span>{l.detail}</span>
                </span>
                <ChevronRight size={14} />
              </button>
            )
          })}
        </div>
      </div>
    </dialog>
  )
}
