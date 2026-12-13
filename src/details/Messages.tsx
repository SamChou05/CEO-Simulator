import { usePeerAnswerCheck } from './usePeerAnswerCheck'
import { developerQuestion, developerSenders } from '../peerLabels'
import { MessageAnswerOutcome } from './PeerAnswerReceipt'
import { receiptQuestion } from '../work/peerQuestion'
import { deliveryConnections, standaloneDelivery } from '../messageWait'
import { Activity, useLayoutEffect, useRef, useState } from 'react'
import { validDeferredId } from '../../server/deferred-messages.mjs'
import { questionSource, sameQuestionSource, type QuestionSource } from '../../server/message-source.mjs'
import { unique, uniqueById } from '../records'
import { useIntentKey } from '../useIntentKey'
import {
  ArrowRight,
  Check,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  CircleX,
  Clock3,
  MessageSquare,
  Network,
  Reply,
  Send,
  UserRoundPlus,
  UsersRound,
} from 'lucide-react'
import { OpenWorker, ThreadList } from './AgentRows'
import { RecoveryOption } from './RecoveryOption'
import { AttemptHistory } from '../TaskEvidence'
import { DeferredReceipt, DeliveryTiming } from '../DeferredDelivery'
import { label as name, status } from '../model'
import type { Message, Project } from '../types'
import type { UsageSnapshot } from '../usage/Usage'
import { DeliveryWait, DeliveryReviews, RecipientQueue, ReplyReceipt } from './ReplyReceipt'
import { HandoffAssignment } from './HandoffAssignment'
import { Withdrawal } from './Withdrawal'
import { deliveryLabel, deliveryState, priorReceipt, unansweredMissionQuestion } from '../messageDelivery'
import { agentLabel, agentLabels } from '../agentLabel'
import { ProjectName } from '../ProjectName'
import { messageLinks } from '../messageExchange'
import { AssignmentIdentity } from './AssignmentIdentity'
import { receiptTasks } from './receiptTasks'
import { Context, usePanel, useProjectTag } from './context'
import { submit, value, Rich, Head, Footer, Block } from './Panel'
import { date, time, kinds } from './format'
import { TaskRow } from './TaskRows'
import { SharedPassage } from './ShareNote'
import { TeamUpdate, TeamReceipts } from './TeamUpdate'
import { QuestionAccount } from './QuestionAccount'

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
  const { p, panel, run, open, busy } = usePanel()
  const origin = p.tasks.find((t) => t.id === panel.task)
  const workers = uniqueById(p.workers)
  const people = workers.filter((w) => !w.archived)
  // Preserve the original sender and turn across snapshots and tab changes.
  const [source, setSource] = useState(() => (panel.worker ? questionSource(p, panel.worker) : undefined))
  const from = source?.worker || ''
  const recipients = people.filter((w) => w.id !== from)
  // Only opening a draft may default its destination. Never redirect an
  // existing message to the next agent when the sender changes.
  const [to, setTo] = useState(() => {
    if (panel.source) return panel.source === from ? '' : panel.source
    if (p.activityStale || p.storageHold) return ''
    return p.workers.find((w) => !w.archived && w.id !== from)?.id || ''
  })
  const [kind, setKind] = useState(kinds[panel.tab || ''] ? panel.tab! : 'message')
  const [deferred, setDeferred] = useState(false)
  const [remaining, setRemaining] = useState('')
  const intent = useIntentKey()
  const [team, setTeam] = useState<boolean>()
  const toggle = useRef<HTMLButtonElement>(null)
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
  const current = question && from && !missingSender ? questionSource(p, from) : undefined
  const changed = current && !sameQuestionSource(source, current)
  const title = current && sourceLabel(p, current)
  const disabled = !to || missingSender || missingRecipient || changed || (!!current && !title)
  function save(fields: FormData) {
    if (disabled || busy || team) return
    const data = {
      exactAddress: true,
      from: from || undefined,
      to,
      kind,
      text: value(fields, 'text'),
      files: value(fields, 'files'),
      remaining: handoff ? remaining.trim() : undefined,
      task: handoff && origin?.worker === from ? origin.id : undefined,
      ...(current && { expectedSource: source }),
      ...(!question && fields.has('defer') && { defer: true }),
    }
    run('message', { ...data, key: intent.keyFor(data) }, (id) => {
      intent.clear()
      open({ kind: 'message', id })
    })
  }
  const single = (
    <>
      <Head icon={<Send size={17} />} title={'New ' + kind} detail={p.name} />
      <form onSubmit={submit(save)} className="rd-form">
        <div className="rd-body">
          <div className="rd-tabs">
            {Object.entries(kinds).map(([id, title]) => (
              <button key={id} type="button" aria-pressed={kind === id} onClick={() => setKind(id)}>
                {title}
              </button>
            ))}
          </div>
          <div className="rd-pair">
            <label className="rd-field">
              From
              <select
                value={from}
                onChange={(e) => {
                  const next = e.target.value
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
              <select value={to} required onChange={(e) => setTo(e.target.value)}>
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
          {(missingSender || missingRecipient) && (
            <div className="rd-box rd-callout" role="alert">
              {missingSender ? 'Choose an available sender.' : 'Choose an available recipient.'}
            </div>
          )}
          {recipient?.queuePaused && (question || !deferred) && <RecipientQueue worker={recipient} draft />}
          {question && recipient && !missingSender && !recipient.queuePaused && (
            <QuestionAccount worker={recipient} />
          )}
          {current && source && sender && (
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
          <label className="rd-field">
            {handoff ? 'Result' : kinds[kind]}
            <textarea
              autoFocus
              required
              rows={4}
              name="text"
              defaultValue={origin?.result}
              placeholder={
                handoff
                  ? 'What is ready to use?'
                  : question
                    ? 'What do you need to unblock the work?'
                    : 'Share a finding or change of direction…'
              }
            />
          </label>
          <label className="rd-field">
            Relevant files
            <input name="files" defaultValue={origin?.files} placeholder="src/types/user.ts" />
          </label>
          {handoff && (
            <label className="rd-field">
              Remaining work
              <textarea
                required
                name="remaining"
                value={remaining}
                onChange={(e) => setRemaining(e.target.value)}
                rows={2}
                placeholder="What should the recipient pick up next?"
              />
            </label>
          )}
          <div hidden={question}>
            <DeliveryTiming onChange={setDeferred} />
          </div>
          {sender && !missingSender && (
            <p className="rd-muted">This will be sent on behalf of {sender.name}.</p>
          )}
        </div>
        <Footer label={'Send ' + kind} disabled={disabled} icon={<Send size={14} />} />
      </form>
    </>
  )
  // Preserve the uncontrolled single-message draft and mount the team picker
  // only when requested. Neither editor can submit the other editor’s fields.
  return (
    <>
      <Activity mode={team ? 'hidden' : 'visible'}>{single}</Activity>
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
  const { origin, request } = receiptTasks(p, m, links)
  const original = m.replyTo && links.question
  const originalAsker =
    original &&
    developerQuestion(original) &&
    agentLabel(labels.workers, unique(labels.workers, original.from))
  const sender =
    peer !== null && developerSenders(p)(m) && m.from && unique(labels.workers, m.to)
      ? (peer?.from ?? agentLabel(labels.workers, unique(labels.workers, m.from)))
      : undefined
  // Both receipt views use the same return delivery. Resolve its account
  // against the live project before applying display-only worker labels.
  const connection = deliveryConnections(p, panel.snapshot)
  const returning = links.reply && !links.replyHold && !links.paused ? connection(links.reply) : undefined
  const result = m.result || (question && links.reply?.text)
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
        title={m.noteSource ? 'Shared passage' : kinds[m.kind] || 'Message'}
        detail={detail}
      />
      <div className="rd-body">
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
                <button
                  key={JSON.stringify([p.id, m.id, m.from, m.to, m.at, m.kind, panel.mapLink.clearMission])}
                  type="button"
                  className="rd-link"
                  onClick={panel.mapLink.open}
                >
                  <Network size={14} aria-hidden />
                  {panel.mapLink.clearMission ? 'Show on Map · All missions' : 'Show on Map'}
                </button>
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
        <div className="rd-box">
          {m.noteSource ? <SharedPassage message={m} source={m.noteSource} /> : <Rich text={m.text} />}
        </div>
        {original ? (
          <div className="rd-stack rd-tight">
            <Block
              label={
                originalAsker
                  ? 'You asked on behalf of ' + originalAsker
                  : 'Question from ' + name(labels, original.from)
              }
              text={original.text}
            />
            <button className="rd-link" onClick={() => open({ kind: 'message', id: original.id })}>
              View original question
              <ChevronRight size={13} />
            </button>
          </div>
        ) : m.replyTo ? (
          <p className="rd-muted">Original question unavailable.</p>
        ) : null}
        {m.files && <Block label="Relevant files" text={m.files} />}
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
            {held === 'effort'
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
        ) : result ? (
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
        {question && links.reply && (
          <Context.Provider value={display}>
            <ReplyReceipt
              connection={returning}
              hold={links.replyHold}
              reply={links.reply}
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
