import {
  ArrowDown,
  ArrowLeftRight,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Grid3X3,
  MessagesSquare,
  Pause,
  Plus,
  Search,
  TriangleAlert,
  X,
  Zap,
} from 'lucide-react'
import {
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { agentTag, type DisplayWorker } from '../agentLabel'
import { Avatar } from '../Avatar'
import { splitChats } from '../splitChatTarget'
import type { Panel, Project, Worker } from '../types'
import { MapAccounts } from './MapCard'
import { useMapLook } from './MapAppearance'
import { useMapMessages } from './MapMessageFilter'
import { compareMessageTime } from './mapMessage'
import type { Pair } from './connections'
import { filterLabels, type MessageFilter } from './mapVisit'
import { mapPairs } from './mapPairs'
import { senderColors, useMapAccents } from './mapAccents'
import { directionLabel, matrixPeople, matrixRoutes, routeId, type Direction } from './matrixRoutes'
import './connection-matrix.css'

type MessageView = {
  filter?: MessageFilter
  pairs?: Pair[]
}
type Props = MessageView & {
  workers: Worker[]
  open: (panel: Panel) => void
  from?: string
  to?: string
}
type Position = { from: string; to: string }
type Mode = 'Rules' | 'Messages' | 'Pending'

function messageCount(count: number) {
  return count === 1 ? '1 message' : count + ' messages'
}

function PendingDirections({
  routes,
  selected,
  select,
}: {
  routes: Map<string, Direction>
  selected: Direction
  select: (position: Position) => void
}) {
  // A sparse grid can put the only outstanding question many screens
  // away. Visit each direction once in oldest-first order.
  const { pending, total } = useMemo(() => {
    const pending = [...routes.values()].filter((cell) => cell.oldest?.message)
    pending.sort((a, b) => compareMessageTime(a.oldest!.message!, b.oldest!.message!))
    return { pending, total: pending.reduce((n, cell) => n + cell.count, 0) }
  }, [routes])
  if (!pending.length) return <>No pending messages between these agents.</>
  const index = pending.indexOf(selected)
  function jump(step: number) {
    const current = index < 0 ? (step > 0 ? -1 : 0) : index
    const { a, b } = pending[(current + step + pending.length) % pending.length].oldest!
    select({ from: a, to: b })
  }
  return (
    <div className="matrix-jump">
      <span title="Unanswered questions and messages waiting for delivery, including deferred updates.">
        {total} pending · {pending.length} {pending.length === 1 ? 'direction' : 'directions'}
      </span>
      <button
        type="button"
        className="icon-btn"
        aria-label="Previous pending direction"
        title="Previous pending direction"
        disabled={pending.length === 1 && index === 0}
        onClick={() => jump(-1)}
      >
        <ChevronLeft size={16} />
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label="Next pending direction"
        title="Next pending direction"
        disabled={pending.length === 1 && index === 0}
        onClick={() => jump(1)}
      >
        <ChevronRight size={16} />
      </button>
    </div>
  )
}

function Name({ w, avatars }: { w: DisplayWorker; avatars: boolean }) {
  const tag = w[agentTag]
  return (
    <>
      {avatars && <Avatar skin={w.skin} size={22} />}
      <bdi>{tag?.name ?? w.name}</bdi>
      {tag && <small dir="ltr">{tag.tag}</small>}
    </>
  )
}

function PairPicker({
  label,
  people,
  id,
  choose,
  advance,
  searchRef,
}: {
  label: string
  people: Worker[]
  id: string
  choose: (id: string) => void
  advance: (id: string) => void
  searchRef?: RefObject<HTMLInputElement | null>
}) {
  const [query, setQuery] = useState('')
  const term = query.trim().toLowerCase()
  const matches = people.filter((w) => w.name.toLowerCase().includes(term))
  const selected = matches.find((w) => w.id === id)
  // A rename or removal can invalidate a choice while the finder stays open.
  useLayoutEffect(() => {
    if (id && !selected) choose('')
  }, [id, selected, choose])
  return (
    <fieldset>
      <legend>{label}</legend>
      <input
        ref={searchRef}
        type="search"
        aria-label={'Search ' + label.toLowerCase()}
        placeholder="Search by name"
        value={query}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
          e.preventDefault()
          if (e.repeat) return
          const candidate = selected ?? (matches.length === 1 ? matches[0] : undefined)
          if (candidate) advance(candidate.id)
        }}
        onChange={(e) => {
          setQuery(e.target.value)
          choose('')
        }}
      />
      <select aria-label={label} value={selected?.id ?? ''} onChange={(e) => choose(e.target.value)}>
        <option value="">{matches.length ? 'Choose ' + label.toLowerCase() : 'No matching agents'}</option>
        {matches.map((w) => (
          <option key={w.id} value={w.id}>
            {w.name}
          </option>
        ))}
      </select>
    </fieldset>
  )
}

