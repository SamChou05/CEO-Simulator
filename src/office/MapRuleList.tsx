import { ArrowLeftRight, ChevronRight, CircleAlert, LocateFixed, Pencil, Plus, Search } from 'lucide-react'
import { useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { chatClock } from '../details/format'
import { connectionTargets } from '../details/connectCommand'
import { deliveryState } from '../messageDelivery'
import { unique } from '../records'
import {
  earlierVersion,
  ruleUpdates,
  updateStatuses,
  type UpdateHistory,
  type RuleUpdate,
} from '../ruleUpdates'
import type { Panel, Project, Worker } from '../types'
import { MapAccounts } from './MapCard'
import { ruleStatus, type MapRule } from './mapRules'
import './map-rule-list.css'

type Props = {
  p: Project
  rows: MapRule[]
  worker?: Worker
  pair: boolean
  open: (panel: Panel) => void
  inspect: (key: string, source?: 'list') => void
}

const filters = [
  'All rules',
  'Outgoing',
  'Incoming',
  'Includes report',
  'May start a turn',
  'With updates',
  'Awaiting delivery',
  'Recent skip',
  'Paused',
  'Review accounts',
  'Unavailable',
] as const
type Filter = (typeof filters)[number]

type Direction = MapRule & { history?: UpdateHistory; pending?: RuleUpdate }

function matches({ from, to, link, rule, history, pending }: Direction, filter: Filter, worker?: Worker) {
  switch (filter) {
    case 'Outgoing':
      return from === worker
    case 'Incoming':
      return to === worker
    case 'Includes report':
      return !!link && rule.includeResult
    case 'May start a turn':
      return link?.rule === 'ready' && !rule.defer
    case 'With updates':
      return !!history?.rows.length
    case 'Awaiting delivery':
      return !!pending
    case 'Recent skip':
      return !!history?.skip
    case 'Paused':
      return !!link && rule.paused
    case 'Review accounts':
      return link?.rule === 'review'
    case 'Unavailable':
      return !link
    default:
      return true
  }
}

const pageSize = 60

export function MapRuleList({ p, rows, worker, pair, open, inspect }: Props) {
  const [query, search] = useState('')
  const [filter, choose] = useState<Filter>('All rules')
  const [limit, show] = useState(pageSize)
  const field = useRef<HTMLInputElement>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const reveal = useRef<HTMLElement | null>(null)
  const firstNew = (el: HTMLElement | null) => {
    reveal.current = el
  }
  const clock = useMemo(chatClock, [])
  const { accounts, project } = useContext(MapAccounts)
  // Map cards can have qualified display names. Bind the review to the
  // original addresses, just like Connect agents in the command picker.
  const reverse = useMemo(() => {
    if (!project || !pair || rows.length !== 1) return
    const { link, from, to } = rows[0]
    if (!from || !to || link?.rule !== 'ready') return
    // Broken routes can be absent from the diagram but still exist.
    if (project.completionRules?.some((r) => r?.from === to.id && r.to === from.id)) return
    const snapshot = accounts && { accounts, projects: [project], online: accounts.some((a) => a.online) }
    const review = connectionTargets(project, snapshot, to.id).get(from.id)
    if (!review) return
    return { review, sender: to, recipient: from, label: 'Add reverse rule · ' + to.name + ' → ' + from.name }
  }, [project, accounts, rows, pair])
  const status = useMemo(
    () =>
      updateStatuses(p, accounts?.length ? { accounts, online: accounts.some((a) => a.online) } : undefined),
    [p, accounts],
  )
  // Sorting by direction keeps an edited rule in place even when the host
  // replaces the record at the end of the collection.
  const ordered = useMemo(() => {
    const lookup = ruleUpdates(p)
    return rows
      .map((row) => {
        const history = row.link && lookup(row.rule)
        const pending = history?.rows.find(({ message }) =>
          ['sent', 'queued', 'retry', 'deferred'].includes(deliveryState(message)),
        )
        return { ...row, history, pending }
      })
      .sort((a, b) => a.heading.localeCompare(b.heading))
  }, [rows, p])
  const results = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/)
    return ordered.filter((row) => {
      if (!matches(row, filter, worker)) return false
      if (!terms[0]) return true
      const index = [row.heading, row.link?.detail, row.unavailable, row.from?.role, row.to?.role]
        .join(' ')
        .toLowerCase()
      return terms.every((term) => index.includes(term))
    })
  }, [ordered, query, filter, worker])
  const filtered = !!query || filter !== 'All rules'
  useLayoutEffect(() => {
    if (limit > pageSize) reveal.current?.focus()
  }, [limit])
  // An edit can filter out its own opener (for example resuming a paused
  // rule). Only fill the gap when keyboard focus would leave this list.
  useLayoutEffect(() => {
    if (!opener.current || opener.current.isConnected || field.current?.closest('[inert]')) return
    opener.current = null
    if (document.activeElement === document.body) field.current?.focus()
  })
  return (
    <section className="mi-rules" aria-label="Rules by direction">
      {!pair && (rows.length >= 4 || filtered) && (
        <>
          <div className="mi-rule-tools">
            <label>
              <Search size={14} aria-hidden />
              <input
                ref={field}
                type="search"
                aria-label="Search rules"
                placeholder="Agent or note"
                value={query}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && query && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    search('')
                    show(pageSize)
                  }
                }}
                onChange={(event) => {
                  search(event.target.value)
                  show(pageSize)
                }}
              />
            </label>
            <select
              aria-label="Filter rules"
              value={filter}
              onChange={(event) => {
                choose(event.target.value as Filter)
                show(pageSize)
              }}
            >
              {filters.map(
                (value) =>
                  (worker || (value !== 'Outgoing' && value !== 'Incoming')) && (
                    <option key={value}>{value}</option>
                  ),
              )}
            </select>
          </div>
          {filtered && (
            <div className="mi-rule-count">
              <span role="status">
                {results.length} of {rows.length} rules
              </span>
              <button
                type="button"
                onClick={() => {
                  search('')
                  choose('All rules')
                  show(pageSize)
                  field.current?.focus()
                }}
              >
                Reset filters
              </button>
            </div>
          )}
        </>
      )}
      <div className="mi-list">
        {results
          .slice(0, limit)
          .map(({ key, heading, link, unavailable, rule, from, history, pending }, i) => {
            const latest = history?.rows[0]
            // A later assignment can receive a different selection of queued messages.
            // Keep a still-pending receipt reachable even on a two-person team.
            const updates =
              filter === 'Awaiting delivery' ? [pending] : latest !== pending ? [latest, pending] : [latest]
            return link ? (
              <div className="mi-rule" key={key} data-rule={link.rule}>
                <button
                  type="button"
                  className="mi-row"
                  aria-description="Edit rule"
                  ref={i === limit - pageSize ? firstNew : undefined}
                  onFocus={() => {
                    opener.current = null
                  }}
                  onClick={(event) => {
                    opener.current = event.detail === 0 ? event.currentTarget : null
                    open(link.target)
                  }}
                >
                  <span className="mi-copy">
                    <strong>{heading}</strong>
                    <span className="mi-state">{pair ? link.state : ruleStatus(link.rule, rule.defer)}</span>
                    <span>{link.sharing}</span>
                    {link.detail && <span className="mi-snippet">{link.detail}</span>}
                    {history?.skip && (
                      <span className="mi-rule-skipped">Update skipped · {clock(history.skip.at).title}</span>
                    )}
                    {history && !latest && !history.skip && (
                      <span className="mi-rule-empty">No verified updates</span>
                    )}
                  </span>
                  <Pencil size={13} aria-hidden />
                </button>
                {!pair && (
                  <button
                    type="button"
                    className="mi-rule-locate"
                    aria-label={'Show on map · ' + heading}
                    title="Show on map"
                    onClick={(event) =>
                      inspect(
                        JSON.stringify([link.a, link.b].sort()),
                        event.detail === 0 ? 'list' : undefined,
                      )
                    }
                  >
                    <LocateFixed size={15} />
                  </button>
                )}
                {updates.map((update) => {
                  if (!update) return null
                  const { message, origin } = update
                  const label = [
                    filter === 'Awaiting delivery' || update !== latest ? 'Waiting' : 'Latest update',
                    status(message),
                    link.rule === 'review'
                      ? 'Original accounts'
                      : earlierVersion(rule, message, origin) && 'Earlier version',
                  ]
                    .filter(Boolean)
                    .join(' · ')
                  const sent = clock(message.at)
                  return (
                    <button
                      type="button"
                      key={message.id}
                      className="mi-rule-update"
                      data-state={deliveryState(message)}
                      title={label + ' · ' + sent.title}
                      aria-label={label + ' · ' + heading}
                      aria-description={sent.title}
                      onClick={(event) => {
                        opener.current = event.detail === 0 ? event.currentTarget : null
                        if (unique(p.messages, message.id) === message)
                          open({ kind: 'message', id: message.id })
                      }}
                    >
                      <span>{label}</span>
                      <span className="mi-rule-time">{sent.title}</span>
                      <ChevronRight size={14} aria-hidden />
                    </button>
                  )
                })}
                {from && link.rule === 'ready' && (pair || results.length === 1) && (
                  <button
                    type="button"
                    className="mi-rule-task"
                    aria-label={'New task for ' + from.name}
                    title={'New task for ' + from.name + ' · Review all completion updates'}
                    onClick={() => open({ kind: 'task', worker: from.id, tab: 'updates' })}
                  >
                    <Plus size={14} aria-hidden /> New task for <bdi>{from.name}</bdi>
                  </button>
                )}
                {reverse && (
                  <button
                    type="button"
                    key={JSON.stringify([rule.id, reverse.review])}
                    className="mi-rule-task mi-rule-reverse"
                    aria-label={reverse.label}
                    title={reverse.label}
                    onClick={() =>
                      open({
                        kind: 'message',
                        worker: reverse.sender.id,
                        source: reverse.recipient.id,
                        tab: 'rule',
                        connectionReview: reverse.review,
                      })
                    }
                  >
                    <ArrowLeftRight size={14} aria-hidden /> Add reverse rule
                  </button>
                )}
              </div>
            ) : (
              <div
                className="mi-unavailable"
                key={key}
                tabIndex={-1}
                ref={i === limit - pageSize ? firstNew : undefined}
              >
                <strong>{heading}</strong>
                <span>
                  <CircleAlert size={13} aria-hidden /> Unavailable · {unavailable}
                </span>
              </div>
            )
          })}
        {results.length > limit && (
          <button type="button" className="mi-rule-more" onClick={() => show(limit + pageSize)}>
            Show more rules
          </button>
        )}
      </div>
    </section>
  )
}
