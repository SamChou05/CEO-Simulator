import { useEffect, useState } from 'react'
import { resolvedFeedback, useFeedbackStorage } from './reviewRecovery'
import { useLocalReviewCopy } from './useReviewDraft'

type Saved = Awaited<ReturnType<typeof resolvedFeedback>>[number]
type Copy = Saved | NonNullable<ReturnType<typeof useLocalReviewCopy>>

export function ResolvedFeedback({ scope }: { scope: string }) {
  const [removing, setRemoving] = useState('')
  const removal = useFeedbackStorage(removing)
  const local = useLocalReviewCopy(scope, setRemoving)
  const [unavailable, warn] = useState(false)
  const [saved, setSaved] = useState<Saved[]>([])
  const [attempt, setAttempt] = useState(0)
  const refresh = () => setAttempt((n) => n + 1)
  useEffect(() => {
    let active = true
    let timer: number
    void resolvedFeedback(scope)
      .then((rows) => {
        if (!active) return
        warn(false)
        setSaved(rows)
        const first = rows.at(-1)
        if (first) timer = window.setTimeout(refresh, Math.max(1, first.expires - Date.now()))
      })
      .catch(() => {
        if (active) {
          setSaved([])
          warn(true)
        }
      })
    window.addEventListener('focus', refresh)
    return () => {
      active = false
      clearTimeout(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [scope, attempt])
  const copies = local ? [local, ...saved] : saved
  return (
    <>
      {removal.status === 'uncleared' && (
        <div className="rd-inline rd-wrap" role="alert">
          Could not remove the saved feedback. Relay will try again.
          <button type="button" className="rd-btn rd-mini" onClick={removal.retry}>
            Retry removal
          </button>
        </div>
      )}
      {unavailable && (
        <div className="rd-inline rd-wrap" role="alert">
          Could not check for saved feedback.
          <button type="button" className="rd-btn rd-mini" onClick={refresh}>
            Retry lookup
          </button>
        </div>
      )}
      {copies.map((copy, index) => (
        <FeedbackCopy
          key={copy.key + ':' + copy.expires}
          copy={copy}
          refresh={refresh}
          number={copies.length > 1 ? index + 1 : undefined}
        />
      ))}
    </>
  )
}

function FeedbackCopy({ copy, refresh, number }: { copy: Copy; refresh: () => void; number?: number }) {
  const [text, show] = useState('')
  const [status, report] = useState('')
  const storage = 'storage' in copy ? copy.storage : undefined
  const suffix = number ? ' ' + number : ''
  async function open() {
    try {
      const value = await copy.read()
      if (copy.expires <= Date.now()) return refresh()
      show(value)
      report('')
    } catch {
      report('This copy is no longer available.')
      refresh()
    }
  }
  async function dismiss() {
    try {
      await copy.dismiss()
      show('')
      refresh()
    } catch {
      report('Could not dismiss this copy. Try again.')
    }
  }
  async function write() {
    if (copy.expires <= Date.now()) return refresh()
    try {
      await navigator.clipboard.writeText(text)
      report('Feedback copied.')
    } catch {
      report('Select the feedback above and copy it manually.')
    }
  }
  return (
    <section className="rd-box rd-stack" aria-label={'Local feedback' + suffix}>
      <strong>Unsent feedback{suffix}</strong>
      {storage?.status === 'failed' && (
        <div role="alert" className="rd-inline rd-wrap">
          This edit is only in this window. Keep it open until the draft saves.
          <button type="button" className="rd-btn rd-mini" onClick={storage.retry}>
            Retry save
          </button>
        </div>
      )}
      {storage?.status === 'saving' && <span role="status">Saving feedback…</span>}
      <span className="rd-muted">
        This review is closed. You can copy this draft on this device until{' '}
        {new Date(copy.expires).toLocaleTimeString()}.
      </span>
      {text && (
        <p
          className="rd-copy"
          tabIndex={0}
          style={{ whiteSpace: 'pre-wrap', maxHeight: 140, overflow: 'auto', userSelect: 'text' }}
        >
          {text}
        </p>
      )}
      <div className="rd-inline rd-wrap">
        <button className="rd-btn" onClick={text ? write : open}>
          {text ? 'Copy feedback' : 'View feedback'}
          {suffix}
        </button>
        <button className="rd-link" onClick={dismiss}>
          Dismiss feedback{suffix}
        </button>
      </div>
      {status && <span role="status">{status}</span>}
    </section>
  )
}
