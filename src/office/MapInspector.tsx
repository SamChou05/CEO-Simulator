import {
  Fragment,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Ref,
} from 'react'
import {
  ArrowUpRight,
  ChevronRight,
  CircleAlert,
  CirclePause,
  Clock3,
  FolderGit2,
  MessageSquare,
  Network,
  Plus,
  Send,
  Waypoints,
  X,
} from 'lucide-react'
import { matchesPeerIssue, receivedQuestion } from '../../server/peer-exchange.mjs'
import { messagePairs } from '../../server/message-pairs.mjs'
import { Avatar } from '../Avatar'
import { confirmedNext, TurnSettings } from '../TurnSettings'
import { gateAction, workGate } from '../attention/workGate.mjs'
import { workerWait } from '../attention/workerWait'
import { attemptReceipts } from '../deferredAttachments'
import type { MissionProject } from '../missions/plan'
import { missionWork, type MissionScope } from '../missions/scope'
import { unique, uniqueById } from '../records'
import { date } from '../details/format'
import { deliveryLabel, deliveryHolds, type DeliveryHold } from '../messageDelivery'
import { currentTask, priorityIssue, statuses } from '../model'
import type { Account, Issue, Message, Panel, Project, Worker } from '../types'
import { acted, type Link, type Pair } from './connections'
import { checkoutGroup, MapAccounts, mapPauseLabel } from './MapCard'
import { deliveryConnections } from '../messageWait'

import { reportedTurn } from './observations'
import { colors, icons } from './Routes'
import './map-inspector.css'

const mapMessageWait = (p: MissionProject, accounts: Account[]) =>
  deliveryConnections(p, { accounts, online: accounts.some((a) => a.online) })

type Props = {
  p: Project
  workers: Worker[]
  pairs: Pair[]
  worker?: Worker
  pair?: Pair
  open: (panel: Panel) => void
  focus: (id?: string) => void
  inspect: (key: string) => void
  scope?: MissionScope
}

function dismissReason(m?: Message) {
  return m?.dismissed && typeof m.dismissReason === 'string' && m.dismissReason.trim()
    ? m.dismissReason
    : undefined
}

// Only expand context for a specific receipt. The collapsed pair can
// represent several unrelated assignments in both directions.
function receiptContext(p: MissionProject, accounts?: Account[], scope?: MissionScope) {
  let waits: ReturnType<typeof mapMessageWait> | undefined
  const exchange = messagePairs(p)
  const peers = new Map(
    uniqueById(p.workers)
      .filter((w) => !w.archived)
      .map((w) => [w.id, w]),
  )
  // Match open peer escalations once per snapshot. Even an invalid second
  // ID must disqualify a message rather than leave the first issue selected.
  const issues = new Set(uniqueById(p.issues))
  const escalations = new Map<string, Issue | undefined>()
  for (const i of p.issues) {
    if (!i.message || i.closed || !('peerQuestion' in i) || !i.peerQuestion) continue
    escalations.set(i.message, issues.has(i) && !escalations.has(i.message) ? i : undefined)
  }
  const replyTargets = new Set(p.messages.map((m) => m.replyTo))
  let runs: ReturnType<typeof attemptReceipts> | undefined
  const current =
    !!p.id?.trim() &&
    !p.activityStale &&
    !p.storageHold &&
    (!scope || unique(p.missions ?? [], scope.mission.id) === scope.mission)
  return (m: Message) => {
    const links = exchange(m)
    if (!links) return
    const reply = m === links.question ? links.reply : undefined
    const replyReason = reply && (!scope || scope.messages.has(reply.id)) ? dismissReason(reply) : undefined
    // A reply's own task may be unrelated work on the answering agent.
    // Neither the shared budget root nor the recipient's run identifies it.
    const returning = m.replyTo !== undefined || m.resume !== undefined
    const source = returning ? (links.reply === m ? links.question : undefined) : m
    const task = returning ? links.request : links.origin
    if (
      !current ||
      !source ||
      !['message', 'question', 'handoff'].includes(m.kind) ||
      !m.from ||
      !peers.has(m.from) ||
      !peers.has(m.to) ||
      (replyTargets.has(source.id) && links.question !== source) ||
      (scope && (!scope.messages.has(m.id) || !scope.messages.has(source.id)))
    )
      return { replyReason }

    function accountWait() {
      if (!accounts?.length || p.demo || p.paused || m.state !== 'sent') return
      waits ??= mapMessageWait(p, accounts)
      return waits(m)
    }
    const issue = escalations.get(m.id)
    const run = peers.get(m.to)?.run
    const inbox =
      !!issue &&
      !p.demo &&
      !returning &&
      receivedQuestion(m) &&
      matchesPeerIssue(issue, m, task) &&
      Number.isFinite(issue.at) &&
      issue.at >= (m.receivedAt ?? m.at) &&
      (m.receivedAt ?? m.at) >= m.at &&
      run?.delivery !== m.id &&
      (!m.attempt || run?.key !== m.attempt)

    if (!source.task && !m.resume && source.at <= m.at) return { replyReason, wait: accountWait(), inbox }
    if (
      !task ||
      source.from !== task.worker ||
      source.task !== task.id ||
      !(task.at <= source.at && source.at <= m.at) ||
      (scope && !scope.tasks.has(task.id)) ||
      typeof task.title !== 'string' ||
      !task.title.trim()
    )
      return { replyReason }
    if ('senderAttempt' in source && source.senderAttempt !== undefined) {
      runs ??= attemptReceipts(p)
      const run = typeof source.senderAttempt === 'string' && runs.confirmed(source.senderAttempt)
      if (!run || run.task !== task || run.attempt.worker !== source.from) return { replyReason }
    }
    return { replyReason, related: task.title, wait: accountWait(), inbox }
  }
}

