import { noCheckout } from '../../server/agent-modules.mjs'
import {
  Component,
  createRef,
  Fragment,
  memo,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from 'react'
import {
  ArrowUpRight,
  ChevronRight,
  CircleAlert,
  CirclePause,
  Clock3,
  Columns2,
  FolderGit2,
  MessageSquare,
  MessagesSquare,
  Network,
  Plus,
  Send,
  Waypoints,
  Workflow,
  X,
} from 'lucide-react'
import { splitChats } from '../splitChatTarget'
import { MapBuildReview, suggestedPair } from './MapBuildReview'
import { ruleHold, type MapRule } from './mapRules'
import { MapRuleList } from './MapRuleList'
import { mapMessage } from './mapMessage'
import { mapMessageWait, dismissReason, receiptContext } from './mapReceiptContext'
import { Avatar } from '../Avatar'
import { confirmedNext, TurnSettings } from '../TurnSettings'
import { gateAction, workGate } from '../attention/workGate.mjs'
import { workerWait } from '../attention/workerWait'
import type { MissionProject } from '../missions/plan'
import { missionWork, type MissionScope } from '../missions/scope'
import { uniqueById } from '../records'
import { date } from '../details/format'
import { deliveryLabel, deliveryHolds, type DeliveryHold } from '../messageDelivery'
import { currentTask, priorityIssue, statuses } from '../model'
import type { Message, Panel, Project, Worker } from '../types'
import { acted, type Link, type Pair } from './connections'
import { checkoutGroup, MapAccounts, mapPauseLabel } from './MapCard'
import { MapWaits } from './MapWaits'
import { MapLabelEditor } from './MapLabelEditor'

import { reportedTurn } from './observations'
import { PairConversation } from './PairConversation'
import { PairReview, pairReviews } from './PairReview'
import { colors, icons } from './Routes'
import './map-inspector.css'

type Props = {
  p: Project
  workers: Worker[]
  pairs: Pair[]
  worker?: Worker
  pair?: Pair
  projectConflict?: boolean
  messageContext?: ReturnType<typeof receiptContext>
  messageEmpty?: string
  messageGuide?: ReactNode
  unlabelled?: boolean
  ruleRows?: MapRule[]
  startRule?: () => void
  revealMessage?: string
  open: (panel: Panel) => void
  focus: (id?: string) => void
  inspect: (key: string, source?: 'list') => void
  scope?: MissionScope
}

type Row = {
  link: Link
  overview: boolean
  accountWait?: string
  related?: string
  more?: number
  sameRequest?: string
  replyReason?: string
  visit: (keyboard: boolean) => void
  onFocus?: () => void
  selected?: boolean
  reveal?: Ref<HTMLButtonElement>
}

function ConnectionRow({
  accountWait,
  link,
  overview,
  related,
  more = 0,
  sameRequest,
  replyReason,
  visit,
  onFocus,
  selected,
  reveal,
}: Row) {
  const Icon = link.rule ? Workflow : link.queuePaused ? CirclePause : icons[link.kind]
  const receipt = link.receipt?.state
  const alert =
    link.priority === 0 || link.priority === 1 || receipt === 'failed' || !!link.message?.deliveryHold
  const waiting =
    accountWait ||
    link.queuePaused ||
    link.kind === 'dependency' ||
    link.waits?.some((edge) => edge.relation === 'Shared files')
  const state = [
    sameRequest && 'Same request',
    link.kind === 'delegation' && 'Delegation',
    link.state,
    accountWait,
    receipt === 'reply' && link.receipt?.text,
  ]
    .filter(Boolean)
    .join(' · ')
  const dismissed = replyReason && 'Reply dismissed · ' + replyReason
  const extra = more > 0 && more + ' more links'
  // Offscreen overview rows may not have laid out their text yet. Keep
  // their complete names on the buttons themselves for screen reader users.
  const label = overview
    ? [
        link.heading,
        state,
        link.sharing,
        link.detail,
        dismissed,
        related && 'Related task · ' + related,
        extra,
      ]
        .filter(Boolean)
        .join(' ')
    : undefined
  return (
    <button
      type="button"
      className="mi-row"
      aria-label={label}
      aria-current={selected || undefined}
      data-kind={link.kind}
      data-receipt={receipt}
      data-attention={alert && !sameRequest ? 'action' : waiting ? 'wait' : undefined}
      style={{ '--mi-color': colors[link.kind] } as CSSProperties}
      title={sameRequest && 'Same request as “' + sameRequest + '”'}
      ref={reveal}
      onFocus={onFocus}
      onClick={(event) => visit(event.detail === 0)}
    >
      <span className="mi-symbol">
        <Icon size={15} aria-hidden />
      </span>
      <span className="mi-copy">
        <strong>{link.heading}</strong>
        <span className="mi-state">
          {alert && !sameRequest && <CircleAlert size={12} aria-hidden />}
          {state}
        </span>
        {link.sharing && <span>{link.sharing}</span>}
        {link.detail && <span className="mi-snippet">{link.detail}</span>}
        {dismissed && <span>{dismissed}</span>}
        {related && (
          <span className="mi-related">
            Related task · <bdi>{related}</bdi>
          </span>
        )}
      </span>
      <span className="mi-end">
        <ChevronRight size={14} aria-hidden />
        {extra && (
          <span className="mi-count" aria-label={extra}>
            +{more}
          </span>
        )}
      </span>
    </button>
  )
}

function requestedReceipt(p: MissionProject, pair: Pair, id: string, scope?: MissionScope) {
  const m = mapMessage(p, id, scope)
  if (!m) return
  const [link, duplicate] = pair.links.filter((row) => row.message?.id === id)
  if (
    !duplicate &&
    link?.message === m &&
    link.receipt &&
    link.target.kind === 'message' &&
    link.target.id === id &&
    link.a === m.from &&
    link.b === m.to &&
    pair.key === JSON.stringify([link.a, link.b].sort())
  )
    return link
}

const pageSize = 40

// connectionOrder places acted receipts last. Keep every live route and
// the original question for a pending reply, even deep in a scoped pair.
function receiptPage(links: Link[], limit: number, focused?: string, selected?: Link) {
  if (links.length <= limit) return { rows: links }
  const questions = new Set<string>()
  let next: string | undefined
  const rows = links.filter((link) => {
    if (!link.message || !acted(link)) {
      if (link.reply && link.message?.replyTo) questions.add(link.message.replyTo)
      return true
    }
    if (questions.has(link.message.id) || limit-- > 0 || link.key === focused || link === selected)
      return true
    next ??= link.key
    return false
  })
  return { rows, next }
}

// Inspect only the focused button before React reorders its siblings. After
// layout a displaced row and one manually scrolled away look identical.
type Anchor = { row: Element; body: HTMLElement; offset: number }
class ReceiptList extends Component<{ detail: boolean; children: ReactNode }> {
  private list = createRef<HTMLDivElement>()

  getSnapshotBeforeUpdate(): Anchor | null {
    const row = document.activeElement
    const list = this.list.current
    if (!this.props.detail || !list || row?.parentElement !== list || !row.matches('.mi-row:focus-visible'))
      return null
    const body = list.parentElement
    if (!body || document.hidden || body.closest('[inert], [aria-hidden="true"], [hidden]')) return null
    const item = row.getBoundingClientRect()
    const view = body.getBoundingClientRect()
    if (item.top >= view.bottom || item.bottom <= view.top) return null
    return { row, body, offset: item.top - view.top }
  }

  componentDidUpdate(_props: unknown, _state: unknown, before: Anchor | null) {
    if (!before || before.row !== document.activeElement) return
    const { row, body, offset } = before
    if (body.closest('[inert], [aria-hidden="true"], [hidden]')) return
    const view = body.getBoundingClientRect()
    const item = row.getBoundingClientRect()
    const shift = item.top - view.top - offset
    if (view.height && shift) body.scrollTop += shift
  }

  render() {
    return (
      <div ref={this.list} className="mi-list" data-detail={this.props.detail || undefined}>
        {this.props.children}
      </div>
    )
  }
}

const ConnectionRows = memo(function ConnectionRows({
  p,
  scope,
  pair,
  pairs,
  revealMessage,
  open,
  inspect,
  context,
}: Pick<Props, 'p' | 'scope' | 'pair' | 'pairs' | 'revealMessage' | 'open' | 'inspect'> & {
  context?: ReturnType<typeof receiptContext>
}) {
  const [history, update] = useState<{ limit: number; reveal?: string }>({ limit: pageSize })
  const [focused, keep] = useState<string>()
  const reveal = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    reveal.current?.focus()
  }, [history])
  // A jump belongs to this project, mission, pair and entry. Keep just
  // its identity across snapshots, never a stale message or a page offset.
  const target = useMemo(
    () => (pair && revealMessage ? requestedReceipt(p, pair, revealMessage, scope) : undefined),
    [p, pair, revealMessage, scope],
  )
  const m = target?.message
  const identity = m && JSON.stringify([m.from, m.to, m.at, m.kind])
  const [original] = useState(identity)
  const selected = identity === original ? target : undefined
  const jump = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const row = jump.current
    if (!row || document.activeElement === row) return
    row.focus({ preventScroll: true })
    if (document.activeElement === row) row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [])
  const page = pair && receiptPage(pair.links, history.limit, focused, selected)
  // Multiple work links can point to one approval. Keep each route clickable
  // but highlight the decision once. Equal titles need not be the same issue.
  const seen = new Map<string, string>()
  const rows: (Link | Pair)[] = page?.rows ?? pairs
  const buttons = rows.map((item) => {
    const link = 'links' in item ? item.links[0] : item
    const info = link.message && context?.(link.message)
    const { kind, id } = link.target
    const request = id && (kind === 'issue' || kind === 'usage') ? kind + ':' + id : undefined
    const same = request && seen.get(request)
    if (request && !same) seen.set(request, link.heading)
    const wait = info?.wait
    const recovery = wait?.link
    return (
      <Fragment key={item.key}>
        <ConnectionRow
          key={selected === link ? 'selected' : 'row'}
          overview={!pair}
          selected={selected === link}
          onFocus={pair ? () => keep(selected === link ? undefined : link.key) : undefined}
          reveal={selected === link ? jump : history.reveal === link.key ? reveal : undefined}
          accountWait={wait?.label ?? link.accountWait}
          link={link}
          sameRequest={same}
          related={info?.related}
          replyReason={info?.replyReason}
          more={'links' in item ? item.links.length - 1 : 0}
          visit={(keyboard) => (pair ? open(link.target) : inspect(item.key, keyboard ? 'list' : undefined))}
        />
        {wait && recovery && (
          <button
            type="button"
            className="mi-recovery"
            key={wait.key}
            aria-label={recovery.label + ' · ' + wait.owner + ' · ' + wait.label}
            onClick={() => open(recovery.panel)}
          >
            {recovery.label}
            <ChevronRight size={13} aria-hidden />
          </button>
        )}
      </Fragment>
    )
  })
  return (
    <>
      {buttons}
      {pair && page?.next && (
        <button
          type="button"
          className="mi-more"
          onClick={() => update({ limit: history.limit + pageSize, reveal: page.next })}
        >
          Show more receipts · {rows.length} of {pair.links.length} links shown
        </button>
      )}
    </>
  )
})

