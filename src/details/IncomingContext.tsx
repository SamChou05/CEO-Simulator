import { useId, useMemo } from 'react'
import { ChevronRight, Inbox } from 'lucide-react'
import { deferredQueue } from '../../server/deferred-messages.mjs'
import { uniqueById } from '../missions/missionChoices'
import type { Message, Worker } from '../types'
import { usePanel } from './context'
import { date, kinds } from './format'
import { Head } from './Panel'
import { passageOrigin } from './ShareNote'
import './incoming-context.css'

type Mode = 'steer' | 'thread' | 'plan' | 'task'

export function useIncomingLink(worker: Worker | undefined, mode: Mode) {
  const { p, open, busy } = usePanel()
  const queue = useMemo(() => worker && deferredQueue(p, worker.id), [p.messages, worker?.id])
  if (!worker || worker.archived || !queue || p.workers.filter((w) => w.id === worker.id).length !== 1)
    return null
  const { ready, held } = queue
  if (!ready.length && !held.length) return null
  const hint =
    mode === 'plan'
      ? 'Planning skips these'
      : mode === 'steer'
        ? 'Steering skips these'
        : 'Next task or resume'
  return (
    <button
      className="rd-link rd-incoming-link"
      type="button"
      disabled={busy}
      title="Inspect incoming context"
      onClick={() => open({ kind: 'incoming', worker: worker.id, tab: mode })}
    >
      <Inbox size={14} />
      {ready.length
        ? ready.length + (ready.length === 1 ? ' deferred message · ' : ' deferred messages · ') + hint
        : 'Deferred delivery status · ' + held.length}
      <ChevronRight size={13} />
    </button>
  )
}

function Delivery({ message: m, number }: { message: Message; number?: number }) {
  const { p, open, snapshot } = usePanel()
  const description = useId()
  const sender = m.from && uniqueById(p.workers).find((w) => w.id === m.from)
  const recipient = p.workers.find((w) => w.id === m.to)
  const separate = sender && (sender.cwd || p.cwd) !== (recipient?.cwd || p.cwd)
  const source = m.noteSource
  const origin = source && passageOrigin(p, snapshot?.projects, source, m.text)
  const task = m.task && uniqueById(p.tasks).find((t) => t.id === m.task)
  const author = sender
    ? sender.name +
      (p.workers.some((w) => w.id !== sender.id && w.name === sender.name) ? ' · ' + sender.id : '')
    : m.from || 'You'
  const label = source
    ? (source.decision ? 'Decision' : 'Finding') + ' v' + source.revision
    : m.updateId
      ? 'Team update'
      : kinds[m.kind] || 'Message'
  const unique = !!m.id && p.messages.filter((item) => item.id === m.id).length === 1
  return (
    <div className="rd-box rd-outline rd-incoming-item">
      <strong id={description}>
        {number ? number + '. ' : m.failed ? 'Failed · ' : 'Reserved · '}
        {label} ·{' '}
        <bdi>
          {source
            ? origin?.project?.name || 'Source unavailable'
            : (m.createdByUser && m.from ? 'You for ' : '') + author}
        </bdi>
      </strong>
      <span className="rd-muted">
        {date(m.at)}
        {task && (
          <>
            {' '}
            · <bdi>{task.title}</bdi>
          </>
        )}
        {origin && !origin.current && ' · Historical excerpt'}
        {separate && ' · Different checkout'}
      </span>
      <div className="rd-incoming-text" tabIndex={0}>
        <p dir="auto">{m.text}</p>
        {m.files && (
          <>
            <strong>Relevant files</strong>
            <p dir="auto">{m.files}</p>
          </>
        )}
        {m.remaining && (
          <>
            <strong>Remaining work</strong>
            <p dir="auto">{m.remaining}</p>
          </>
        )}
      </div>
      {unique ? (
        <button
          className="rd-link"
          type="button"
          aria-describedby={description}
          onClick={() => open({ kind: 'message', id: m.id })}
        >
          {number ? 'Inspect or dismiss' : 'Inspect delivery'} <ChevronRight size={13} />
        </button>
      ) : (
        <span className="rd-muted">Message ID unavailable or ambiguous.</span>
      )}
    </div>
  )
}

export function IncomingContext() {
  const { panel, p } = usePanel()
  const recipient = uniqueById(p.workers).find((w) => w.id === panel.worker)
  const { ready, held, bytes, maxBytes, maxItems } = deferredQueue(p, panel.worker)
  const count = ready.length + held.length
  return (
    <>
      <Head
        icon={<Inbox size={18} />}
        title="Incoming context"
        detail={
          recipient &&
          [
            recipient.name,
            p.name,
            p.workers.some((w) => w.id !== recipient.id && w.name === recipient.name) && recipient.id,
          ]
            .filter(Boolean)
            .join(' · ')
        }
      />
      <div className="rd-body rd-incoming">
        {!recipient || recipient.archived ? (
          <p role="status">This agent is unavailable.</p>
        ) : count === 0 ? (
          <p role="status">No deferred messages remain for this agent.</p>
        ) : (
          <>
            <div className="rd-inline rd-wrap rd-space" role="status">
              <span>
                <strong>{count}</strong> of {maxItems} messages
              </span>
              <span>
                <strong>{bytes.toLocaleString()}</strong> of {maxBytes.toLocaleString()} bytes
              </span>
            </div>
            {ready.length > 0 && (
              <>
                <p className="rd-muted">
                  {panel.tab === 'plan' && <strong>This planning turn skips deferred messages. </strong>}
                  {panel.tab === 'steer' && <strong>Steering the active turn skips these messages. </strong>}
                  The next non-planning task to start or resume receives these untrusted references. The queue
                  can change and another task may run first.
                </p>
                <section className="rd-stack rd-tight" aria-label="Delivery order">
                  <strong>Delivery order · {ready.length}</strong>
                  {ready.map((m: Message, i: number) => (
                    <Delivery key={m.id + ':' + i} number={i + 1} message={m} />
                  ))}
                </section>
              </>
            )}
            {held.length > 0 && (
              <section className="rd-stack rd-tight" aria-label="Reserved or failed">
                <strong>Reserved or failed · {held.length}</strong>
                <p className="rd-muted">These still use queue space. They won’t join the next assignment.</p>
                {held.map((m: Message, i: number) => (
                  <Delivery key={m.id + ':' + i} message={m} />
                ))}
              </section>
            )}
          </>
        )}
      </div>
    </>
  )
}
