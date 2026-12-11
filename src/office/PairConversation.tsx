import { completionLabel } from '../messageDelivery'
import { useId, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react'
import {
  ArrowDown,
  ArrowLeft,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  Clock3,
  Reply,
  Search,
  Send,
  UserRound,
  Workflow,
  X,
} from 'lucide-react'
import { identifier, timestamp } from '../../server/attempt-evidence.mjs'
import { agentTag, type DisplayWorker } from '../agentLabel'
import { Avatar } from '../Avatar'
import { chatClock } from '../details/format'
import type { MissionScope } from '../missions/scope'
import { uniqueById } from '../records'
import type { Message, Panel, Project } from '../types'
import type { Pair } from './connections'
import { PairReview, type pairReviews } from './PairReview'
import { MessageFind, findMessages, excerpt, type Hit } from './MessageFind'
import './pair-conversation.css'

type Props = {
  p: Project
  pair: Pair
  peers: DisplayWorker[]
  scope?: MissionScope
  open: (panel: Panel) => void
  reviews: ReturnType<typeof pairReviews>
  preview?: boolean
  back?: (destination: 'links' | 'reviews') => void
  clear: () => void
  context?: (message: Message) => { wait?: { label: string }; replyReason?: string } | undefined
}

// The links view sorts by urgency and last activity. Here use original send
// time, breaking ties by insertion order, without adding any out-of-scope links.
export function conversation(messages: Message[], pair: Pair, scope?: MissionScope) {
  const links = new Map(pair.links.map((link) => [link.message, link]))
  const rows = []
  for (const m of uniqueById(messages).reverse()) {
    const link = links.get(m)
    if (
      !link ||
      !link.receipt ||
      link.target.kind !== 'message' ||
      link.target.id !== m.id ||
      link.a !== m.from ||
      link.b !== m.to ||
      typeof m.text !== 'string' ||
      !identifier(m.id) ||
      !timestamp(m.at) ||
      (scope && !scope.messages.has(m.id))
    )
      continue
    rows.push({ link, m, key: JSON.stringify([m.id, m.from, m.to, m.kind, m.at]) })
  }
  return rows.sort((a, b) => a.m.at - b.m.at)
}

const pageSize = 40

export function PairConversation({ pair, scope, ...props }: Props) {
  const rows = useMemo(() => conversation(props.p.messages, pair, scope), [props.p.messages, pair, scope])
  return <ConversationHistory {...props} rows={rows} />
}

export function ConversationHistory({
  p,
  rows: allRows,
  peers,
  open,
  reviews,
  back,
  clear,
  context,
  preview,
}: Omit<Props, 'pair' | 'scope'> & { rows: ReturnType<typeof conversation> }) {
  // Reordering the project roster must not flip the bubbles or the two compose buttons.
  const [left] = useState(peers[0].id)
  const split = !back && !preview
  const closeLabel = preview ? 'Close message preview' : split ? 'Close exchange' : 'Clear selection'
  const sides = split || peers[0].id === left ? peers : [peers[1], peers[0]]
  const writable = !split && peers.every((w) => !w.archived && w.provider !== 'claude')
  const canWrite = writable && !p.activityStale && !p.storageHold
  const [senderId, setSenderId] = useState('')
  const rows = useMemo(
    () => (senderId ? allRows.filter(({ m }) => m.from === senderId) : allRows),
    [allRows, senderId],
  )
  const clock = useMemo(chatClock, [])
  const history = useRef<HTMLDivElement>(null)
  const returnButton = useRef<HTMLButtonElement>(null)
  // Pin the page to a receipt while reading. New arrivals should not evict
  // the focused message or move the reader to a different part of the thread.
  const [anchor, pin] = useState<string>()
  const [jump, move] = useState<{ key: string; find?: boolean }>()
  const index = anchor ? rows.findIndex((row) => row.key === anchor) : -1
  const end = index < 0 ? rows.length : index + 1
  const start = Math.max(0, end - pageSize)
  const newest = rows[end - 1]?.key
  const unread = rows.length - end
  const destination = useRef<HTMLButtonElement>(null)
  const findButton = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState<string>()
  const [selected, choose] = useState<string>()
  const searching = query !== undefined
  const term = query?.trim() ?? ''
  const matches = useMemo(
    () => findMessages(rows, term, ({ key, m }) => ({ key, text: m.text })),
    [rows, term],
  )
  const position = selected ? matches.findIndex((match) => match.key === selected) : matches.length - 1
  const hit = matches[position]
  useLayoutEffect(() => {
    if (searching) input.current?.focus()
  }, [searching])
  function reveal(hit: Hit) {
    choose(hit.key)
    const through = Math.max(pageSize - 1, hit.row + pageSize / 2)
    pin(rows[Math.min(rows.length - 1, through)].key)
    move({ key: hit.key, find: true })
  }
  useLayoutEffect(() => {
    // Only a new query or an explicit navigation changes the viewport.
    // Anchor by identity, so a later matching arrival cannot steal Enter.
    if (hit) reveal(hit)
  }, [term, hit?.key, senderId])
  useLayoutEffect(() => {
    returnButton.current?.focus({ preventScroll: true })
  }, [])
  useLayoutEffect(() => {
    const body = history.current
    if (!body || anchor) return
    const follow = () => {
      body.scrollTop = body.scrollHeight
    }
    follow()
    const resize = new ResizeObserver(follow)
    resize.observe(body)
    return () => resize.disconnect()
  }, [anchor, newest])
  useLayoutEffect(() => {
    if (!jump) return
    if (jump.find) {
      destination.current?.querySelector('mark')?.scrollIntoView({ block: 'center', inline: 'nearest' })
      return
    }
    destination.current?.focus({ preventScroll: true })
    destination.current?.scrollIntoView({ block: 'nearest' })
  }, [jump])
  function closeSearch() {
    setQuery(undefined)
    choose(undefined)
    findButton.current?.focus({ preventScroll: true })
  }
  function navigate(step: number) {
    if (!matches.length) return
    const next =
      position < 0 ? (step < 0 ? matches.length - 1 : 0) : (position + step + matches.length) % matches.length
    if (next === position) reveal(matches[next])
    else choose(matches[next].key)
    input.current?.focus({ preventScroll: true })
  }
  function latest() {
    if (searching) closeSearch()
    pin(undefined)
    const last = rows.at(-1)
    if (last) move({ key: last.key })
  }
  return (
    <div
      className="pair-panel"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.defaultPrevented) return
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
          event.preventDefault()
          if (!searching) setQuery('')
          else input.current?.select()
        }
        if (searching && event.key === 'Escape') {
          event.preventDefault()
          closeSearch()
        }
      }}
    >
      <div className="mi-head pair-heading">
        {back && (
          <button
            type="button"
            ref={returnButton}
            title="Back to links"
            aria-label="Back to links"
            onClick={() => back('links')}
          >
            <ArrowLeft size={16} aria-hidden />
          </button>
        )}
        <h3>Conversation</h3>
        <select
          className="pair-direction"
          aria-label="Conversation direction"
          value={senderId}
          onChange={(event) => {
            const from = event.currentTarget.value
            setSenderId(from)
            const visible = (key?: string) =>
              allRows.some(({ key: rowKey, m }) => rowKey === key && (!from || m.from === from))
            if (!visible(anchor)) pin(undefined)
            if (!visible(selected)) choose(undefined)
          }}
        >
          <option value="">Both directions</option>
          {sides.map((from, index) => (
            <option key={from.id} value={from.id}>
              {from.name} → {sides[1 - index].name}
            </option>
          ))}
        </select>
        {reviews.length === 1 ? (
          <PairReview key={reviews[0].key} review={reviews[0]} open={open} />
        ) : back && reviews.length > 1 ? (
          <button type="button" className="mi-pair-review" onClick={() => back('reviews')}>
            <CircleAlert size={15} aria-hidden />
            {reviews.length} reviews
          </button>
        ) : null}
        <button
          type="button"
          ref={findButton}
          className="pair-find-toggle"
          aria-label="Find in conversation"
          title="Find in conversation"
          aria-expanded={searching}
          onClick={() => (searching ? closeSearch() : setQuery(''))}
        >
          <Search size={15} aria-hidden />
        </button>
        <button
          type="button"
          className="pair-latest"
          aria-label="Jump to latest"
          title="Jump to latest"
          onClick={latest}
          disabled={!rows.length}
        >
          <ArrowDown size={14} aria-hidden /> <span>Latest</span>
          {unread > 0 && <span aria-live="polite">{unread > 99 ? '99+' : unread}</span>}
        </button>
        <button
          type="button"
          ref={back ? undefined : returnButton}
          title={closeLabel}
          aria-label={closeLabel}
          onClick={clear}
        >
          <X size={15} aria-hidden />
        </button>
      </div>
      {searching && (
        <MessageFind
          label="Conversation search"
          placeholder="Find messages"
          query={query}
          input={input}
          setQuery={(text) => {
            setQuery(text)
            choose(undefined)
          }}
          position={position}
          count={matches.length}
          navigate={navigate}
          receipt={() => {
            if (hit) open(rows[hit.row].link.target)
          }}
          closeSearch={closeSearch}
        />
      )}
      <div
        className="pair-history"
        ref={history}
        role="region"
        aria-label="Conversation history"
        onScroll={(e) => {
          const body = e.currentTarget
          if (!anchor && body.scrollHeight - body.clientHeight - body.scrollTop > 12) pin(newest)
        }}
      >
        {start > 0 && (
          <button
            type="button"
            className="pair-page"
            onClick={() => {
              pin(rows[start - 1].key)
              move({ key: rows[start - 1].key })
            }}
          >
            Earlier messages · {start}
          </button>
        )}
        {!rows.length && (
          <p>
            {senderId
              ? 'No receipts in this direction.'
              : split
                ? 'No messages yet. Send a message in either direction above, or set up an automatic update below.'
                : 'No matching receipts.'}
          </p>
        )}
        {rows.slice(start, end).map((row) => (
          <PairBubble
            key={row.key}
            row={row}
            sides={sides}
            info={context?.(row.m)}
            canWrite={canWrite}
            time={clock(row.m.at)}
            hit={hit?.key === row.key ? hit : undefined}
            destination={jump?.key === row.key ? destination : undefined}
            pin={() => pin(newest)}
            open={open}
          />
        ))}
        {unread > 0 && (
          <button
            type="button"
            className="pair-page"
            onClick={() => {
              pin(rows[Math.min(rows.length, end + pageSize) - 1].key)
              move({ key: rows[end].key })
            }}
          >
            Newer messages · {unread}
          </button>
        )}
      </div>
      {back && writable && (
        <div className="pair-write" role="group" aria-label="Write on behalf of an agent">
          Write for
          {sides.map((from, i) => {
            const to = sides[1 - i]
            const tag = from[agentTag]
            const label = 'Write on behalf of ' + from.name + ' to ' + to.name
            return (
              <button
                type="button"
                key={from.id}
                aria-label={label}
                title={label}
                disabled={!canWrite}
                onClick={() => open({ kind: 'message', worker: from.id, source: to.id })}
              >
                {!tag && <Send size={13} aria-hidden />}
                <bdi>{tag?.name ?? from.name}</bdi>
                {tag && <span className="map-card-id">{tag.tag}</span>}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

type BubbleProps = Pick<Props, 'open'> & {
  row: ReturnType<typeof conversation>[number]
  sides: DisplayWorker[]
  info: ReturnType<NonNullable<Props['context']>>
  canWrite: boolean
  time: { title: string; label: string }
  hit?: Hit
  destination?: Ref<HTMLButtonElement>
  pin: () => void
}

function PairBubble({
  row: { link, m },
  sides,
  info,
  time,
  canWrite,
  hit,
  destination,
  pin,
  open,
}: BubbleProps) {
  const content = useId()
  const [expanded, expand] = useState(false)
  const left = sides[0].id === m.from
  const sender = left ? sides[0] : sides[1]
  const recipient = left ? sides[1] : sides[0]
  const auto = !link.byUser && !!m.completionRule
  const status = link.receipt?.state
  const pending =
    status === 'reply' || status === 'held' || status === 'failed' || link.queuePaused || info?.wait
  const Status = pending ? Clock3 : status === 'acted' ? CheckCheck : ChevronRight
  // A question waiting for an answer needs its original receipt, including
  // any review and version checks. A separate message cannot answer it.
  const answer = status === 'reply'
  const reply =
    canWrite &&
    status !== 'held' &&
    status !== 'failed' &&
    (m.kind !== 'question' || m.state === 'acted' || answer)
  const replyLabel =
    (answer ? 'Answer question from ' : 'Reply to ') + sender.name + ' on behalf of ' + recipient.name
  const long = m.text.length > 260 || m.text.split('\n', 5).length > 4
  const compact = long && !expanded && !hit
  const Toggle = expanded ? ChevronUp : ChevronDown
  const text = !expanded ? (
    excerpt(m.text, hit)
  ) : !hit ? (
    m.text
  ) : (
    <>
      {m.text.slice(0, hit.offset)}
      <mark>{m.text.slice(hit.offset, hit.offset + hit.length)}</mark>
      {m.text.slice(hit.offset + hit.length)}
    </>
  )
  return (
    <div className="pair-bubble" data-side={left ? 'left' : 'right'} onFocus={pin}>
      <button
        className="pair-entry"
        ref={destination}
        type="button"
        data-side={left ? 'left' : 'right'}
        aria-current={!!hit || undefined}
        data-status={pending ? 'waiting' : status}
        title={'Open receipt · ' + time.title}
        aria-description={'Open receipt · ' + time.title}
        onClick={() => open(link.target)}
      >
        <span className="pair-from">
          {link.byUser ? (
            <UserRound size={14} aria-hidden />
          ) : auto ? (
            <Workflow size={14} aria-hidden />
          ) : (
            <Avatar skin={sender.skin} size={17} />
          )}
          <strong>{link.heading}</strong>
          <time>{time.label}</time>
          <ChevronRight size={13} aria-hidden />
        </span>
        <span className="pair-text" id={content} dir="auto" data-compact={compact}>
          {text}
        </span>
        <span className="pair-status">
          <Status size={13} aria-hidden />
          <span>
            {auto ? completionLabel(m) + ' · ' : ''}
            {link.state}
            {status === 'reply' && ' · ' + link.receipt?.text}
            {(info?.wait?.label || link.accountWait) && ' · ' + (info?.wait?.label ?? link.accountWait)}
            {info?.replyReason && ' · Reply dismissed · ' + info.replyReason}
          </span>
        </span>
      </button>
      {(long || reply) && (
        <div className="pair-actions">
          {long && (
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={content}
              onClick={() => {
                pin()
                expand(!expanded)
              }}
            >
              <Toggle size={13} aria-hidden />
              {expanded ? 'Show less' : 'Read full'}
            </button>
          )}
          {reply && (
            <button
              type="button"
              className="pair-reply"
              aria-label={replyLabel}
              title={replyLabel}
              onClick={() => open(answer ? link.target : { kind: 'message', worker: m.to, source: m.from })}
            >
              <Reply size={13} aria-hidden /> {answer ? 'Answer…' : 'Reply'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
