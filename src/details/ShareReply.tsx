import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Send, Share2 } from 'lucide-react'
import { resolveReplySource } from '../../server/evidence.mjs'
import { replyAddress } from '../../server/reply-address.mjs'
import { DeliveryCost, DeliveryTiming } from '../DeferredDelivery'
import { resolveSplit } from '../splitChatTarget'
import { useIntentKey } from '../useIntentKey'
import { connectionRoster } from './connectCommand'
import { usePanel } from './context'
import { Footer, Head, submit } from './Panel'
import { useReplyDigest } from './ReplyFork'
import { RecipientQueue } from './ReplyReceipt'
import './share-note.css'

// This review never uses a normal composer draft. Only the verified excerpt
// is eligible for delivery, with neither an inferred target nor extra context.
export function ShareReply() {
  const { panel, p, snapshot, foreground, busy, run, open } = usePanel()
  const { worker, contextDraft: text, replySource: source, replyReview: review } = panel
  const [target, choose] = useState<{ id: string; address: string } | null>()
  const [deferred, defer] = useState(false)
  const intent = useIntentKey(review?.attempts)
  const form = useRef<HTMLFormElement>(null)
  const people = useMemo(() => connectionRoster(p, snapshot), [p, snapshot])
  const sender = worker && people.get(worker)
  const recipients = [...people.values()].filter(
    (party) => party.worker.id !== worker && replyAddress(p, party.worker),
  )
  const recipient =
    target &&
    recipients.find(
      (party) => party.worker.id === target.id && replyAddress(p, party.worker) === target.address,
    )
  const row = useMemo(
    () => resolveReplySource(p, { kind: 'reply', text, source, edited: false }),
    [p, text, source],
  )
  const digest = useReplyDigest(row?.text)
  const waiting = row && digest === undefined
  const changed =
    !row ||
    !sender ||
    !source ||
    !review ||
    !text ||
    (!!panel.split && !resolveSplit(p, panel, snapshot)) ||
    source.worker !== worker ||
    review.sender !== replyAddress(p, sender.worker) ||
    review.at !== row.at ||
    (!waiting && digest !== source.digest)

  // A reappearing option is not a new choice. If the form is removed for
  // verification, also reset the timing to match its remounted checkbox.
  useLayoutEffect(() => {
    if (changed) {
      choose(undefined)
      defer(false)
    } else if (target && !recipient) choose(null)
  }, [changed, target, recipient])

  function send() {
    if (
      !form.current ||
      busy ||
      foreground === false ||
      changed ||
      waiting ||
      !target ||
      !recipient ||
      !review
    )
      return
    const data = {
      kind: 'message',
      exactAddress: true,
      from: worker,
      to: target.id,
      ...(deferred && { defer: true }),
      expectedReply: { sender: review.sender, at: review.at, source, recipient: target.address },
    }
    // Retain only the identity of an unconfirmed send across Back. The
    // digest and exact offsets already bind the outgoing text.
    run('message', { ...data, text, key: intent.keyFor(data) }, (id) => {
      intent.clear()
      open({ kind: 'message', id })
    })
  }

  return (
    <>
      <Head icon={<Share2 size={17} />} title="Share reply" detail={p.name} />
      <form className="rd-form" ref={form} onSubmit={submit(send)}>
        <div className="rd-body" inert={busy}>
          {changed ? (
            <div className="rd-box rd-callout" role="alert">
              This reply or sender can’t be verified. Return to the chat and select the excerpt again.
            </div>
          ) : (
            <>
              <p>
                You’re sending a message on behalf of{' '}
                <strong>
                  <bdi>{sender.name}</bdi>
                </strong>{' '}
                · <bdi>{sender.account}</bdi>
              </p>
              <label className="rd-field">
                To
                <select
                  required
                  value={recipient?.worker.id ?? ''}
                  onChange={(event) => {
                    const id = event.currentTarget.value
                    const address = replyAddress(p, people.get(id)?.worker)
                    choose(address && id !== worker ? { id, address } : undefined)
                  }}
                >
                  <option value="">Choose a recipient</option>
                  {recipients.map(({ worker, name, account }) => (
                    <option key={worker.id} value={worker.id}>
                      {name} · {worker.role} · {account}
                    </option>
                  ))}
                </select>
              </label>
              {target !== undefined && !recipient ? (
                <p className="rd-box rd-callout" role="alert">
                  The recipient changed. Choose a recipient again.
                </p>
              ) : !recipients.length ? (
                <p className="rd-muted" role="status">
                  No other eligible agents are available.
                </p>
              ) : null}
              <div className="rd-stack rd-tight">
                <strong>Outgoing message</strong>
                <pre className="rd-share-passage" dir="auto" tabIndex={0}>
                  {text}
                </pre>
                <span className="rd-muted" role="status">
                  {waiting ? 'Verifying the original reply…' : 'Only this text will be shared.'}
                </span>
              </div>
              <DeliveryTiming deferred={deferred} onChange={defer} />
              {recipient && !deferred && recipient.worker.queuePaused && (
                <RecipientQueue worker={recipient.worker} draft />
              )}
            </>
          )}
        </div>
        <Footer label="Send message" icon={<Send size={14} />} disabled={changed || waiting || !recipient}>
          {!changed && recipient && (
            <DeliveryCost deferred={deferred} queuePaused={recipient.worker.queuePaused} />
          )}
        </Footer>
      </form>
    </>
  )
}
