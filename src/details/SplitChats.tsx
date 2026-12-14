import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
} from 'react'
import {
  ArrowLeftRight,
  ArrowRight,
  Columns2,
  Maximize2,
  MessagesSquare,
  Minimize2,
  Pin,
  Send,
  X,
} from 'lucide-react'
import { agentLabels } from '../agentLabel'
import { resolveSplit } from '../splitChatTarget'
import { turnAccounts } from '../TurnSettings'
import { splitPinLimit, useSplitPins } from '../useSplitPins'
import type { DetailProps, Panel, Worker } from '../types'
import { SideDivider, useChatDivider } from './ChatDivider'
import { ExchangeDividers } from './ExchangeDividers'
import { useExchangeDock } from './ExchangeDock'
import ConversationPanels from './ConversationPanels'
import { SplitChatAction } from './Panel'
import { SplitExchange, useExchange } from './SplitExchange'
import { bookmark } from './ThreadFind'
import './split-chats.css'

const small = window.matchMedia('(max-width: 849px)')
const wide = window.matchMedia('(min-width: 1110px)')
function watch(update: () => void) {
  small.addEventListener('change', update)
  wide.addEventListener('change', update)
  return () => {
    small.removeEventListener('change', update)
    wide.removeEventListener('change', update)
  }
}
const columns = () => (small.matches ? 1 : wide.matches ? 3 : 2)

// Messages rewrap when a pane grows. Anchor each visible chat to the same
// row, waiting until a hidden peer next appears before restoring its place.
function useSplitReading(expanded: boolean) {
  const row = useRef<HTMLDivElement>(null)
  const places = useRef(new Map<HTMLElement, () => void>())
  const offsets = useRef(new Map<HTMLPreElement, number>())
  useLayoutEffect(() => {
    for (const [body, restore] of places.current) {
      if (body.isConnected && !body.clientHeight) continue
      if (body.isConnected) restore()
      places.current.delete(body)
    }
    // A line that fits at full width loses its horizontal scroll offset.
    for (const [code, left] of offsets.current) {
      if (code.isConnected && (expanded || !code.clientWidth)) continue
      if (code.isConnected) code.scrollLeft = left
      offsets.current.delete(code)
    }
  })
  function remember() {
    if (!row.current) return
    for (const pane of row.current.querySelectorAll('[data-split-chat]:not([hidden])')) {
      const body = pane.querySelector<HTMLElement>('.rd-body')
      if (!body?.clientHeight) continue
      const tab = pane.querySelector('.rd-thread-tabs [aria-pressed="true"]')?.textContent ?? ''
      const bottom = body.scrollHeight - body.clientHeight - body.scrollTop < 2
      places.current.set(body, bookmark(body, tab, bottom))
      if (!expanded) {
        for (const code of body.querySelectorAll('pre')) {
          if (code.scrollLeft) offsets.current.set(code, code.scrollLeft)
        }
      }
    }
  }
  return { row, remember }
}

