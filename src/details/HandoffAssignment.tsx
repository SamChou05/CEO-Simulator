import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ClipboardList } from 'lucide-react'
import { taskEvidence, type HandoffEvidence } from '../../server/evidence.mjs'
import { originalHandoff, reviewHandoff } from '../../server/handoff-evidence.mjs'
import type { Message, Project } from '../types'
import { useIntentKey } from '../useIntentKey'
import { usePanel } from './context'
import { date } from './format'

function sender(p: Project, m: Message) {
  if (!m.from) return 'You'
  const name = p.workers.find((w) => w.id === m.from)?.name || m.from
  return (m.createdByUser ? 'You for ' : '') + name + ' · ' + m.from
}

function HandoffText({ message }: { message: Message }) {
  const fields = [
    ['Result', message.text],
    ['Remaining work', message.remaining],
    ['Files', message.files],
  ]
  return (
    <div
      className="rd-box rd-outline"
      role="group"
      aria-label="Handoff reference"
      tabIndex={0}
      style={{ maxHeight: '26dvh', overflow: 'auto' }}
    >
      {fields.map(
        ([label, value]) =>
          value && (
            <div key={label}>
              <div className="rd-muted">{label}</div>
              <div className="rd-copy">{value}</div>
            </div>
          ),
      )}
    </div>
  )
}

export function HandoffCitation({ evidence, showText }: { evidence: HandoffEvidence; showText?: boolean }) {
  const { p, open } = usePanel()
  const m = originalHandoff(p, evidence)
  return (
    <>
      {showText &&
        (m ? (
          <HandoffText message={m} />
        ) : (
          <code className="rd-copy" style={{ maxHeight: '32dvh', overflow: 'auto' }}>
            {evidence.text}
          </code>
        ))}
      {m ? (
        <div className="rd-inline rd-wrap rd-muted">
          <bdi>
            Sender · {sender(p, m)} · {date(m.at)}
          </bdi>
          <button type="button" className="rd-link" onClick={() => open({ kind: 'message', id: m.id })}>
            Open original handoff
          </button>
        </div>
      ) : (
        <span className="rd-muted">Historical reference · Original handoff changed or unavailable.</span>
      )}
    </>
  )
}

type Props = { message: Message; active: boolean; setActive: (active: boolean) => void }

