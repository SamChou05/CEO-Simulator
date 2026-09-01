import { useState } from 'react'
import type { DetailProps, Message } from '../types'
import { unique } from '../records'
import { useIntentKey } from '../useIntentKey'
import type { UsageSnapshot } from './Usage'

type Props = Pick<DetailProps, 'p' | 'act' | 'open'>

function Retry({
  act,
  open,
  message,
  recipient,
  issue,
}: Pick<Props, 'act' | 'open'> & {
  message: Message
  recipient: string
  issue: string
}) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const intent = useIntentKey()
  async function dismiss() {
    setBusy(true)
    setError('')
    const data = { id: message.id, expectedIssue: issue }
    try {
      await act('dismissRetry', { ...data, key: intent.keyFor(data) })
      // Only a new snapshot can confirm removal of this particular retry.
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not dismiss the retry. Check the message.')
      setBusy(false)
    }
  }
  return (
    <div className="usage-retry">
      <p>
        Retry pending for <strong>{recipient}</strong>
      </p>
      <button
        type="button"
        className="usage-retry-source"
        onClick={() => open({ kind: 'message', id: message.id })}
      >
        <bdi>{message.text}</bdi>
      </button>
      {error && <p role="alert">{error}</p>}
      {confirm ? (
        <>
          <p role="alert">
            Stop retrying this {message.kind}? The message stays in history. Other work can start if allowed.
            {message.kind === 'question' && ' This may interrupt the assignment waiting for the answer.'}
          </p>
          <div key="confirm">
            <button
              className="btn"
              type="button"
              autoFocus
              disabled={busy}
              onClick={() => {
                setConfirm(false)
                setError('')
              }}
            >
              Keep retry
            </button>
            <button
              className="btn"
              type="button"
              disabled={busy}
              onClick={dismiss}
              onKeyDown={(e) => {
                if (e.repeat) e.preventDefault()
              }}
            >
              {busy ? 'Dismissing…' : 'Confirm dismissal'}
            </button>
          </div>
        </>
      ) : (
        <button type="button" key="open" className="btn" onClick={() => setConfirm(true)}>
          Dismiss retry
        </button>
      )}
    </div>
  )
}

// The server identifies retries tied to a specific closed Resume. An
// ordinary send, task-bound reply or a temporary capacity wait cannot qualify.
export function HeldRetries({ p, open, act, waits }: Props & { waits: UsageSnapshot['waits'] }) {
  return waits.map(({ retryIssue, message, worker, kind, task }) => {
    if (!retryIssue || !message || task || kind === 'capacity') return null
    const row = unique(p.messages, message)
    const recipient = unique(p.workers, worker)
    if (
      !recipient ||
      !row ||
      row.to !== worker ||
      row.replyTo ||
      row.dismissed ||
      row.failed ||
      row.state !== 'sent'
    )
      return null
    const name = p.workers.some((w) => w !== recipient && w.name === recipient.name)
      ? recipient.name + ' · ' + worker
      : recipient.name
    return (
      <Retry
        key={JSON.stringify([p.id, worker, message, retryIssue, name, row.text])}
        message={row}
        recipient={name}
        issue={retryIssue}
        open={open}
        act={act}
      />
    )
  })
}
