import { useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronRight,
  CircleHelp,
  Clock3,
  MessageSquare,
  Network,
  Reply,
  Send,
  UserRoundPlus,
} from 'lucide-react'
import { OpenWorker, ThreadList } from './AgentRows'
import { RecoveryOption } from './RecoveryOption'
import { AttemptHistory } from '../TaskEvidence'
import { DeferredReceipt, DeliveryTiming } from '../DeferredDelivery'
import { label as name } from '../model'
import type { Message } from '../types'
import { usePanel } from './context'
import { submit, value, Rich, Head, Footer, Block } from './Panel'
import { date, time, kinds } from './format'
import { TaskRow } from './TaskRows'

export function ComposeMessage() {
  const { p, panel, run, open } = usePanel()
  const origin = p.tasks.find((t) => t.id === panel.task)
  const people = p.workers.filter((w) => !w.archived)
  const [from, setFrom] = useState(panel.worker || '')
  const [to, setTo] = useState(panel.source || people.find((x) => x.id !== from)?.id || '')
  const [kind, setKind] = useState(kinds[panel.tab || ''] ? panel.tab! : 'message')
  const [remaining, setRemaining] = useState('')
  const attempts = useRef(new Map<string, string>())
  const handoff = kind === 'handoff',
    question = kind === 'question'
  function save(fields: FormData) {
    const data = {
      from: from || undefined,
      to,
      kind,
      text: value(fields, 'text'),
      files: value(fields, 'files'),
      remaining: handoff ? remaining.trim() : undefined,
      task: handoff && origin?.worker === from ? origin.id : undefined,
      ...(!question && fields.has('defer') && { defer: true }),
    }
    // A lost response can leave this draft open after the server has saved it.
    // Only retry the same key for an identical submission in this composer.
    const signature = JSON.stringify([p.id, data])
    const key = attempts.current.get(signature) ?? crypto.randomUUID?.()
    if (key) attempts.current.set(signature, key)
    run('message', { ...data, key }, (id) => open({ kind: 'message', id }))
  }
  return (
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
                  setFrom(next)
                  if (next === to || !to) setTo(people.find((x) => x.id !== next)?.id || '')
                }}
              >
                <option value="">You</option>
                <ThreadList workers={people} />
              </select>
            </label>
            <label className="rd-field">
              To
              <select value={to} required onChange={(e) => setTo(e.target.value)}>
                {!to && <option value="">Choose a thread</option>}
                <ThreadList workers={people.filter((x) => x.id !== from)} />
              </select>
            </label>
          </div>
          {!to && (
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
            <DeliveryTiming />
          </div>
          {question && from && (
            <p className="rd-muted">
              {name(p, from)} will wait for a reply before taking its next assignment.
            </p>
          )}
          {from && <p className="rd-muted">This will be sent on behalf of {name(p, from)}.</p>}
        </div>
        <Footer label={'Send ' + kind} disabled={!to} icon={<Send size={14} />} />
      </form>
    </>
  )
}

