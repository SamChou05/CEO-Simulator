import { useLayoutEffect, useRef, useState } from 'react'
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
  const row = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const submit = useRef<HTMLButtonElement>(null)
  const returning = useRef(false)
  useLayoutEffect(() => {
    if (!confirm && returning.current) toggle.current?.focus()
    returning.current = false
    if (error && document.activeElement === row.current) submit.current?.focus()
  }, [confirm, error])

  // A new Resume replaces this exact row. Restore a local reading position
  // only if its focused element disappeared and nothing else took focus.
  useLayoutEffect(() => {
    const item = row.current!
    return () => {
      const usage = item.closest('.usage')
      if (!usage || !item.contains(document.activeElement)) return
      const index = Array.from(usage.querySelectorAll('.usage-retry')).indexOf(item)
      queueMicrotask(() => {
        if (!usage.isConnected || document.activeElement !== document.body) return
        const rows = Array.from(usage.querySelectorAll<HTMLElement>('.usage-retry'))
        const nearest =
          rows.find((r) => r.dataset.retry === item.dataset.retry) ?? rows[Math.min(index, rows.length - 1)]
        const next =
          nearest?.querySelector<HTMLElement>('.usage-retry-source') ??
          usage.querySelector<HTMLElement>(
            '.usage-hold .budget-progress-source button, .usage-switch [aria-pressed="true"]',
          )
        next?.focus()
      })
    }
  }, [])

  async function dismiss() {
    // Keep a stable focus target while both actions are disabled.
    if (row.current?.contains(document.activeElement)) row.current.focus({ preventScroll: true })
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
    <div
      ref={row}
      className="usage-retry"
      data-retry={message.id}
      tabIndex={busy ? 0 : -1}
      role="group"
      aria-label={'Retry pending for ' + recipient}
    >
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
                returning.current = true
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
              ref={submit}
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
        <button ref={toggle} type="button" key="open" className="btn" onClick={() => setConfirm(true)}>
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