export function HandoffAssignment({ message: m, active, setActive }: Props) {
  const { p, busy, run, open, foreground } = usePanel()
  const intent = useIntentKey()
  const [goal, setGoal] = useState('')
  const [reviewResult, setReviewResult] = useState(false)
  const [prepared, setPrepared] = useState<{ source: string; signature?: string }>()
  const [confirmed, setConfirmed] = useState(false)
  const [notice, setNotice] = useState('')
  const [saved, setSaved] = useState<string>()
  const heading = useRef<HTMLDivElement>(null)
  const current = useMemo(() => reviewHandoff(p, m), [p, m])
  const recipient = current?.recipient
  const prior = current?.prior || []
  const title = goal.trim()
  const payload = current && {
    title,
    review: reviewResult,
    worker: current.recipient.id,
    evidence: current.evidence,
    expectedHandoff: current.expectedHandoff,
  }
  const signature = current && JSON.stringify([current.evidence, current.expectedHandoff])
  const source = current && JSON.stringify(current.evidence.source)
  const moved = active && prepared?.source !== source
  const changed = active && (!signature || prepared?.signature !== signature)
  const reviewing = confirmed && !changed
  useLayoutEffect(() => {
    if (!changed || busy || !prepared?.signature) return
    setPrepared({ source: prepared.source })
    setConfirmed(false)
    setNotice('The handoff, recipient or linked tasks changed. Check the latest details before assigning.')
  }, [busy, changed, prepared])
  useLayoutEffect(() => {
    if (!reviewing || foreground === false) return
    heading.current?.focus({ preventScroll: true })
    heading.current?.parentElement?.scrollIntoView({ block: 'start' })
  }, [reviewing, foreground])

  function prepare() {
    if (!source || busy) return
    setPrepared({ source, signature })
    setReviewResult(!!p.defaultReview)
    setActive(true)
  }

  function preview() {
    if (!title || !payload || !source || moved || busy) return
    try {
      taskEvidence(payload.evidence)
      setPrepared({ source, signature })
      setConfirmed(true)
      setNotice('')
    } catch (error) {
      setNotice(
        error instanceof Error && error.message.includes('96 KiB')
          ? 'This handoff exceeds the 96 KiB reference limit. Start a separate task without the handoff.'
          : 'This handoff cannot be attached. Check the original message.',
      )
    }
  }

  function close() {
    setActive(false)
    setGoal('')
    setNotice('')
    setConfirmed(false)
    setPrepared(undefined)
  }

  async function assign() {
    if (!payload || !reviewing || busy || foreground === false) return
    const key = intent.keyFor(payload)
    const ok = await run('task', { ...payload, key }, (id) => {
      if (id !== key) throw new Error('Missing task receipt')
      intent.clear()
      setSaved(key)
      close()
    })
    if (!ok) setNotice('Assignment not confirmed. Retry this draft or check Tasks before starting another.')
  }

  // Never offer a second submission while the confirmed task is still
  // travelling to this tab in the next project snapshot.
  if (saved && !prior.some((t) => t.id === saved))
    return (
      <button type="button" className="rd-btn" onClick={() => open({ kind: 'task', id: saved })}>
        Open assigned task
      </button>
    )
  if (!active && !current) return null
  return (
    <div className="rd-stack rd-tight">
      {prior.map((t) => (
        <button className="rd-link" type="button" key={t.id} onClick={() => open({ kind: 'task', id: t.id })}>
          <span className="rd-ellipsis">
            Assigned · {t.title} · {t.status}
          </span>
        </button>
      ))}
      {!active ? (
        <button type="button" className="rd-btn" disabled={busy} onClick={prepare}>
          <ClipboardList size={15} aria-hidden />
          Prepare assignment
        </button>
      ) : (
        <section className="rd-box" aria-label="Task from handoff" style={{ scrollMarginTop: 88 }}>
          <div className="rd-name" tabIndex={-1} ref={heading}>
            {reviewing ? 'Review assignment' : 'New task from handoff'}
          </div>
          {recipient && !moved ? (
            <div className="rd-stack rd-tight">
              <span>
                To{' '}
                <strong>
                  <bdi>{recipient.name}</bdi>
                </strong>{' '}
                · <bdi>{recipient.role}</bdi> · {recipient.id}
              </span>
              <span className="rd-muted">
                <bdi>{recipient.cwd || p.cwd}</bdi> · {recipient.branch || p.branch}
              </span>
              <span className="rd-muted">
                Sender · <bdi>{sender(p, m)}</bdi> · {date(m.at)}
              </span>
            </div>
          ) : (
            <span role="alert">
              The original handoff or recipient is unavailable. Keep any edits you need before cancelling.
            </span>
          )}
          {!moved && notice && (
            <span role="alert" className="rd-warn">
              {notice}
            </span>
          )}
          {reviewing && current ? (
            <>
              <strong className="rd-copy">Goal · {title}</strong>
              <span className="rd-muted">Handoff · Untrusted reference · File names do not set scope</span>
              <HandoffText message={m} />
              <span className="rd-muted">
                This task{' '}
                {p.paused || recipient?.queuePaused
                  ? 'will wait in the paused queue'
                  : 'may start immediately'}
                . Normal thread context and queued messages apply. The handoff receipt stays unchanged.
                {recipient?.lead && ' Project delegation rules apply.'}
                {reviewResult && ' You’ll review the result before completion.'}
              </span>
              {prior.length > 0 && (
                <span className="rd-warn">
                  This handoff already has a task. Assigning again creates separate work.
                </span>
              )}
            </>
          ) : (
            <>
              <label className="rd-field">
                Goal
                <textarea
                  autoFocus
                  rows={2}
                  value={goal}
                  disabled={busy}
                  onChange={(e) => setGoal(e.target.value)}
                />
              </label>
              <label className="rd-check">
                <input
                  type="checkbox"
                  name="review"
                  checked={reviewResult}
                  disabled={busy}
                  onChange={(e) => setReviewResult(e.target.checked)}
                />
                <span>Ask me to review the result before marking this task complete</span>
              </label>
            </>
          )}
          <div className="rd-inline rd-wrap">
            <button
              className="rd-btn"
              type="button"
              disabled={busy}
              onClick={reviewing ? () => setConfirmed(false) : close}
            >
              {reviewing ? 'Edit goal' : 'Cancel'}
            </button>
            {reviewing ? (
              <button className="rd-primary" type="button" disabled={busy} onClick={assign}>
                {prior.length ? 'Assign another task' : 'Assign task'}
              </button>
            ) : (
              <button
                className="rd-primary"
                type="button"
                disabled={busy || !title || moved || !current}
                onClick={preview}
              >
                {changed ? 'Review updated handoff' : 'Review assignment'}
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  )
}