export function MessageDetail({ m }: { m: Message }) {
  const { p, run, open, close, busy } = usePanel()
  const question = m.kind === 'question'
  const [respond, setRespond] = useState(false)
  const origin = p.tasks.find((t) => t.id === m.task)
  const reply = p.messages.find((q) => q.replyTo === m.id)
  const names = ['Sent', 'Received', 'Acted on']
  const times = [m.at, m.receivedAt, m.actedAt]
  const current = ['sent', 'received', 'acted'].indexOf(m.state)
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
        title={kinds[m.kind] || 'Message'}
        detail={date(m.at)}
      />
      <div className="rd-body">
        <div className="rd-inline rd-wrap">
          {m.from ? <OpenWorker id={m.from} /> : <span className="rd-name">You</span>}
          <ArrowRight size={15} />
          <OpenWorker id={m.to} />
        </div>
        {m.from && m.createdByUser && (
          <p className="rd-muted">You sent this on behalf of {name(p, m.from)}.</p>
        )}
        <div className="rd-box">
          <Rich text={m.text} />
        </div>
        {m.replyTo && (
          <button className="rd-link" onClick={() => open({ kind: 'message', id: m.replyTo })}>
            View original question
            <ChevronRight size={13} />
          </button>
        )}
        {m.files && <Block label="Relevant files" text={m.files} />}
        {m.remaining && <Block label="Remaining work" text={m.remaining} />}
        <div className="rd-track">
          {names.map((label, index) => (
            <div key={label} data-reached={index <= current}>
              <span>{index <= current ? <Check size={13} /> : <Clock3 size={13} />}</span>
              {label}
              <small>{time(times[index])}</small>
            </div>
          ))}
        </div>
        <DeferredReceipt
          p={p}
          message={m}
          open={open}
          busy={busy}
          dismiss={() => run('dismissDeferred', { id: m.id })}
        />
        {m.failed && (
          <div className="rd-box rd-callout">Delivery needs review. Check the inbox before resending.</div>
        )}
        {m.dismissed ? (
          <div className="rd-muted">
            {question ? 'This question is no longer waiting for an answer.' : 'This delivery was dismissed.'}
            {m.dismissReason && ' ' + m.dismissReason}
          </div>
        ) : m.result ? (
          <div className="rd-box rd-success">
            <Block label={question ? 'Answer' : 'Action taken'} text={m.result} />
          </div>
        ) : (
          current === 1 && (
            <div className="rd-muted">
              {name(p, m.to)} received this {m.kind}.{' '}
              {question ? 'Waiting for a response.' : 'The thread has not reported taking action yet.'}
            </div>
          )
        )}
        {m.actedByUser && (
          <span className="rd-muted">You recorded this {question ? 'answer' : 'action'}.</span>
        )}
        {reply && (
          <button className="rd-link" onClick={() => open({ kind: 'message', id: reply.id })}>
            View reply
            <ChevronRight size={13} />
          </button>
        )}
        {origin && (
          <div className="rd-stack rd-tight">
            <span className="rd-name">Related task</span>
            <TaskRow task={origin} person />
            {m.kind === 'handoff' && <AttemptHistory p={p} open={open} attempts={origin.attempts} />}
          </div>
        )}
        {m.attempts?.length ? (
          <div className="rd-stack rd-tight">
            <span className="rd-name">Recipient activity</span>
            <AttemptHistory p={p} open={open} attempts={m.attempts} />
            <RecoveryOption message={m} />
          </div>
        ) : null}
        {respond ? (
          <form
            className="rd-stack"
            onSubmit={submit((data) => run('ack', { id: m.id, result: value(data, 'result') }, close))}
          >
            <label className="rd-field">
              {question ? 'Answer for ' + name(p, m.to) : 'What action did ' + name(p, m.to) + ' take?'}
              <textarea autoFocus rows={3} required name="result" />
            </label>
            <div className="rd-inline rd-wrap">
              <button className="rd-btn" type="button" onClick={() => setRespond(false)}>
                Cancel
              </button>
              <button className="rd-primary" type="submit" disabled={busy}>
                {question ? 'Submit answer' : 'Record action'}
              </button>
            </div>
          </form>
        ) : (
          <div className="rd-inline rd-wrap">
            {m.from && (!question || current !== 1) && (
              <button
                className="rd-btn"
                onClick={() => open({ kind: 'message', worker: m.to, source: m.from })}
              >
                <Reply size={14} />
                Reply
              </button>
            )}
            <span className="rd-fill" />
            {current === 1 && !m.dismissed && (
              <button className="rd-primary" onClick={() => setRespond(true)}>
                {question ? <Reply size={14} /> : <Check size={14} />}
                {question ? 'Answer question' : 'Record action'}
              </button>
            )}
          </div>
        )}
      </div>
    </>
  )
}
