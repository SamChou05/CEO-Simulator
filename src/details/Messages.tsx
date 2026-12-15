import { usePeerAnswerCheck } from './usePeerAnswerCheck'
import { developerSenders } from '../peerLabels'
import { MessageAnswerOutcome } from './PeerAnswerReceipt'
import { MessageFiles } from './MessageFiles'
import { MessagePreview, messageFields } from './MessagePreview'
import { ReceiptFiles } from './ReceiptFiles'
import { receiptQuestion } from '../work/peerQuestion'
import { deliveryConnections, standaloneDelivery } from '../messageWait'
import { Activity, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { connectionTargets } from './connectCommand'
import { identifier } from '../../server/attempt-evidence.mjs'
import { validDeferredId } from '../../server/deferred-messages.mjs'
import { questionSource, sameQuestionSource, type QuestionSource } from '../../server/message-source.mjs'
import { unique, uniqueById } from '../records'
import { resolveSplit } from '../splitChatTarget'
import { pairPlan } from '../pairPlan'
import { useIntentKey } from '../useIntentKey'
import { clearSentDraft } from '../localDrafts'
import {
  ArrowRight,
  ChartGantt,
  Check,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  CircleX,
  Clock3,
  Eye,
  GitPullRequest,
  MessageSquare,
  Network,
  Pencil,
  Reply,
  Send,
  Star,
  UserRoundPlus,
  UsersRound,
} from 'lucide-react'
import { OpenWorker, ThreadList } from './AgentRows'
import { RecoveryOption } from './RecoveryOption'
import { AttemptHistory } from '../TaskEvidence'
import { DeferredReceipt, DeliveryCost, DeliveryTiming } from '../DeferredDelivery'
import { label as name, status } from '../model'
import type { Message, Project } from '../types'
import type { UsageSnapshot } from '../usage/Usage'
import { DeliveryWait, DeliveryReviews, RecipientQueue, ReplyReceipt } from './ReplyReceipt'
import { HandoffAssignment } from './HandoffAssignment'
import { Withdrawal } from './Withdrawal'
import {
  completionLabel,
  deliveryLabel,
  deliveryState,
  priorReceipt,
  unansweredMissionQuestion,
} from '../messageDelivery'
import { agentLabel, agentLabels } from '../agentLabel'
import { ProjectName } from '../ProjectName'
import { messageLinks } from '../messageExchange'
import { useMessageStars } from '../messageStars'
import { AssignmentIdentity } from './AssignmentIdentity'
import { receiptTasks } from './receiptTasks'
import { receiptPair, ReceiptPair } from './ReceiptPair'
import { Context, usePanel, useProjectTag } from './context'
import { submit, value, Rich, Head, Footer, Block } from './Panel'
import { date, time, kinds } from './format'
import { TaskRow } from './TaskRows'
import { SharedPassage } from './ShareNote'
import { TeamUpdate, TeamReceipts } from './TeamUpdate'
import { QuestionAccount } from './QuestionAccount'
import { CompletionRuleEditor } from './CompletionRuleEditor'
import { MessageDraft } from './MessageTemplates'
import { useDraftDecisions } from './DraftContext'

function sourceLabel(p: Project, source: QuestionSource) {
  if (!source.task) return 'No linked task'
  const task = p.tasks.find((t) => t.id === source.task)
  if (!task) return
  const duplicate = p.tasks.some(
    (t) => t.id !== task.id && t.worker === source.worker && t.title === task.title,
  )
  return duplicate ? task.title + ' · ' + task.id : task.title
}

export function ComposeMessage() {
  const { p, panel, run, open, busy, snapshot, foreground } = usePanel()
  const origin = p.tasks.find((t) => t.id === panel.task)
  const workers = uniqueById(p.workers)
  const people = workers.filter((w) => !w.archived && (!panel.split || w.provider !== 'claude'))
  const waitingForPair =
    p.activityStale ||
    !!p.storageHold ||
    !identifier(p.id) ||
    (!!snapshot && unique(snapshot.projects, p.id) !== p)
  // Preserve the original sender and turn across snapshots and tab changes.
  const [source, setSource] = useState(() => (panel.worker ? questionSource(p, panel.worker) : undefined))
  const from = source?.worker || ''
  const recipients = people.filter((w) => w.id !== from)
  // Only opening a draft may default its destination. Never redirect an
  // existing message to the next agent when the sender changes.
  const [to, setTo] = useState(() => {
    if (panel.source) return panel.source === from ? '' : panel.source
    if (panel.split || waitingForPair) return ''
    return p.workers.find((w) => !w.archived && w.id !== from)?.id || ''
  })
  const changedConnection = useMemo(
    () =>
      !!panel.connectionReview &&
      from === panel.worker &&
      to === panel.source &&
      connectionTargets(p, snapshot, from).get(to) !== panel.connectionReview,
    [p, panel, snapshot, from, to],
  )
  const changedPair = changedConnection || (!!panel.split && !resolveSplit(p, panel, snapshot))
  const decisions = useDraftDecisions(!waitingForPair && !changedPair)
  const [kind, setKind] = useState(kinds[panel.tab || ''] ? panel.tab! : 'message')
  const [deferred, setDeferred] = useState(false)
  const [remaining, setRemaining] = useState('')
  const remainingField = useRef<HTMLTextAreaElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const [preview, setPreview] = useState<ReturnType<typeof messageFields>>()
  const returningToDraft = useRef(false)
  const enterInEditor = useRef(false)
  const edited = useRef(false)
  function markEdited() {
    edited.current = true
    setPreview(undefined)
  }
  const intent = useIntentKey()
  const [team, setTeam] = useState<boolean>()
  const [rule, editRule] = useState<boolean | undefined>(panel.tab === 'rule' || undefined)
  const toggle = useRef<HTMLButtonElement>(null)
  const selectedTab = useRef<HTMLButtonElement>(null)
  const switching = useRef(false)
  // The Rule tab opens a separate editor with its own row of tabs.
  useLayoutEffect(() => {
    if (switching.current) selectedTab.current?.focus()
    switching.current = false
  }, [rule])
  useLayoutEffect(() => {
    if (team === false) toggle.current?.focus()
  }, [team])
  const handoff = kind === 'handoff',
    question = kind === 'question'
  const sender = workers.find((w) => w.id === from)
  const recipient = recipients.find((w) => w.id === to)
  // The native options already announce the full ID, but a closed select
  // can clip it. Match names before filtering the sender out of To.
  const duplicates = agentLabels(people)
  const selectedId = (id: string) =>
    duplicates.has(id) && (
      <bdi className="rd-muted" aria-hidden="true">
        {id}
      </bdi>
    )
  const missingSender = !!from && (!sender || !!sender.archived)
  const missingRecipient = !!to && !recipient
  const plan = !origin && !changedPair && kind === 'message' && from && to && pairPlan(p, from, to)
  const current = question && from && !missingSender ? questionSource(p, from) : undefined
  const changed = current && !sameQuestionSource(source, current)
  const title = current && sourceLabel(p, current)
  const linked = handoff && origin?.worker === from ? origin : undefined
  const textOnly = sender?.provider === 'claude' || recipient?.provider === 'claude'
  const incomplete = !!preview && (!preview.text || (handoff && !remaining.trim()))
  const disabled =
    changedPair ||
    waitingForPair ||
    !to ||
    missingSender ||
    missingRecipient ||
    textOnly ||
    changed ||
    (!!current && !title)
  useLayoutEffect(() => {
    if (disabled) setPreview(undefined)
  }, [disabled])
  useLayoutEffect(() => {
    if (!preview && returningToDraft.current) {
      returningToDraft.current = false
      const editor = form.current?.elements.namedItem('text')
      if (editor instanceof HTMLTextAreaElement) editor.focus()
    }
  }, [preview])
  function togglePreview() {
    if (!form.current || busy || disabled || foreground === false) return
    if (preview) {
      returningToDraft.current = true
      setPreview(undefined)
    } else {
      setPreview(messageFields(new FormData(form.current)))
    }
  }
  async function save(fields: FormData) {
    // Activity detaches refs immediately, even while a hidden form's
    // event handlers still carry the previous tab's state.
    if (!form.current || disabled || incomplete || busy || team || rule || foreground === false) return
    const data = {
      exactAddress: true,
      from: from || undefined,
      to,
      kind,
      ...messageFields(fields),
      remaining: handoff ? remaining.trim() : undefined,
      task: linked?.id,
      ...(current && { expectedSource: source }),
      ...(!question && fields.has('defer') && { defer: true }),
    }
    const draft =
      panel.worker === from && panel.source === to && panel.tab === kind ? panel.messageDraft : undefined
    const request = draft?.key ? { commandKey: draft.key } : { key: intent.keyFor(data) }
    const saved = await run('message', { ...data, ...request }, (id) => {
      intent.clear()
      open({ kind: 'message', id })
    })
    // A receipt can arrive after the user has closed the panel or edited another tab.
    if (saved && draft) clearSentDraft(p.id, from, draft.command, draft.key)
  }
  const tabs = (
    <div className="rd-tabs compose-tabs" onClickCapture={markEdited}>
      {Object.entries(kinds).map(([id, title]) => (
        <button
          key={id}
          type="button"
          ref={!rule && kind === id ? selectedTab : undefined}
          aria-pressed={!rule && kind === id}
          disabled={busy}
          onClick={() => {
            switching.current = !!rule
            setKind(id)
            editRule((seen) => seen && false)
          }}
        >
          {title}
        </button>
      ))}
      {(rule ||
        (!origin &&
          sender &&
          !missingSender &&
          recipient &&
          sender.provider !== 'claude' &&
          recipient.provider !== 'claude')) && (
        <button
          type="button"
          ref={rule ? selectedTab : undefined}
          aria-pressed={!!rule}
          disabled={busy || changedPair || waitingForPair}
          onClick={() => {
            switching.current = !rule
            editRule(true)
          }}
        >
          Rule
        </button>
      )}
    </div>
  )
  const single = (
    <>
      <Head icon={<Send size={17} />} title={'New ' + kind} detail={p.name} />
      <form
        ref={form}
        onChangeCapture={markEdited}
        onKeyDownCapture={(event) => {
          if (event.key === 'Enter' && !event.repeat)
            enterInEditor.current = event.target instanceof HTMLTextAreaElement
          if (preview && event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            event.stopPropagation()
            togglePreview()
            return
          }
          if (!event.repeat || event.nativeEvent.isComposing) return
          // Edit and pickers can return focus before keyup. A held key must
          // not insert a newline, dismiss the composer or submit the files field.
          if (
            event.key === 'Escape' ||
            (event.key === 'Enter' &&
              (!enterInEditor.current || !(event.target instanceof HTMLTextAreaElement)))
          ) {
            event.preventDefault()
            event.stopPropagation()
          }
        }}
        onSubmit={submit(save)}
        className="rd-form message-compose"
      >
        <div className="rd-body" inert={busy}>
          {tabs}
          {changedPair ? (
            <div className="rd-box rd-callout" role="alert">
              {changedConnection
                ? 'This connection changed. Choose both agents again in Quick search.'
                : 'This pair changed. Reopen the chats from the current team.'}
            </div>
          ) : waitingForPair ? (
            <div className="rd-box rd-callout" role="status">
              {p.storageHold
                ? 'Retry saving project activity before sending.'
                : 'Waiting for a fresh roster.'}
            </div>
          ) : null}
          <div className="message-edit" hidden={!!preview}>
            <div className="rd-pair">
              <label className="rd-field">
                From
                <select
                  value={from}
                  onChange={(e) => {
                    const next = e.target.value
                    editRule(undefined)
                    setSource(next ? questionSource(p, next) : undefined)
                    if (next === to) setTo('')
                  }}
                >
                  <option value="">You</option>
                  {missingSender && (
                    <option value={from} disabled>
                      {sender ? sender.name + ' · Archived' : 'Unavailable sender'}
                    </option>
                  )}
                  <ThreadList workers={people} />
                </select>
                {selectedId(from)}
              </label>
              <label className="rd-field">
                To
                <select
                  value={to}
                  required
                  onChange={(e) => {
                    editRule(undefined)
                    setTo(e.target.value)
                  }}
                >
                  {!to && <option value="">Choose a thread</option>}
                  {missingRecipient && (
                    <option value={to} disabled>
                      Unavailable recipient
                    </option>
                  )}
                  <ThreadList workers={recipients} />
                </select>
                {selectedId(to)}
              </label>
            </div>
            {!from && kind === 'message' && !p.demo && people.length >= 2 && (
              <button
                ref={toggle}
                type="button"
                className="rd-link rd-team-toggle"
                disabled={busy}
                onClick={() => setTeam(true)}
              >
                <UsersRound size={15} /> Share team update <ChevronRight size={13} />
              </button>
            )}
            {plan && (
              <button
                type="button"
                className="rd-link rd-team-toggle"
                title="Draft two stages with these agents. Neither starts until you launch the mission."
                onClick={() => {
                  if (!form.current || busy || foreground === false) return
                  // Only the original, untouched pair can go straight to Map
                  // after launch. Tabs can hide drafts. Templates can insert
                  // text without dispatching a native change event.
                  const blank =
                    !edited.current &&
                    !panel.messageDraft &&
                    !panel.tab &&
                    !panel.task &&
                    !panel.split &&
                    panel.worker === from &&
                    panel.source === to &&
                    team === undefined &&
                    rule === undefined &&
                    Array.from(new FormData(form.current).values()).every((value) => value === '')
                  open(blank ? { ...plan, fromBlankComposer: true } : plan)
                }}
              >
                <GitPullRequest size={15} /> Build and review <ChevronRight size={13} />
              </button>
            )}
          </div>
          {(missingSender || missingRecipient) && (
            <div className="rd-box rd-callout" role="alert">
              {missingSender ? 'Choose an available sender.' : 'Choose an available recipient.'}
            </div>
          )}
          {textOnly && !missingSender && !missingRecipient && (
            <div className="rd-box rd-callout" role="alert">
              Claude Code supports independent text assignments only. Choose a Codex agent for messages.
            </div>
          )}
          {recipient?.queuePaused && (question || !deferred) && <RecipientQueue worker={recipient} draft />}
          {question && recipient && !missingSender && !recipient.queuePaused && (
            <QuestionAccount worker={recipient} />
          )}
          {!preview && current && source && sender && (
            <div className={'rd-box' + (changed || !title ? ' rd-callout' : '')} role="status">
              {changed && (
                <strong>
                  {source.task === current.task
                    ? sender.name + '’s turn changed.'
                    : sender.name + ' changed tasks.'}
                </strong>
              )}
              {changed && source.task !== current.task && (
                <span>Previously · {sourceLabel(p, source) || 'Task unavailable'}</span>
              )}
              <span>
                {changed ? 'Current source' : 'Question source'} ·{' '}
                {!current.task && status(p, sender) === 'idle' && 'Idle · '}
                <strong>{title || 'Task unavailable'}</strong>
              </span>
              <span>{sender.name} will wait for a reply before taking another assignment.</span>
              {changed && title && (
                <button
                  type="button"
                  key={JSON.stringify(current)}
                  disabled={busy}
                  className="rd-btn"
                  onClick={() => setSource(current)}
                >
                  Use current source
                </button>
              )}
            </div>
          )}
          {!to && !recipients.length && (
            <button type="button" className="rd-btn" onClick={() => open({ kind: 'worker' })}>
              <UserRoundPlus size={15} />
              Create a recipient
            </button>
          )}
          {preview && decisions.warning(preview.text)}
          {preview && recipient && (
            <MessagePreview
              {...preview}
              kind={kind}
              sender={sender}
              recipient={recipient}
              labels={duplicates}
              remaining={handoff ? remaining.trim() : undefined}
              linked={linked}
              questionSource={current?.task ? title : undefined}
              deferred={!question && deferred}
            />
          )}
          {/* Keep the original form controls mounted for submission and for returning to edit. */}
          <div className="message-edit" hidden={!!preview}>
            <MessageDraft
              decisions={decisions}
              edit={markEdited}
              kind={handoff ? 'handoff' : question ? 'question' : 'message'}
              result={origin?.result}
              remaining={remaining}
              remainingField={remainingField}
              setRemaining={setRemaining}
            />
            <MessageFiles
              from={from}
              initial={origin?.files}
              edit={markEdited}
              enabled={!changedPair && !rule && !team}
            />
            {handoff && (
              <label className="rd-field">
                Remaining work
                <textarea
                  required
                  ref={remainingField}
                  name="remaining"
                  value={remaining}
                  onChange={(e) => setRemaining(e.target.value)}
                  rows={2}
                  placeholder="What should the recipient pick up next?"
                />
              </label>
            )}
            {!question && <DeliveryTiming deferred={deferred} onChange={setDeferred} />}
          </div>
          {!preview && sender && !missingSender && (
            <p className="rd-muted">This will be sent on behalf of {sender.name}.</p>
          )}
        </div>
        <Footer label={'Send ' + kind} disabled={disabled || incomplete} icon={<Send size={14} />}>
          <DeliveryCost
            deferred={!question && deferred}
            queuePaused={recipient?.queuePaused}
            peerQuestion={question && !!sender && !missingSender}
          />
          <button
            type="button"
            className="rd-link message-preview-toggle"
            aria-expanded={!!preview}
            disabled={disabled || busy}
            onClick={togglePreview}
          >
            {preview ? <Pencil size={14} aria-hidden /> : <Eye size={15} aria-hidden />}
            {preview ? 'Edit' : 'Preview'}
          </button>
        </Footer>
      </form>
    </>
  )
  // Preserve the single-message draft and mount the team picker
  // only when requested. Neither editor can submit the other editor’s fields.
  return (
    <>
      <Activity mode={team || rule ? 'hidden' : 'visible'}>{single}</Activity>
      {rule !== undefined && (
        <Activity mode={rule ? 'visible' : 'hidden'}>
          <CompletionRuleEditor from={from} to={to} tabs={tabs} />
        </Activity>
      )}
      {team !== undefined && (
        <Activity mode={team ? 'visible' : 'hidden'}>
          <TeamUpdate active={team} back={() => setTeam(false)} />
        </Activity>
      )}
    </>
  )
}

function RetryWait({ message }: { message: Message }) {
  const { p, open } = usePanel()
  if (message.attempt) return null
  if (p.paused) return <p className="rd-muted">The project queue is paused.</p>
  const project: Project & { usage?: UsageSnapshot } = p
  const wait = project.usage?.waits?.find((w) => w.worker === message.to && w.message === message.id)
  if (!wait) return null
  const id = wait.kind === 'capacity' ? undefined : 'budget:' + wait.root
  return (
    <div className="rd-inline rd-wrap rd-muted">
      {wait.reason}
      <button className="rd-link" onClick={() => open({ kind: 'usage', id })}>
        Usage &amp; limits <ChevronRight size={13} />
      </button>
    </div>
  )
}

// Archived agents still appear in receipts. Keep these display names out of
// handoff review and submission, which depend on the original worker records.
function receiptLabels(p: Project) {
  const counts = new Map<string, number>()
  for (const w of p.workers) {
    const key = w.name.toLowerCase()
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  if (counts.size === p.workers.length) return p
  const workers = p.workers.map((w) =>
    counts.get(w.name.toLowerCase())! > 1 ? { ...w, name: w.name + ' (' + w.id + ')' } : w,
  )
  return { ...p, workers }
}

export function MessageDetail({ m }: { m: Message }) {
  const panel = usePanel()
  const { p, run, open, close, busy } = panel
  const stars = useMessageStars()
  const canStar =
    !p.activityStale &&
    !p.storageHold &&
    stars.eligible(p, m) &&
    panel.snapshot?.projects.filter((project) => project.id === p.id).length === 1
  const starred = canStar && stars.matches(p, m)
  const tag = useProjectTag()
  const detail = tag ? (
    <>
      <ProjectName name={p.name} tag={tag} />
      <span style={{ display: 'block' }}>{date(m.at)}</span>
    </>
  ) : m.noteSource ? (
    p.name + ' · ' + date(m.at)
  ) : (
    date(m.at)
  )
  const labels = receiptLabels(p)
  const display = { ...panel, p: labels }
  const question = m.kind === 'question'
  const peer = receiptQuestion(p, m)
  const [respond, setRespond] = useState<string>()
  const editor = useRef<HTMLTextAreaElement>(null)
  const check = usePeerAnswerCheck(peer, () => setRespond(undefined))
  const [preparing, setPreparing] = useState(false)
  const invalid = m.defer && !validDeferredId(m.id)
  const links = !invalid && messageLinks(labels)(m)
  if (!links)
    return (
      <Head
        icon={<MessageSquare size={18} />}
        title="Message unavailable"
        detail={invalid ? 'This queued message has an invalid ID.' : 'This message ID is ambiguous.'}
      />
    )
  if (m.updateId && p.workers.filter((w) => w.id === m.to).length !== 1)
    return (
      <>
        <Head icon={<UsersRound size={18} />} title="Team update" detail={detail} />
        <div className="rd-body">
          <p className="rd-muted">This recipient is unavailable or ambiguous.</p>
          <TeamReceipts current={m} />
        </div>
      </>
    )
  const pair = receiptPair(p, m, links, panel.snapshot?.projects)
  const { origin, request } = receiptTasks(p, m, pair || !links.reply ? links : { origin: links.origin })
  const original = m.replyTo && pair?.question
  const sender =
    peer !== null && developerSenders(p)(m) && m.from && unique(labels.workers, m.to)
      ? (peer?.from ?? agentLabel(labels.workers, unique(labels.workers, m.from)))
      : undefined
  // Both receipt views use the same return delivery. Resolve its account
  // against the live project before applying display-only worker labels.
  const connection = deliveryConnections(p, panel.snapshot)
  const returning = pair && !links.replyHold && !links.paused ? connection(pair.reply) : undefined
  const result = m.result || (question && pair?.reply.text)
  const held = links.hold
  const delivery = deliveryState(m)
  const unanswered = unansweredMissionQuestion(m)
  const queued = delivery === 'queued'
  const pending = (delivery === 'sent' || queued) && !held && !links.paused && !result
  const wait = pending && (question || standaloneDelivery(m)) ? connection(m) : undefined
  const withdrawn = delivery === 'withdrawn'
  const prior = priorReceipt(m)
  const names = prior
    ? ['Sent', 'Prior receipt', deliveryLabel(m, held)]
    : [held ? 'On hold' : queued ? 'Queued' : 'Sent', 'Received', 'Acted on']
  const times = [m.at, m.state === 'sent' ? prior : m.receivedAt, m.state === 'acted' ? m.actedAt : undefined]
  const current = ['sent', 'received', 'acted'].indexOf(m.state)
  const progress = prior ? 1 : held ? -1 : current
  const RetryIcon = m.dismissed ? CircleX : m.failed ? CircleAlert : Clock3
  // A different tab can resume this delivery while an action is being drafted.
  const receipt =
    delivery === 'received' && peer !== null
      ? JSON.stringify([
          p.id,
          m.id,
          m.from,
          m.to,
          m.kind,
          m.attempt,
          m.receivedAt,
          peer && [
            peer.issue.id,
            peer.issue.answerVersion,
            peer.task?.id,
            peer.task?.assignmentVersion,
            peer.task?.status,
          ],
        ])
      : undefined
  return (
    <>
      <Head
        icon={
          question ? (
            <CircleHelp size={18} />
          ) : m.kind === 'handoff' ? (
            <Network size={18} />
          ) : (
            <MessageSquare size={18} />
          )
        }
        title={
          m.completionRule ? completionLabel(m) : m.noteSource ? 'Shared passage' : kinds[m.kind] || 'Message'
        }
        detail={detail}
        actions={
          canStar && (
            <button
              type="button"
              className="rd-icon"
              aria-pressed={starred}
              aria-label="Star message"
              title={starred ? 'Remove star' : 'Find this receipt in Messages → Starred on this browser'}
              onClick={() => stars.set(p, m, !starred)}
            >
              <Star
                size={17}
                aria-hidden
                color={starred ? 'var(--active)' : undefined}
                fill={starred ? 'var(--active)' : 'none'}
              />
            </button>
          )
        }
      />
      <div className="rd-body">
        {canStar && stars.temporary && (
          <p className="rd-muted" role="status">
            Message stars are saved in this tab only.
          </p>
        )}
        {/* Shared passages show the ID separately. Escalations keep the Inbox labels. */}
        {peer === null ? (
          <p role="status" className="rd-muted">
            Question unavailable. The agents or assignment could not be matched.
          </p>
        ) : (
          <Context.Provider value={m.noteSource || peer ? panel : display}>
            <div className="rd-inline rd-wrap">
              {m.from ? <OpenWorker id={m.from} message={m} /> : <span className="rd-name">You</span>}
              <ArrowRight size={15} />
              {m.noteSource && p.workers.filter((w) => w.id === m.to).length !== 1 ? (
                <span>Recipient unavailable</span>
              ) : (
                <OpenWorker id={m.to} message={m} />
              )}
              {m.noteSource && <bdi className="rd-muted">{m.to}</bdi>}
              {panel.mapLink && !respond && !preparing && !busy && !check.guarding && (
                <div
                  className="rd-inline rd-wrap"
                  key={JSON.stringify([p.id, m.id, m.from, m.to, m.at, m.kind, panel.mapLink.clearMission])}
                >
                  <button type="button" className="rd-link" onClick={() => panel.mapLink?.open()}>
                    <Network size={14} aria-hidden />
                    {panel.mapLink.clearMission ? 'Show on Map · All missions' : 'Show on Map'}
                  </button>
                  <button
                    type="button"
                    className="rd-link"
                    title="See this exchange in order with surrounding messages"
                    onClick={() => panel.mapLink?.open('sequence')}
                  >
                    <ChartGantt size={14} aria-hidden />
                    {panel.mapLink.clearMission ? 'View in sequence · All missions' : 'View in sequence'}
                  </button>
                </div>
              )}
            </div>
          </Context.Provider>
        )}
        {sender && (
          <p className="rd-muted">
            {question
              ? 'You asked on behalf of'
              : original
                ? 'You answered on behalf of'
                : 'You sent this on behalf of'}{' '}
            <bdi>{sender}</bdi>.
          </p>
        )}
        {pair ? (
          <ReceiptPair current={m} pair={pair} labels={labels} />
        ) : (
          <div className="rd-box">
            {m.noteSource ? <SharedPassage message={m} source={m.noteSource} /> : <Rich text={m.text} />}
          </div>
        )}
        {!original && m.replyTo && <p className="rd-muted">Original question unavailable.</p>}
        {typeof m.files === 'string' && m.files && <ReceiptFiles message={m} />}
        {m.remaining && <Block label="Remaining work" text={m.remaining} />}
        {withdrawn ? (
          <div className="rd-box rd-tight" role="status">
            <strong>Withdrawn · {date(m.withdrawnAt!)}</strong>
            <span>
              This {m.kind} was withdrawn before delivery to {name(labels, m.to)}.
            </span>
          </div>
        ) : (
          <div className="rd-track">
            {names.map((label, index) => (
              <div key={label} data-reached={index <= progress}>
                <span>
                  {prior && index === 2 ? (
                    <RetryIcon size={13} />
                  ) : !queued && index <= progress ? (
                    <Check size={13} />
                  ) : (
                    <Clock3 size={13} />
                  )}
                </span>
                {label}
                <small title={prior && index === 1 ? date(prior) : undefined}>{time(times[index])}</small>
              </div>
            ))}
          </div>
        )}
        {held && (
          <p className="rd-muted" role="status">
            {held === 'accounts'
              ? 'An agent’s account no longer matches this automatic update. Delivery requires the original accounts.'
              : held === 'effort'
                ? 'Delivery is waiting for compatible reasoning settings.'
                : held === 'exchange'
                  ? 'Delivery is on hold while the exchange is under review.'
                  : 'Delivery is on hold while the sender’s stop is under review.'}
          </p>
        )}
        {!held && m !== links.question && links.paused && (
          <Context.Provider value={display}>
            <RecipientQueue worker={links.paused} message={m.replyTo && !original ? undefined : m} />
          </Context.Provider>
        )}
        {(wait || (pending && question && m.from)) && <DeliveryWait wait={wait} question={question} />}
        {original && returning && <DeliveryWait wait={returning} />}
        {delivery === 'retry' && !held && !links.paused && !returning && <RetryWait message={m} />}
        {m.separateDeliveryAt && (
          <p className="rd-muted">Separate turn requested · {date(m.separateDeliveryAt)}</p>
        )}
        {queued && <Withdrawal message={m} origin={origin} />}
        {!prior && !withdrawn && (
          <DeferredReceipt
            preparing={preparing}
            p={labels}
            message={m}
            open={open}
            busy={busy}
            dismiss={() => run('dismissDeferred', { id: m.id })}
          />
        )}
        {m.updateId && <TeamReceipts current={m} />}
        {peer !== null && <DeliveryReviews message={m} />}
        {withdrawn || peer === null ? null : m.dismissed ? (
          <div className="rd-muted">
            {question ? 'This question is no longer waiting for an answer.' : 'This delivery was dismissed.'}
            {m.dismissReason && ' ' + m.dismissReason}
          </div>
        ) : pair && question ? null : result ? (
          <div className="rd-box rd-success">
            <Block label={question ? 'Answer' : 'Action taken'} text={result} />
          </div>
        ) : peer ? (
          !check.guarding && (
            <p className="rd-muted">
              No linked answer was recorded. Replies here go to <bdi>{peer.from}</bdi> without adding a
              decision to the brief.
            </p>
          )
        ) : unanswered ? (
          <div className="rd-box rd-stack rd-tight" role="status">
            <strong>{unanswered}</strong>
            <p>
              The agent received your question. Relay couldn’t link an answer to it. Check the conversation
              before recording an answer yourself or asking again.
            </p>
            {p.workers.filter((w) => w.id === m.to).length === 1 && (
              <button type="button" className="rd-link" onClick={() => open({ kind: 'thread', id: m.to })}>
                Review conversation
              </button>
            )}
          </div>
        ) : (
          current === 1 && (
            <div className="rd-muted">
              {name(labels, m.to)} received this {m.kind}.{' '}
              {question ? 'Waiting for a response.' : 'The thread has not reported taking action yet.'}
            </div>
          )
        )}
        {m.actedByUser && (
          <span className="rd-muted">You recorded this {question ? 'answer' : 'action'}.</span>
        )}
        {question && m.state === 'acted' && <MessageAnswerOutcome question={m} />}
        {original && <MessageAnswerOutcome question={original} />}
        {question && pair && (
          <Context.Provider value={display}>
            <ReplyReceipt
              connection={returning}
              hold={links.replyHold}
              reply={pair.reply}
              paused={links.paused}
            />
          </Context.Provider>
        )}
        {original && request && request !== origin && (
          <div className="rd-stack rd-tight">
            <span className="rd-name">Requesting task</span>
            <AssignmentIdentity task={request} />
            <Context.Provider value={display}>
              <TaskRow key={request.id} task={request} person />
            </Context.Provider>
          </div>
        )}
        {peer !== null && origin && (
          <div className="rd-stack rd-tight">
            <span className="rd-name">
              {question || request === origin
                ? 'Requesting task'
                : original
                  ? 'Sender’s task'
                  : 'Related task'}
            </span>
            {(question || original) && <AssignmentIdentity task={origin} />}
            <Context.Provider value={display}>
              <TaskRow key={origin.id} task={origin} person />
            </Context.Provider>
            {m.kind === 'handoff' && <AttemptHistory p={p} open={open} attempts={origin.attempts} />}
          </div>
        )}
        {peer !== null && m.attempts?.length ? (
          <div className="rd-stack rd-tight">
            <span className="rd-name">Recipient activity</span>
            <AttemptHistory p={p} open={open} attempts={m.attempts} />
            <RecoveryOption message={m} />
          </div>
        ) : null}
        {!respond && (m.kind === 'handoff' || preparing) && (
          <HandoffAssignment message={m} active={preparing} setActive={setPreparing} />
        )}
        {preparing ? null : respond ? (
          <form
            className="rd-stack"
            onSubmit={submit((data) => {
              if (busy || respond !== receipt || !check.begin()) return
              const field = editor.current
              const submitted = field?.value
              run(
                'ack',
                {
                  id: m.id,
                  result: value(data, 'result'),
                  ...(peer?.issue.answerVersion && { expectedAnswerVersion: peer.issue.answerVersion }),
                },
                () => {
                  // A late response must not close a newer draft.
                  if (peer && (editor.current !== field || field?.value !== submitted)) return
                  close()
                },
              ).then(check.settled)
            })}
          >
            {respond !== receipt && (
              <p role="alert" className="rd-muted">
                The receipt changed. Copy your draft before cancelling.
              </p>
            )}
            <label className="rd-field">
              {question && respond !== receipt
                ? 'Unsent answer'
                : question
                  ? peer
                    ? 'Reply to ' + peer.from + ' on behalf of ' + peer.to
                    : 'Answer for ' + name(labels, m.to)
                  : 'What action did ' + name(labels, m.to) + ' take?'}
              <textarea
                ref={editor}
                autoFocus
                rows={3}
                required
                name="result"
                readOnly={respond !== receipt}
              />
            </label>
            <div className="rd-inline rd-wrap">
              <button className="rd-btn" type="button" onClick={() => setRespond(undefined)}>
                Cancel
              </button>
              {check.progress || check.control || (
                <button className="rd-primary" type="submit" disabled={busy || respond !== receipt}>
                  {question ? 'Submit answer' : 'Record action'}
                </button>
              )}
            </div>
          </form>
        ) : (
          <div className="rd-inline rd-wrap">
            {!held && !withdrawn && !returning && m.from && (!question || m.state === 'acted') && (
              <button
                className="rd-btn"
                onClick={() => open({ kind: 'message', worker: m.to, source: m.from })}
              >
                <Reply size={14} />
                Reply
              </button>
            )}
            <span className="rd-fill" />
            {receipt && (check.confirmed || check.pending) ? (
              <form>{check.progress || check.control}</form>
            ) : (
              receipt && (
                <>
                  {check.guarding && (
                    <span className="rd-muted">Answer unconfirmed. Open the answer form to check.</span>
                  )}
                  <button className="rd-primary" onClick={() => setRespond(receipt)}>
                    {question ? <Reply size={14} /> : <Check size={14} />}
                    {unanswered ? 'Record answer' : question ? 'Answer question' : 'Record action'}
                  </button>
                </>
              )
            )}
          </div>
        )}
      </div>
    </>
  )
}
