import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { usePanel } from '../details/context'
import { date, time } from '../details/format'
import { PeerHold } from './PeerHold'
import { reviewPeers } from './reviewPeers'
import { useIntentKey } from '../useIntentKey'

type Target = {
  task: string
  worker: string
  attempt: string
  turn: string
  expectedAssignmentVersion: string
}
export type OriginalTask = { target: Target; thread: string; name: string; title: string; cwd: string }

type Preview = Omit<Target, 'expectedAssignmentVersion'> & {
  eligible: true
  revisionProof?: string
  review: string
  thread: string
  item: string
  reply: string
  checkedAt: number
  expiresAt: number
  checkout: { branch: string; revision: string; dirty: false }
}

const text = (value: unknown) => typeof value === 'string' && !!value.trim()
const expired = 'This inspection expired. Review the original result again.'

// Check turn can show a shortened or legacy reply. Only the separate,
// server-bound inspection has authority to send a result to review.
function matches(value: Preview, { target, thread }: OriginalTask) {
  return (
    value?.eligible === true &&
    value.worker === target.worker &&
    value.task === target.task &&
    value.turn === target.turn &&
    value.attempt === target.attempt &&
    value.thread === thread &&
    text(value.item) &&
    text(value.review) &&
    text(value.reply) &&
    value.checkout?.dirty === false &&
    typeof value.checkout.branch === 'string' &&
    typeof value.checkout.revision === 'string' &&
    /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value.checkout.revision) &&
    Number.isSafeInteger(value.checkedAt) &&
    Number.isSafeInteger(value.expiresAt) &&
    value.expiresAt > value.checkedAt &&
    value.expiresAt - value.checkedAt <= 5 * 60 * 1000
  )
}

export function OriginalResult({ source, children }: { source: OriginalTask; children: ReactNode }) {
  const { act, run, busy, open, p } = usePanel()
  const { keyFor } = useIntentKey()
  const [preview, setPreview] = useState<Preview>()
  const [reading, setReading] = useState(false)
  const [notice, setNotice] = useState('')
  const [blocked, setBlocked] = useState<string>()
  const [sending, setSending] = useState(false)
  const [saved, setSaved] = useState(false)
  const request = useRef(0)
  const posting = useRef(false)
  const answer = useRef<HTMLDivElement>(null)
  const { target } = source

  // Only link records that match the inspection and live workspace. Both
  // sides use the same ordered, bounded projection, never message bodies.
  const peers = preview || blocked ? reviewPeers(p, source, preview?.revisionProof) : undefined
  const held = blocked && peers && JSON.stringify(peers) === blocked ? peers : undefined
  const changed = (!!blocked && !held) || (!!preview && peers !== undefined)
  useLayoutEffect(() => {
    if (changed && !sending && !saved)
      clear('The recovery details changed. Review the original result again.')
  }, [changed, sending, saved])

  // A closed, replaced or hidden panel cannot adopt a late answer.
  useLayoutEffect(
    () => () => {
      request.current++
    },
    [],
  )
  useLayoutEffect(() => {
    if (!preview || sending || saved) return
    answer.current?.focus()
    const timer = window.setTimeout(() => clear(expired), Math.max(0, preview.expiresAt - Date.now()))
    return () => clearTimeout(timer)
  }, [preview, sending, saved])

  function clear(message = '', hold?: unknown) {
    request.current++
    setNotice(message)
    setBlocked(hold ? JSON.stringify(hold) : undefined)
    setReading(false)
    setPreview(undefined)
  }

  async function inspect() {
    if (reading || busy) return
    const id = ++request.current
    setNotice('')
    setBlocked(undefined)
    setReading(true)
    try {
      const value = await act('reviewRecovery', target)
      if (id !== request.current) return
      if (value?.eligible === false && text(value.reason)) return clear(value.reason, value.peerHold)
      if (!matches(value, source)) return clear('The original result could not be matched to this task.')
      if (value.expiresAt <= Date.now()) return clear(expired)
      setPreview(value)
      setReading(false)
    } catch (error) {
      if (id === request.current)
        clear(error instanceof Error ? error.message : 'Could not inspect this answer. Try again.')
    }
  }

  async function send() {
    if (busy || posting.current || !preview || saved || changed) return
    if (Date.now() >= preview.expiresAt) return clear(expired)
    posting.current = true
    setSending(true)
    const id = request.current
    const payload = { ...target, review: preview.review }
    const ok = await run('recoverResult', { ...payload, key: keyFor(payload) }, (issue) => {
      if (id !== request.current) return
      setSaved(true)
      if (text(issue)) open({ kind: 'issue', id: issue })
    })
    posting.current = false
    setSending(false)
    if (!ok && id === request.current)
      clear('Sending was not confirmed. Check the Inbox before inspecting again.')
  }

  if (saved) return <p role="status">Sent to result review. Waiting for the updated task.</p>
  if (!preview)
    return (
      <>
        {children}
        {held ? <PeerHold hold={held} /> : notice && <p role="status">{notice}</p>}
        {reading ? (
          <div className="rd-inline rd-space">
            <span role="status">Inspecting the original result…</span>
            <button type="button" className="rd-btn rd-mini" onClick={() => clear()}>
              Cancel
            </button>
          </div>
        ) : (
          <button type="button" className="rd-btn" onClick={inspect} disabled={busy}>
            Review original result
          </button>
        )}
      </>
    )
  return (
    <>
      <strong>
        {source.name} · {source.title}
      </strong>
      <div
        ref={answer}
        className="recovery-reply"
        role="region"
        aria-label="Original Codex result"
        tabIndex={0}
      >
        {preview.reply}
      </div>
      <details>
        <summary>
          Clean checkout · {preview.checkout.branch || 'Detached HEAD'} ·{' '}
          {preview.checkout.revision.slice(0, 8)}
        </summary>
        <span>Observed {date(preview.checkedAt)}</span>
        <code>{source.cwd}</code>
        <code>{preview.checkout.revision}</code>
        <code>Turn {target.turn}</code>
      </details>
      <p>
        Open a separate review without another turn. You’ll decide whether to accept the answer there. Code
        changes remain unverified.
      </p>
      <div className="rd-inline rd-space rd-wrap">
        <button type="button" className="rd-link" disabled={busy} onClick={() => clear()}>
          Back to history
        </button>
        <span className="rd-muted">
          Checked {time(preview.checkedAt)} · Expires {time(preview.expiresAt)}
        </span>
      </div>
      <button
        type="button"
        className="rd-primary"
        disabled={busy}
        onClick={(e) => {
          if (e.detail <= 1) void send()
        }}
      >
        {sending ? 'Sending…' : 'Send to result review'}
      </button>
    </>
  )
}