function questionStatus(m: Message, hold?: DeliveryHold) {
  if (m.state === 'acted' && !m.dismissed && !m.failed)
    return m.actedByUser ? 'Answer recorded by you' : 'Answered'
  return deliveryLabel(m, hold)
}

function CurrentWork({ p, worker, scope, open }: Pick<Props, 'p' | 'scope' | 'open'> & { worker: Worker }) {
  const { accounts, lookup } = useContext(MapAccounts)
  const account = lookup?.(worker)
  // Questions from the developer have one recipient and no agent-to-agent edge.
  const hold = deliveryHolds(p)
  const questions = uniqueById(p.messages).filter(
    (m) =>
      m.missionQuestion &&
      m.to === worker.id &&
      (!scope || (scope.mission.id === m.missionQuestion && scope.messages.has(m.id))),
  )
  const questionWait = useMemo(
    () => (accounts?.length ? mapMessageWait(p, accounts) : undefined),
    [p, accounts],
  )
  const task = currentTask(p, worker)
  const work = scope && missionWork(scope, worker, task)
  const gate = workGate(p, task)
  const wait = workerWait(p, task, gate)
  const review = gate && gateAction(p, gate)
  const issue = !gate && priorityIssue(p.issues.filter((i) => i.worker === worker.id))
  const cause = wait ?? (review && { target: review.panel, text: review.label + ' · ' + review.hint })
  const queue = mapPauseLabel(p, worker)
  return (
    <div className="mi-work">
      <div className="mi-person">
        <Avatar skin={worker.skin} size={36} />
        <span className="mi-copy">
          <strong title={worker.name} dir="auto">
            {worker.name}
          </strong>
          <span title={worker.role}>{worker.role}</span>
        </span>
        <MapLabelEditor key={JSON.stringify([p.id, !!p.demo, worker.id])} id={worker.id} />
      </div>
      {account && (
        <div className="mi-account" data-warning={!!account.problem}>
          <bdi>{account.description}</bdi>
        </div>
      )}
      {!p.demo && !p.activityStale && (worker.run?.settings || worker.nextSettings) && (
        <TurnSettings worker={worker} next={confirmedNext(p, worker, accounts)} />
      )}
      {queue && (
        <div className="mi-state">
          <CirclePause size={14} aria-hidden />
          {queue}
          {worker.run && ' · New turns wait'}
        </div>
      )}
      <div className="mi-actions">
        <button type="button" className="mi-thread" onClick={() => open({ kind: 'thread', id: worker.id })}>
          <MessageSquare size={14} aria-hidden /> Open thread
        </button>
        <button
          type="button"
          title={'Message ' + worker.name}
          onClick={() => open({ kind: 'message', source: worker.id })}
        >
          <Send size={14} aria-hidden /> Message
        </button>
      </div>
      {!!questions.length && (
        <details className="mi-questions">
          <summary>Mission questions ({questions.length})</summary>
          {questions.map((m) => (
            <button
              type="button"
              className="mi-task"
              key={m.id}
              onClick={() => open({ kind: 'message', id: m.id })}
            >
              <span className="mi-copy">
                <span className="mi-state">
                  {[questionStatus(m, hold(m)), questionWait?.(m)?.label, date(m.at)]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <strong>{m.text.slice(0, 160)}</strong>
                {dismissReason(m) && <span>{m.dismissReason}</span>}
                {m.state === 'acted' && m.result && (
                  <span className="mi-snippet">{m.result.slice(0, 160)}</span>
                )}
              </span>
              <ChevronRight size={14} aria-hidden />
            </button>
          ))}
        </details>
      )}
      {task ? (
        <button type="button" className="mi-task" onClick={() => open({ kind: 'task', id: task.id })}>
          <span className="mi-copy">
            <span className="mi-state">
              {work === 'other' ? 'Outside mission · ' : work === 'input' ? 'Prerequisite · ' : ''}
              {p.activityStale ? 'Reconnecting' : statuses[task.status]}
            </span>
            <strong>{task.title}</strong>
          </span>
          <ChevronRight size={14} aria-hidden />
        </button>
      ) : worker.run ? (
        <span>
          {work === 'other' && 'Outside mission · '}
          {reportedTurn(p, worker).phase}
        </span>
      ) : (
        <button type="button" className="mi-task" onClick={() => open({ kind: 'task', worker: worker.id })}>
          <Plus size={15} aria-hidden /> Assign task
        </button>
      )}
      {cause ? (
        <button type="button" className="mi-wait" onClick={() => open(cause.target)}>
          {review ? <CircleAlert size={15} aria-hidden /> : <Clock3 size={15} aria-hidden />}
          <span>{cause.text}</span>
          <ChevronRight size={14} aria-hidden />
        </button>
      ) : issue ? (
        <button type="button" className="mi-wait" onClick={() => open({ kind: 'issue', id: issue.id })}>
          <CircleAlert size={15} aria-hidden />
          <span>
            {issue.task && issue.task !== task?.id && 'Other task · '}
            {issue.title}
          </span>
          <ChevronRight size={14} aria-hidden />
        </button>
      ) : null}
    </div>
  )
}

export function MapInspector({
  p,
  workers,
  pairs,
  worker,
  pair,
  projectConflict,
  messageContext,
  messageEmpty,
  messageGuide,
  unlabelled,
  ruleRows,
  startRule,
  open,
  focus,
  inspect,
  scope,
  revealMessage,
}: Props) {
  const ruleMode = !!ruleRows && !scope
  const hold = ruleMode && ruleHold(p, projectConflict)
  const rules = useMemo(() => {
    if (!ruleMode || hold) return []
    if (worker) return ruleRows.filter(({ from, to }) => from === worker || to === worker)
    if (pair) return ruleRows.filter(({ link }) => link && pair.links.includes(link))
    return ruleRows
  }, [ruleRows, ruleMode, hold, worker, pair])
  const { lookup, accounts } = useContext(MapAccounts)
  const context = useMemo(() => {
    if (pair?.links.some((link) => link.message)) return messageContext ?? receiptContext(p, accounts, scope)
  }, [p, pair, scope, accounts, messageContext])
  const heading = useRef<HTMLHeadingElement>(null)
  // Pan, zoom and card movement do not change receipts. Keep the list's
  // handlers stable and dispatch against the latest committed selection.
  const actions = useRef({ open, inspect })
  useLayoutEffect(() => {
    actions.current = { open, inspect }
  }, [open, inspect])
  const rowActions = useMemo(
    () => ({
      open: (panel: Panel) => actions.current.open(panel),
      inspect: (key: string, source?: 'list') => {
        heading.current?.focus({ preventScroll: true })
        actions.current.inspect(key, source)
      },
    }),
    [],
  )
  // Keep keyboard focus inside the inspector when its triggering row disappears.
  function select(id?: string) {
    heading.current?.focus({ preventScroll: true })
    focus(id)
  }
  const first = pair?.links[0]
  const reviews = useMemo(
    () => (pair && !worker && !projectConflict ? pairReviews(p, pair, scope) : []),
    [p, pair, scope, worker, projectConflict],
  )
  const plan = first && suggestedPair(p, first, !!scope)
  const peers = worker
    ? checkoutGroup(p, worker).filter((w) => w.id !== worker.id)
    : first
      ? p.workers.filter((w) => w.id === first.a || w.id === first.b)
      : []
  const count = ruleMode ? rules.length : (pair?.links.length ?? pairs.length)
  const [chat, switchView] = useState<string>()
  const view =
    !worker && pair && peers.length === 2 && context
      ? JSON.stringify([p.id, !!p.demo, scope?.mission.id, scope?.mission.at, pair.key, revealMessage])
      : undefined
  if (chat && chat !== view) switchView(undefined)
  const conversation = !!chat && chat === view
  const toggle = useRef<HTMLButtonElement>(null)
  const reviewList = useRef<HTMLDivElement>(null)
  const back = useRef<'links' | 'reviews' | null>(null)
  useLayoutEffect(() => {
    if (back.current && !conversation) {
      const review = back.current === 'reviews' && reviewList.current?.querySelector('button')
      ;(review || toggle.current)?.focus()
    }
    back.current = null
  }, [conversation])
  const branch = worker?.cwd && worker.cwd !== p.cwd ? worker.branch : p.branch
  const sharedAcrossAccounts =
    worker &&
    lookup &&
    peers.some((peer) => (peer.accountId ?? 'default') !== (worker.accountId ?? 'default'))
  const title = worker
    ? ruleMode
      ? 'Rules · ' + worker.name
      : 'Agent'
    : pair
      ? 'Connection details'
      : ruleMode
        ? 'Completion rules'
        : 'Connections'
  const note =
    !ruleMode && !pair && unlabelled
      ? 'This list includes connections without room for a label on the map.'
      : undefined
  return (
    <aside className="map-inspector" aria-label="Map inspector">
      <div className="mi-head" hidden={conversation}>
        <Waypoints size={16} aria-hidden />
        <h3
          ref={heading}
          tabIndex={-1}
          aria-description={note}
          className={ruleMode ? 'mi-rule-heading' : undefined}
        >
          {title}
        </h3>
        {(!worker || ruleMode) && !hold && <span className="mi-count">{count}</span>}
        {note && <small title={note}>All pairs listed</small>}
        {(worker || pair) && (
          <button
            type="button"
            className="mi-clear"
            aria-label="Clear selection"
            aria-keyshortcuts="Escape"
            onClick={() => select()}
          >
            <X size={14} aria-hidden />
            <kbd aria-hidden>Esc</kbd> Clear
          </button>
        )}
      </div>
      {!conversation && reviews.length > 0 && (
        <div className="mi-pair-reviews" ref={reviewList} role="group" aria-label="Needs your review">
          {reviews.map((review) => (
            <PairReview key={review.key} review={review} open={open} />
          ))}
        </div>
      )}
      <div
        className="mi-scroll"
        hidden={conversation}
        key={JSON.stringify([p.id, p.cwd, !!p.demo, worker?.id, pair?.key, ruleMode])}
      >
        {ruleMode &&
          (hold ? (
            <p className="mi-empty" role="status">
              {hold}
            </p>
          ) : count ? (
            <MapRuleList p={p} rows={rules} worker={worker} pair={!!pair} {...rowActions} />
          ) : (
            <div className="mi-empty">
              <Workflow size={21} aria-hidden />
              <strong>{worker ? 'No rules for this agent' : 'No completion rules yet'}</strong>
              <span>
                Send an update when an agent finishes a task. Choose what to share and when it arrives.
              </span>
              {startRule && (
                <button className="mi-create-rule" type="button" onClick={startRule}>
                  <Plus size={15} aria-hidden />{' '}
                  {worker && worker.provider !== 'claude' ? 'Choose recipient' : 'Choose agents'}
                </button>
              )}
              {messageGuide}
            </div>
          ))}
        {worker && <CurrentWork p={p} worker={worker} scope={scope} open={open} />}
        {(worker || pair) && (
          <div className="mi-peers" data-pair={!!pair || undefined}>
            {worker && (
              <div className="mi-checkout">
                {noCheckout(worker) ? (
                  <>
                    <MessageSquare size={14} aria-hidden />
                    <span>No checkout</span>
                  </>
                ) : worker.provider === 'claude' ? (
                  <>
                    <MessageSquare size={14} aria-hidden />
                    <span>Text only</span>No checkout or tools
                  </>
                ) : (
                  <>
                    <FolderGit2 size={14} aria-hidden />
                    <span title={worker.cwd || p.cwd}>{branch || 'No branch'}</span>
                    {peers.length ? 'Shared checkout' : 'Checkout'}
                  </>
                )}
              </div>
            )}
            {sharedAcrossAccounts && (
              <p className="mi-account-files">Agents on different accounts share files in this checkout.</p>
            )}
            {peers.map((peer) => {
              const visible = workers.some((w) => w.id === peer.id)
              const label = visible
                ? (worker ? 'Focus checkout peer ' : 'Focus participant ') + peer.name
                : 'Open thread for ' + peer.name
              const account = lookup?.(peer).description
              return (
                <span key={peer.id} className="mi-peer">
                  <button
                    type="button"
                    aria-label={label}
                    aria-description={account}
                    title={account ? label + ' · ' + account : label}
                    onClick={() => (visible ? select(peer.id) : open({ kind: 'thread', id: peer.id }))}
                  >
                    <Avatar skin={peer.skin} size={20} />
                    <span>{peer.name}</span>
                    {!visible && <ArrowUpRight size={12} aria-hidden />}
                  </button>
                  {pair && (
                    <button
                      type="button"
                      aria-label={'Message ' + peer.name}
                      title={'Message ' + peer.name}
                      onClick={() => open({ kind: 'message', source: peer.id })}
                    >
                      <Send size={14} aria-hidden />
                    </button>
                  )}
                </span>
              )
            })}
            {pair && peers.length === 2 && (
              <div className="mi-pair-tools">
                {view && (
                  <button
                    type="button"
                    className="mi-conversation"
                    ref={toggle}
                    onClick={() => switchView(view)}
                  >
                    <MessagesSquare size={15} aria-hidden /> View conversation
                    <ChevronRight size={14} aria-hidden />
                  </button>
                )}
                <button
                  type="button"
                  className="mi-split"
                  title="Split chats"
                  aria-label="Split chats"
                  onClick={() => open(splitChats(p, peers[0], peers[1]))}
                >
                  <Columns2 size={15} aria-hidden /> <span>Split chats</span>
                </button>
              </div>
            )}
            {!worker && plan?.pairPlan && (
              <MapBuildReview p={p} pair={plan.pairPlan} open={() => open(plan)} />
            )}
          </div>
        )}
        {worker && !ruleMode && (
          <h4>
            Connections <span className="mi-count">{count}</span>
          </h4>
        )}
        {!ruleMode && !projectConflict && (
          <MapWaits project={p} scope={scope} pair={pair} pairs={pairs} open={rowActions.open} />
        )}
        {!ruleMode && (
          <ReceiptList detail={!!pair}>
            <ConnectionRows
              key={JSON.stringify([scope?.mission.id, revealMessage])}
              revealMessage={revealMessage}
              p={p}
              scope={scope}
              pair={pair}
              pairs={pairs}
              context={context}
              {...rowActions}
            />
          </ReceiptList>
        )}
        {!ruleMode && !count && (
          <div className="mi-empty">
            {messageGuide ?? (
              <>
                <Network size={21} aria-hidden />
                <strong>{messageEmpty ?? 'No visible connections'}</strong>
                {messageEmpty ? (
                  <span>Choose All messages to see the full history.</span>
                ) : (
                  !worker && <span>Select an agent to inspect its work.</span>
                )}
              </>
            )}
          </div>
        )}
      </div>
      {conversation && pair && (
        <PairConversation
          p={p}
          scope={scope}
          peers={peers}
          pair={pair}
          context={context}
          open={open}
          reviews={reviews}
          clear={() => select()}
          back={(destination) => {
            back.current = destination
            switchView(undefined)
          }}
        />
      )}
    </aside>
  )
}