export default function SplitChats(props: DetailProps) {
  const { p, snapshot, panel, open, close, foreground } = props
  const pair = resolveSplit(p, panel, snapshot)
  const width = useSyncExternalStore(watch, columns)
  const mobile = width === 1
  const [exchange, showExchange] = useState(panel.tab === 'exchange')
  const [expanded, expand] = useState(false)
  const showHistory = exchange && !expanded
  const exchangeId = useId()
  const toggle = useRef<HTMLButtonElement>(null)
  const focused = showHistory && width < 3
  const [flipped, flip] = useState(false)
  const [active, select] = useState(panel.split?.left)
  const { row, remember } = useSplitReading(expanded)
  const resumeExchange = useRef(false)
  const priorWidth = useRef(width)
  useLayoutEffect(() => {
    // Crossing a breakpoint may remove the focused dock control or handle.
    if (priorWidth.current === width) return
    priorWidth.current = width
    if (showHistory && foreground !== false && document.activeElement === document.body) {
      toggle.current?.focus({ preventScroll: true })
    }
  }, [width, showHistory, foreground])
  useLayoutEffect(() => {
    if (!showHistory || !resumeExchange.current) return
    resumeExchange.current = false
    // A previously opened Exchange stays mounted while a chat is expanded.
    const history = row.current?.querySelector('.split-exchange')
    const target =
      history?.querySelector<HTMLInputElement>('input[type="search"]') ??
      history?.querySelector<HTMLButtonElement>('button')
    target?.focus({ preventScroll: true })
  }, [showHistory, row])
  const { value, divider, space } = useChatDivider(row)
  const workers = pair && flipped ? ([pair[1], pair[0]] as const) : pair
  const pins = useSplitPins(p, turnAccounts(snapshot))
  const pinned = !!workers && pins.pinned(...workers)
  const full = !pinned && pins.pairs.length >= splitPinLimit
  const pinLabel = pinned ? 'Unpin split chats' : 'Pin split chats'
  const { labels, tags } = useMemo(() => {
    const tags = new Map<string, string>()
    return { labels: agentLabels(p.workers, tags), tags }
  }, [p.workers])
  const label = (w: Worker) => labels.get(w.id) ?? w.name
  function name(w: Worker) {
    const tag = tags.get(w.id)
    if (!tag) return <bdi>{label(w)}</bdi>
    return (
      <span className="split-identity">
        <bdi>{w.name}</bdi>
        <small>{tag}</small>
      </span>
    )
  }
  function openFromPair(next: Panel) {
    if (next.kind !== 'message' || next.id) return open(next)
    // Only an unaddressed composer inherits the other chat. An explicit
    // /tell, /ask or /handoff may be directed to a third teammate.
    const peer = pair?.some((w) => w.id === next.worker && w.provider !== 'claude')
      ? pair.find((w) => w.id !== next.worker && w.provider !== 'claude')
      : undefined
    const source = next.source ?? peer?.id
    open({ ...next, source, split: panel.split })
  }
  function compose(from: Worker, to: Worker) {
    const title = 'Compose from ' + label(from) + ' to ' + label(to)
    return (
      <button
        type="button"
        className="split-compose"
        title={title}
        aria-label={title}
        onClick={() => openFromPair({ kind: 'message', worker: from.id, source: to.id })}
      >
        <Send size={14} aria-hidden />
        {name(from)} <ArrowRight size={13} aria-hidden /> {name(to)}
      </button>
    )
  }
  const enabled = workers && !workers.some((w) => w.provider === 'claude')
  const history = useExchange(p, exchange && enabled ? workers : undefined)
  function dismissExchange() {
    showExchange(false)
    toggle.current?.focus({ preventScroll: true })
  }
  const { dock, picker } = useExchangeDock(exchangeId, dismissExchange)
  const wideExchange = history && showHistory && width === 3
  const [repeat, setRepeat] = useState(false)
  function restore() {
    remember()
    expand(false)
    if (exchange && width < 3) toggle.current?.focus({ preventScroll: true })
  }
  function escape(event: KeyboardEvent) {
    if (
      !expanded ||
      !workers ||
      mobile ||
      event.key !== 'Escape' ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing
    )
      return
    event.preventDefault()
    if (event.currentTarget.querySelector('.split-picks')) {
      row.current?.querySelector<HTMLElement>('[data-split-chat]:not([hidden]) .split-expand')?.focus()
    }
    restore()
  }
  function expandAction(w: Worker) {
    const title = expanded ? 'Restore split chats' : 'Expand chat with ' + label(w)
    return (
      <button
        type="button"
        className="rd-icon split-expand"
        aria-label={title}
        title={expanded ? title + ' (Esc)' : title}
        onClick={() => {
          if (expanded) return restore()
          remember()
          select(w.id)
          expand(true)
        }}
      >
        {expanded ? <Minimize2 size={16} aria-hidden /> : <Maximize2 size={16} aria-hidden />}
      </button>
    )
  }
  const choices = workers && (
    <div className="split-picks" role="group" aria-label="Choose chat">
      {workers.map((w) => (
        <button
          type="button"
          key={w.id}
          title={label(w)}
          aria-label={label(w)}
          aria-pressed={!showHistory && active === w.id}
          onClick={() => {
            if (expanded && w.id !== active) remember()
            select(w.id)
            if (!expanded) showExchange(false)
          }}
        >
          {name(w)}
        </button>
      ))}
    </div>
  )
  const switcher = enabled && (
    <button
      ref={toggle}
      type="button"
      className="split-exchange-toggle"
      title="See messages and rules between these agents"
      aria-expanded={showHistory}
      aria-controls={history ? exchangeId : undefined}
      onClick={() => {
        resumeExchange.current = expanded && exchange
        if (expanded) restore()
        showExchange(!showHistory)
      }}
    >
      <MessagesSquare size={15} aria-hidden /> Exchange
    </button>
  )
  const messages = enabled && (
    <div className="split-messages" role="group" aria-label="Message between agents">
      {compose(workers[0], workers[1])}
      {!mobile && switcher}
      {wideExchange && picker}
      {compose(workers[1], workers[0])}
    </div>
  )
  return (
    <>
      <div className="split-top" onKeyDown={escape}>
        <h2>
          <Columns2 size={17} aria-hidden /> Split chats
        </h2>
        {mobile ? switcher : messages}
        {workers && pins.ready(workers) && (
          <button
            type="button"
            className="icon-btn split-pin"
            aria-label={pinLabel}
            aria-description="Pinned pairs appear in Quick search and both thread menus."
            aria-pressed={pinned}
            disabled={full}
            title={pinned ? pinLabel : 'Pin this pair in Quick search and both thread menus'}
            onClick={() => pins.toggle(workers)}
          >
            <Pin size={16} fill={pinned ? 'currentColor' : 'none'} aria-hidden />
          </button>
        )}
        {!mobile && expanded && choices}
        {workers && !mobile && !expanded && (
          <button
            type="button"
            className="icon-btn"
            title="Swap sides"
            aria-label="Swap sides"
            onClick={() => flip(!flipped)}
          >
            <ArrowLeftRight size={16} />
          </button>
        )}
        <button
          type="button"
          className="icon-btn"
          aria-label="Close split chats"
          title="Close split chats"
          onClick={close}
        >
          <X size={18} />
        </button>
      </div>
      {workers && (full || pins.temporary) && (
        <div className="split-pin-note" role="status">
          {full
            ? 'You have ' + splitPinLimit + ' pinned pairs. Unpin one to add this pair.'
            : 'Pair pins last only until this tab reloads.'}
        </div>
      )}
      {!workers ? (
        <p className="blank" role="alert">
          This pair changed. Reopen the chats from the current team.
        </p>
      ) : (
        <>
          {mobile && choices}
          {mobile && messages}
          <div
            className="split-columns"
            ref={row}
            data-narrow={mobile || expanded}
            data-exchange={exchange ? (expanded ? 'hidden' : focused ? 'only' : dock) : undefined}
            onKeyDown={escape}
            style={{ '--split-left': value + '%' } as CSSProperties}
          >
            {workers.map((w) => {
              const showing = !focused && ((!mobile && !expanded) || active === w.id)
              return (
                <section
                  key={w.id}
                  data-split-chat={w.id}
                  aria-label={'Chat with ' + label(w)}
                  hidden={!showing}
                  onFocusCapture={() => select(w.id)}
                >
                  <SplitChatAction.Provider value={mobile ? null : expandAction(w)}>
                    <ConversationPanels
                      {...props}
                      open={openFromPair}
                      splitPane
                      splitReceipts={!expanded && !focused && !repeat ? history?.receipts : undefined}
                      panel={{ kind: 'thread', id: w.id }}
                      foreground={foreground !== false && showing}
                      parentPanel={panel}
                    />
                  </SplitChatAction.Provider>
                </section>
              )
            })}
            {history && (
              <SplitExchange
                id={exchangeId}
                p={p}
                snapshot={snapshot}
                exchange={history}
                repeat={focused ? undefined : repeat}
                setRepeat={setRepeat}
                open={openFromPair}
                dismiss={dismissExchange}
              />
            )}
            {wideExchange &&
              (dock === 'center' ? (
                <ExchangeDividers controls={exchangeId} dismiss={dismissExchange} />
              ) : (
                <SideDivider dock={dock} space={space} controls={exchangeId} dismiss={dismissExchange} />
              ))}
            {!mobile && !expanded && !exchange && divider}
          </div>
        </>
      )}
    </>
  )
}