type Row = {
  link: Link
  accountWait?: string
  inbox?: boolean
  related?: string
  more?: number
  sameRequest?: string
  replyReason?: string
  visit: () => void
  onFocus?: () => void
  reveal?: Ref<HTMLButtonElement>
}

function ConnectionRow({
  accountWait,
  inbox,
  link,
  related,
  more = 0,
  sameRequest,
  replyReason,
  visit,
  onFocus,
  reveal,
}: Row) {
  const Icon = link.queuePaused ? CirclePause : icons[link.kind]
  const receipt = link.receipt?.state
  const alert =
    link.priority === 0 || link.priority === 1 || receipt === 'failed' || !!link.message?.deliveryHold
  const waiting =
    accountWait ||
    link.queuePaused ||
    link.kind === 'dependency' ||
    link.waits?.some((edge) => edge.relation === 'Shared files')
  return (
    <button
      type="button"
      className="mi-row"
      data-kind={link.kind}
      data-receipt={receipt}
      data-attention={alert && !sameRequest ? 'action' : waiting ? 'wait' : undefined}
      style={{ '--mi-color': colors[link.kind] } as CSSProperties}
      title={sameRequest && 'Same request as “' + sameRequest + '”'}
      ref={reveal}
      onFocus={onFocus}
      onClick={visit}
    >
      <span className="mi-symbol">
        <Icon size={15} aria-hidden />
      </span>
      <span className="mi-copy">
        <strong>{link.heading}</strong>
        <span className="mi-state">
          {sameRequest ? 'Same request · ' : alert && <CircleAlert size={12} aria-hidden />}
          {link.kind === 'delegation' && 'Delegation · '}
          {link.state}
          {accountWait && ' · ' + accountWait}
          {receipt === 'reply' && (inbox ? ' · Answer in Inbox' : ' · Reply pending')}
        </span>
        <span className="mi-snippet">{link.detail}</span>
        {replyReason && <span>Reply dismissed · {replyReason}</span>}
        {related && (
          <span className="mi-related">
            Related task · <bdi>{related}</bdi>
          </span>
        )}
      </span>
      <span className="mi-end">
        <ChevronRight size={14} aria-hidden />
        {more > 0 && (
          <span className="mi-count" aria-label={more + ' more links'}>
            +{more}
          </span>
        )}
      </span>
    </button>
  )
}

const pageSize = 40

