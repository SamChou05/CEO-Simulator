import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight, CirclePause, Clock3, Inbox, MessageSquare, Network, Waypoints, X } from 'lucide-react'
import type { Message, Panel, Worker } from '../types'
import { elapsed } from '../model'
import { deliveryState, priorReceipt } from '../messageDelivery'
import {
  acted,
  connectionOrder,
  latest,
  matchesStatus,
  type ConnectionStatus,
  type Pair,
} from './connections'
import type { WaitSource } from './waitGraph'
import { WaitChain } from './WaitChain'
import type { Trace } from './ConnectionTrace'
import { colors, icons } from './Routes'

type Agent = Pick<Worker, 'id' | 'name'>
type Props = {
  work: WaitSource
  pairs: Pair[]
  workers?: Agent[]
  initial?: Trace
  trace?: (value: Trace) => void
  close: () => void
  open: (panel: Panel) => void
}
function ExchangeAge({ message }: { message: Message }) {
  const at = latest(message)
  if (!at) return null
  const state = deliveryState(message)
  const prior = priorReceipt(message)
  let event = state === 'deferred' || state === 'queued' ? 'Queued' : 'Created'
  if (prior) event = 'Previously received'
  else if (message.state === 'acted' && message.actedAt) event = 'Acted on'
  else if (message.state !== 'sent' && message.receivedAt) event = 'Received'
  const label = event + ' ' + new Date(at).toLocaleString()
  return (
    <time title={label} aria-label={label}>
      {prior && 'Prior receipt · '}
      {elapsed(at)}
    </time>
  )
}

export function ConnectionPicker({ work, pairs, workers, close, open, initial, trace }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const select = useRef<HTMLSelectElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [agent, setAgent] = useState<Agent | undefined>(initial?.agent)
  const [filter, setFilter] = useState<ConnectionStatus>(initial?.filter ?? 'All')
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
  const visible = scoped.filter((l) => matchesStatus(l, filter))
  if (workers) visible.sort(connectionOrder)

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
                {(Object.keys(totals) as ConnectionStatus[]).map((key) => (
                  <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>
                    {key} <span>{totals[key]}</span>
                  </button>
                ))}
              </div>
            )}
            {trace && current && visible.length > 0 && (
              <button
                className="btn trace-start"
                onClick={() => {
                  ref.current?.close()
                  close()
                  trace({ agent: { id: current.id, name: current.name }, filter })
                }}
              >
                <Waypoints size={15} /> Trace in Office
              </button>
            )}
          </div>
        )}
        <div className="office-links-scroll" ref={list}>
          {current && filter !== 'Acted on' && (
            <WaitChain key={current.id} work={work} agent={current.id} links={links} visit={visit} />
          )}
          <div className="office-links-list">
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
              const Icon = l.inbox
                ? Inbox
                : l.queuePaused
                  ? CirclePause
                  : l.receipt?.state === 'deferred' || l.receipt?.state === 'retry'
                    ? Clock3
                    : icons[l.kind]
              const exchange = l.message
              const outgoing = agent?.id === l.a
              const peer = agent && exchange && people.get(outgoing ? l.b : l.a)
              return (
                <button key={l.key} data-inbox={l.inbox || undefined} onClick={() => visit(l.target)}>
                  <Icon size={16} color={l.inbox ? undefined : colors[l.kind]} />
                  <span>
                    <strong>
                      {peer && !l.byUser ? (outgoing ? 'To ' : 'From ') + peer.name : l.heading}
                      {exchange && <ExchangeAge message={exchange} />}
                    </strong>
                    <small data-receipt={l.receipt?.state}>
                      {l.state}
                      {l.receipt?.state === 'reply' && ' · ' + l.receipt.text}
                    </small>
                    <span>{l.detail}</span>
                  </span>
                  <ChevronRight size={14} />
                </button>
              )
            })}
          </div>
        </div>
      </div>
    </dialog>
  )
}