function FindPair({ people, finish }: { people: Worker[]; finish: (pair?: Position) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const recipientSearch = useRef<HTMLInputElement>(null)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  useLayoutEffect(() => {
    dialog.current?.showModal()
  }, [])
  const valid = !!from && !!to && from !== to
  function chooseSender(id: string) {
    setFrom(id)
    if (id === to) setTo('')
  }
  function done(pair?: Position) {
    dialog.current?.close()
    finish(pair)
  }
  return (
    <dialog
      ref={dialog}
      className="matrix-finder"
      aria-label="Find pair"
      onCancel={(e) => {
        e.preventDefault()
        done()
      }}
      onClick={(e) => {
        if (e.target === dialog.current) done()
      }}
    >
      <div>
        <h3>Find pair</h3>
        <PairPicker
          label="Sender"
          people={people}
          id={from}
          choose={chooseSender}
          advance={(id) => {
            chooseSender(id)
            recipientSearch.current?.focus()
          }}
        />
        <PairPicker
          label="Recipient"
          people={people.filter((w) => w.id !== from)}
          id={to}
          choose={setTo}
          searchRef={recipientSearch}
          advance={(id) => {
            if (from) done({ from, to: id })
            else setTo(id)
          }}
        />
        <div className="matrix-find-actions">
          <button className="btn" type="button" onClick={() => done()}>
            Cancel
          </button>
          <button className="btn" type="button" disabled={!valid} onClick={() => valid && done({ from, to })}>
            Jump
          </button>
        </div>
      </div>
    </dialog>
  )
}

function glyph({ row }: Direction) {
  if (!row) return <Plus size={14} />
  if (!row.link || row.link.rule === 'review') return <TriangleAlert size={16} />
  if (row.link.rule === 'paused') return <Pause size={15} />
  return row.rule.defer ? <Clock3 size={16} /> : <Zap size={16} />
}

function Matrix({
  p,
  workers: people,
  filter,
  pairs,
  position,
  select,
  mode,
  toggle,
  launch,
  close,
}: MessageView & {
  p: Project
  workers: Worker[]
  position: Position
  select: (pair: Position) => void
  mode: Mode
  toggle: (mode: Mode) => void
  launch: (panel: Panel) => void
  close: () => void
}) {
  const { accounts } = useContext(MapAccounts)
  const pendingMode = mode === 'Pending'
  const matchFilter = mode === 'Messages' && filter && filter !== 'All' && filter !== 'Pending'
  const needPending = pendingMode && filter !== 'Pending'
  const messages = useMemo(() => (needPending ? mapPairs(p, 'Messages') : []), [p, needPending])
  const { visible: waiting } = useMapMessages(
    p,
    messages,
    undefined,
    false,
    needPending ? 'Pending' : undefined,
  )
  const visible = needPending ? waiting : pendingMode || matchFilter ? pairs : undefined
  const { routes, max, address } = useMemo(
    () => matrixRoutes(p, people, accounts, visible),
    [p, people, accounts, visible],
  )
  const { avatars, messageColor } = useMapLook()
  const { sender } = useMapAccents()
  const [finding, setFinding] = useState(false)
  const focusJump = useRef(false)
  const active = useRef<HTMLButtonElement>(null)
  const currentMode = useRef<HTMLButtonElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const initial = useRef(true)
  const y = people.findIndex((w) => w.id === position.from)
  const x = people.findIndex((w) => w.id === position.to)
  useLayoutEffect(() => {
    // A refresh can replace a receipt or disable the last pending jump
    // without moving the selected cell. Keep Escape inside the dialog.
    if (focusJump.current) {
      focusJump.current = false
      active.current?.focus({ preventScroll: true })
      active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    const focused = document.activeElement
    const target = active.current ?? currentMode.current
    if (
      target?.closest('dialog[open]') &&
      (initial.current || focused === document.body || focused?.matches(':disabled'))
    )
      target.focus({ preventScroll: initial.current })
    initial.current = false
  })
  useLayoutEffect(() => {
    active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [position, x, y])
  useLayoutEffect(() => {
    // A phone rotation or a wrapped footer can hide the current direction
    // without changing either agent. Leave normal manual scrolling alone.
    const observer = new ResizeObserver(() =>
      active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
    )
    if (viewport.current) observer.observe(viewport.current)
    return () => observer.disconnect()
  }, [])
  const from = people[y],
    to = people[x]
  const valid = !!from && !!to && from !== to
  const selected = routes.get(routeId(position.from, position.to)) ?? { count: 0 }
  const { row, latest, oldest, count } = selected
  const receipt = pendingMode ? oldest?.message : latest
  const review = valid && (!row || row.link) ? address(from.id, to.id) : undefined
  const split = valid ? splitChats(p, from, to) : undefined
  const rules = mode === 'Rules'
  function move(e: KeyboardEvent<HTMLTableElement>) {
    if (e.altKey || e.metaKey || e.ctrlKey || e.nativeEvent.isComposing) return
    const last = people.length - 1
    let nextY = y,
      nextX = x
    switch (e.key) {
      case 'ArrowUp':
        nextY -= y - 1 === x ? 2 : 1
        break
      case 'ArrowDown':
        nextY += y + 1 === x ? 2 : 1
        break
      case 'ArrowLeft':
        nextX -= x - 1 === y ? 2 : 1
        break
      case 'ArrowRight':
        nextX += x + 1 === y ? 2 : 1
        break
      case 'Home':
        nextX = y === 0 ? 1 : 0
        break
      case 'End':
        nextX = y === last ? last - 1 : last
        break
      default:
        return
    }
    e.preventDefault()
    // With two people, skipping the diagonal would make every arrow a no-op.
    if (last === 1 && (Math.abs(nextY - y) === 2 || Math.abs(nextX - x) === 2)) {
      nextY = x
      nextX = y
    }
    if (!people[nextX] || !people[nextY]) return
    e.currentTarget.rows[nextY + 1].cells[nextX + 1].querySelector('button')?.focus({ preventScroll: true })
  }
  return (
    <div className="matrix-content" style={{ '--matrix-count': people.length } as CSSProperties}>
      <div className="matrix-header">
        <h2>
          <span>Connection </span>matrix
        </h2>
        <div className="matrix-modes" role="group" aria-label="Show in matrix">
          {(['Rules', 'Messages', 'Pending'] as const).map((view) => (
            <button
              key={view}
              type="button"
              ref={mode === view ? currentMode : undefined}
              aria-pressed={mode === view}
              onClick={() => toggle(view)}
            >
              {view}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="Find pair"
          title="Find pair"
          aria-haspopup="dialog"
          onClick={() => setFinding(true)}
        >
          <Search size={16} />
        </button>
        <button type="button" className="icon-btn" aria-label="Close matrix" onClick={close}>
          <X size={16} />
        </button>
      </div>
      {finding && (
        <FindPair
          people={people}
          finish={(pair) => {
            if (pair) {
              focusJump.current = true
              select(pair)
            }
            setFinding(false)
          }}
        />
      )}
      <div className="matrix-legend">
        {rules ? (
          <>
            <span>
              <Clock3 size={14} /> Next assignment
            </span>
            <span>
              <Zap size={14} /> Immediate
            </span>
            <span>
              <Pause size={14} /> Paused
            </span>
            <span>
              <TriangleAlert size={14} /> Check
            </span>
          </>
        ) : pendingMode ? (
          <PendingDirections routes={routes} selected={selected} select={select} />
        ) : matchFilter ? (
          <>{filterLabels[filter]} · Matching messages by direction</>
        ) : (
          <>Messages sent in each direction, including pending deliveries.</>
        )}
      </div>
      <div className="matrix-scroller" ref={viewport}>
        <table aria-label={mode + ' by sender and recipient'} role="grid" onKeyDown={move}>
          <thead>
            <tr>
              <th className="matrix-axis">
                <span>
                  To <ArrowRight size={13} />
                </span>
                <span>
                  From <ArrowDown size={13} />
                </span>
              </th>
              {people.map((w, j) => (
                <th scope="col" key={w.id} title={w.name} data-highlight={j === x}>
                  <div>
                    <Name w={w} avatars={avatars} />
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {people.map((a, i) => {
              const hue = messageColor === 'sender' && sender(a.id)
              return (
                <tr
                  key={a.id}
                  style={hue ? ({ '--matrix-accent': senderColors[hue] } as CSSProperties) : undefined}
                >
                  <th scope="row" title={a.name} data-highlight={i === y}>
                    <div>
                      <Name w={a} avatars={avatars} />
                    </div>
                  </th>
                  {people.map((b, j) => {
                    if (i === j)
                      return (
                        <td key={b.id} aria-label="Same agent">
                          —
                        </td>
                      )
                    const cell = routes.get(routeId(a.id, b.id)) ?? { count: 0 }
                    const selected = i === y && j === x
                    const label =
                      a.name +
                      ' → ' +
                      b.name +
                      ' · ' +
                      (rules
                        ? directionLabel(cell)
                        : pendingMode
                          ? cell.count + ' pending'
                          : messageCount(cell.count))
                    const choose = () => {
                      if (!selected) select({ from: a.id, to: b.id })
                    }
                    return (
                      <td key={b.id} aria-selected={selected}>
                        <button
                          type="button"
                          aria-label={label}
                          title={label}
                          data-state={
                            rules
                              ? cell.row
                                ? (cell.row.link?.rule ?? 'review')
                                : 'none'
                              : cell.count
                                ? 'traffic'
                                : 'none'
                          }
                          ref={selected ? active : undefined}
                          tabIndex={selected || (!valid && i === 0 && j === 1) ? 0 : -1}
                          style={
                            !rules && cell.count
                              ? ({
                                  '--strength': Math.round(9 + 25 * Math.sqrt(cell.count / max)) + '%',
                                } as CSSProperties)
                              : undefined
                          }
                          onFocus={choose}
                          onClick={choose}
                        >
                          {rules ? glyph(cell) : cell.count || '·'}
                        </button>
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <footer>
        {valid ? (
          <>
            <div className="matrix-selection" aria-live="polite">
              <strong>
                <span className="matrix-person" title={from.name}>
                  <Name w={from} avatars={false} />
                </span>
                <ArrowRight size={14} aria-label="to" />
                <span className="matrix-person" title={to.name}>
                  <Name w={to} avatars={false} />
                </span>
              </strong>
              <span>
                {pendingMode
                  ? [count + ' pending', oldest?.pending && filterLabels[oldest.pending]]
                      .filter(Boolean)
                      .join(' · ')
                  : directionLabel(selected) + ' · ' + messageCount(count)}
                {!review && ' · Check accounts or connection'}
              </span>
            </div>
            <div className="matrix-actions">
              <button
                type="button"
                className="btn"
                title="Swap sender and recipient"
                aria-label="Swap sender and recipient"
                onClick={() => select({ from: to.id, to: from.id })}
              >
                <ArrowLeftRight size={15} />
              </button>
              {split && (
                <button
                  key={split.split?.address}
                  type="button"
                  className="btn matrix-exchange"
                  aria-label="Open exchange"
                  title="Open both chats with their exchange"
                  onClick={() => launch({ ...split, tab: 'exchange' })}
                >
                  <MessagesSquare size={15} aria-hidden /> <span>Exchange</span>
                </button>
              )}
              {receipt && (
                <button
                  type="button"
                  key={JSON.stringify([from.id, to.id, receipt.id, receipt.at])}
                  className="btn"
                  onClick={() => launch({ kind: 'message', id: receipt.id })}
                >
                  {pendingMode ? 'Oldest pending' : 'Latest receipt'}
                </button>
              )}
              <button
                type="button"
                key={review}
                className="btn primary"
                disabled={!review}
                onClick={() =>
                  launch({
                    kind: 'message',
                    worker: from.id,
                    source: to.id,
                    tab: 'rule',
                    connectionReview: review,
                  })
                }
              >
                {row ? 'Edit rule' : 'Add rule'}
              </button>
            </div>
          </>
        ) : (
          <span role="status">This pair changed. Choose another direction.</span>
        )}
      </footer>
    </div>
  )
}

export function ConnectionMatrix({ workers, open, from, to, filter, pairs }: Props) {
  const { project } = useContext(MapAccounts)
  const panel = useRef<HTMLDialogElement>(null)
  const [position, select] = useState<Position>()
  const [mode, toggle] = useState<Mode>(filter === 'Pending' ? 'Pending' : filter ? 'Messages' : 'Rules')
  const [shown, show] = useState(false)
  const available = useMemo(() => (project ? matrixPeople(project, workers) : []), [project, workers])
  if (!project || (!shown && available.length < 2)) return null
  function start() {
    // Start a fresh Messages view on a matching direction, even when
    // there is just one exchange on the far side of a sparse grid.
    const first = !position && !from ? pairs?.[0]?.links[0] : undefined
    const sender =
      available.find((w) => w.id === (from ?? first?.a)) ??
      available.find((w) => w.id === position?.from) ??
      available[0]
    const recipient =
      available.find((w) => w.id === (to ?? first?.b) && w !== sender) ??
      available.find((w) => w.id === position?.to && w !== sender) ??
      available.find((w) => w !== sender)
    if (!sender || !recipient) return
    select({ from: sender.id, to: recipient.id })
    show(true)
    panel.current?.showModal()
  }
  function close() {
    panel.current?.close()
  }
  return (
    <>
      <button
        type="button"
        className="matrix-trigger"
        aria-label="Connection matrix"
        title="Connection matrix"
        aria-haspopup="dialog"
        onClick={start}
      >
        <Grid3X3 size={15} aria-hidden />
        <span>Matrix</span>
      </button>
      {createPortal(
        <dialog
          className="connection-matrix"
          ref={panel}
          aria-label="Connection matrix"
          onClick={(e) => {
            if (e.target === e.currentTarget) close()
          }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.repeat && e.key === 'Enter') e.preventDefault()
          }}
          onClose={(e) => {
            if (!e.currentTarget.open) show(false)
          }}
        >
          {shown && position && (
            <Matrix
              p={project}
              workers={available}
              filter={filter}
              pairs={pairs}
              position={position}
              select={select}
              mode={mode}
              toggle={toggle}
              launch={(panel) => {
                close()
                open(panel)
              }}
              close={close}
            />
          )}
        </dialog>,
        document.body,
      )}
    </>
  )
}
