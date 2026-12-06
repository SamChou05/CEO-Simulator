import { ArrowRight, Files, GitBranch } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { locationOf, sameCheckout } from '../../server/worker-location.mjs'
import type { Task, Worker } from '../types'
import { usePanel } from './context'
import { kinds } from './format'
import { value } from './Panel'
import './message-preview.css'

// Read the actual controls on demand, including paths and templates inserted
// without native change events. Preview never creates a request or a draft key.
export function messageFields(fields: FormData) {
  return { text: value(fields, 'text'), files: value(fields, 'files') }
}

type Props = ReturnType<typeof messageFields> & {
  kind: string
  sender?: Worker
  recipient: Worker
  labels: Map<string, string>
  remaining?: string
  linked?: Task
  questionSource?: string
  deferred: boolean
}

export function MessagePreview({
  kind,
  sender,
  recipient,
  labels,
  text,
  files,
  remaining,
  linked,
  questionSource,
  deferred,
}: Props) {
  const { p } = usePanel()
  const view = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    view.current?.focus({ preventScroll: true })
    // Start above the content so account and queue warnings stay in view.
    view.current?.parentElement?.scrollTo(0, 0)
  }, [])
  const label = (worker: Worker) => labels.get(worker.id) ?? worker.name
  const separate = sender && !sameCheckout(p, sender, recipient.id)
  // The coordinator can associate an ordinary send with the sender's active
  // work at dispatch. That link is receipt metadata, not part of the body.
  const active =
    sender && kind !== 'question' && !linked
      ? p.tasks.find((t) => t.worker === sender.id && (t.status === 'working' || t.status === 'blocked'))
      : undefined
  const task = linked || active
  return (
    <section ref={view} className="rd-stack message-preview" aria-label="Recipient preview" tabIndex={-1}>
      <div className="rd-stack rd-tight">
        <strong className="rd-inline message-direction">
          <span>
            You
            {sender && (
              <>
                {' '}
                on behalf of <bdi>{label(sender)}</bdi>
              </>
            )}
          </span>
          <ArrowRight size={15} role="img" aria-label="to" />
          <bdi>{label(recipient)}</bdi>
        </strong>
        <span className="rd-muted">
          {kinds[kind]} · {deferred ? 'Next eligible assignment or resume' : 'As soon as possible'}
        </span>
      </div>
      <div className="rd-box">
        <div>
          {remaining !== undefined && <strong>Result</strong>}
          {text ? (
            <p className="rd-copy" dir="auto">
              {text}
            </p>
          ) : (
            <p className="rd-warn">Add {remaining !== undefined ? 'a result' : 'a ' + kind}.</p>
          )}
        </div>
        {files && (
          <div>
            <strong className="rd-inline">
              <Files size={14} aria-hidden /> File references
            </strong>
            <p className="rd-copy" dir="ltr">
              {files}
            </p>
          </div>
        )}
        {remaining !== undefined && (
          <div>
            <strong>Remaining work</strong>
            {remaining ? (
              <p className="rd-copy" dir="auto">
                {remaining}
              </p>
            ) : (
              <p className="rd-warn">Add the next step.</p>
            )}
          </div>
        )}
        {separate && (
          <div className="rd-muted">
            <strong>
              <GitBranch size={13} aria-hidden /> Sender’s separate checkout
            </strong>{' '}
            · <bdi>{locationOf(p, sender)}</bdi>
          </div>
        )}
      </div>
      <div className="rd-stack rd-tight rd-muted">
        {task && (
          <p>
            {linked ? 'Linked on the receipt' : 'Sender’s current task'} · <bdi>{task.title}</bdi>
          </p>
        )}
        {kind === 'question' && sender && (
          <p>
            <bdi>{label(sender)}</bdi> waits for a reply before taking new work.{' '}
            {questionSource && (
              <>
                Question source · <bdi>{questionSource}</bdi>
              </>
            )}
          </p>
        )}
        <p>Relay doesn’t attach chat history or file contents automatically.</p>
      </div>
    </section>
  )
}