// connectionOrder places acted receipts last. Keep every live route and
// the original question for a pending reply, even deep in a scoped pair.
function receiptPage(links: Link[], limit: number, focused?: string) {
  if (links.length <= limit) return { rows: links }
  const questions = new Set<string>()
  let next: string | undefined
  const rows = links.filter((link) => {
    if (!link.message || !acted(link)) {
      if (link.reply && link.message?.replyTo) questions.add(link.message.replyTo)
      return true
    }
    if (questions.has(link.message.id) || limit-- > 0 || link.key === focused) return true
    next ??= link.key
    return false
  })
  return { rows, next }
}

function ConnectionRows({
  p,
  scope,
  pair,
  pairs,
  open,
  inspect,
}: Pick<Props, 'p' | 'scope' | 'pair' | 'pairs' | 'open' | 'inspect'>) {
  const { accounts } = useContext(MapAccounts)
  const context = useMemo(() => {
    if (pair?.links.some((link) => link.message)) return receiptContext(p, accounts, scope)
  }, [p, pair, scope, accounts])
  const [history, update] = useState<{ limit: number; reveal?: string }>({ limit: pageSize })
  const [focused, keep] = useState<string>()
  const reveal = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    reveal.current?.focus()
  }, [history])
  const page = pair && receiptPage(pair.links, history.limit, focused)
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
          onFocus={pair ? () => keep(link.key) : undefined}
          reveal={history.reveal === link.key ? reveal : undefined}
          accountWait={wait?.label}
          inbox={info?.inbox}
          link={link}
          sameRequest={same}
          related={info?.related}
          replyReason={info?.replyReason}
          more={'links' in item ? item.links.length - 1 : 0}
          visit={() => (pair ? open(link.target) : inspect(item.key))}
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
}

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

export function MapInspector({ p, workers, pairs, worker, pair, open, focus, inspect, scope }: Props) {
  const { lookup } = useContext(MapAccounts)
  const heading = useRef<HTMLHeadingElement>(null)
  // Keep keyboard focus inside the inspector when its triggering row disappears.
  function select(id?: string) {
    heading.current?.focus({ preventScroll: true })
    focus(id)
  }
  const first = pair?.links[0]
  const peers = worker
    ? checkoutGroup(p, worker).filter((w) => w.id !== worker.id)
    : first
      ? p.workers.filter((w) => w.id === first.a || w.id === first.b)
      : []
  const count = pair?.links.length ?? pairs.length
  const branch = worker?.cwd && worker.cwd !== p.cwd ? worker.branch : p.branch
  const sharedAcrossAccounts =
    worker &&
    lookup &&
    peers.some((peer) => (peer.accountId ?? 'default') !== (worker.accountId ?? 'default'))
  const title = worker ? 'Agent' : pair ? 'Connection details' : 'Connections'
  return (
    <aside className="map-inspector" aria-label="Map inspector">
      <div className="mi-head">
        <Waypoints size={16} aria-hidden />
        <h3 ref={heading} tabIndex={-1}>
          {title}
        </h3>
        {!worker && <span className="mi-count">{count}</span>}
        {(worker || pair) && (
          <button type="button" className="mi-clear" aria-label="Clear selection" onClick={() => select()}>
            <X size={14} aria-hidden /> Clear
          </button>
        )}
      </div>
      <div className="mi-scroll" key={JSON.stringify([p.id, worker?.id, pair?.key])}>
        {worker && <CurrentWork p={p} worker={worker} scope={scope} open={open} />}
        {(worker || pair) && (
          <div className="mi-peers" data-pair={!!pair || undefined}>
            {worker && (
              <div className="mi-checkout">
                {worker.provider === 'claude' ? (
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
          </div>
        )}
        {worker && (
          <h4>
            Connections <span className="mi-count">{count}</span>
          </h4>
        )}
        <div className="mi-list" data-detail={!!pair || undefined}>
          <ConnectionRows
            key={scope?.mission.id}
            p={p}
            scope={scope}
            pair={pair}
            pairs={pairs}
            open={open}
            inspect={(key) => {
              heading.current?.focus({ preventScroll: true })
              inspect(key)
            }}
          />
        </div>
        {!count && (
          <div className="mi-empty">
            <Network size={21} aria-hidden />
            <strong>No visible connections</strong>
            {!worker && <span>Select an agent to inspect its work and checkout.</span>}
          </div>
        )}
      </div>
    </aside>
  )
}
