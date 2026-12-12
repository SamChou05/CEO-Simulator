import { useLayoutEffect, useRef, useState } from 'react'
import {
  eligibleEntry,
  guidanceConflict,
  guidanceRef,
  previewGuidance,
} from '../../server/finding-guidance.mjs'
import { unique, uniqueById } from '../records'
import type { Note } from '../types'
import { usePanel } from './context'
import { date } from './format'
import { done } from './TaskRows'

export function FindingGuidance({ finding, exit }: { finding: Note; exit: () => void }) {
  const { p, foreground, busy, run } = usePanel()
  const [source] = useState(() => guidanceRef(finding))
  const [target, setTarget] = useState<ReturnType<typeof guidanceRef>>()
  const suggestion = finding.suggestedGuidance
  const [draft, setDraft] = useState(suggestion ?? finding.text)
  const [declining, setDeclining] = useState(false)
  const [review, setReview] = useState<ReturnType<typeof previewGuidance>>()
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    heading.current?.focus()
  }, [review, declining])
  const decisions = uniqueById(p.notes).filter((n) => eligibleEntry(n, true))
  const author = unique(p.workers, source.worker)
  const text = draft.trim()
  const conflict = declining
    ? guidanceConflict(p, source)
    : guidanceConflict(p, source, target, review?.recent)
  const offline = p.activityStale || p.storageHold
  const unchanged = target && text === target.text
  const blocked = !!(
    busy ||
    foreground === false ||
    offline ||
    conflict ||
    !text ||
    unchanged ||
    text.includes('\0')
  )
  const references = target
    ? p.tasks.filter((t) => !done(t) && t.decisionRefs?.some((r) => r.id === target.id)).length
    : 0

  const canDecline = !busy && foreground !== false && !offline && !guidanceConflict(p, source)
  function decline() {
    if (!declining || !suggestion || !canDecline) return
    void run(
      'note',
      { id: source.id, expectedRevision: source.revision, guidance: { decline: true, source } },
      exit,
    )
  }

  function approve() {
    if (!review || blocked) return
    void run(
      'note',
      {
        decision: true,
        text,
        id: target?.id,
        expectedRevision: target?.revision,
        guidance: { source, target, recent: review.recent },
      },
      exit,
    )
  }

  return (
    <section className="rd-box rd-suggest" aria-label="Project guidance">
      <h3 className="rd-title" ref={heading} tabIndex={-1}>
        {declining
          ? 'Decline this suggested rule?'
          : review
            ? target
              ? 'Review decision update'
              : 'Review new decision'
            : 'Propose project guidance'}
      </h3>
      <div>
        <strong>Saved finding · v{source.revision}</strong>
        <p className="rd-muted">
          {date(finding.updatedAt ?? source.at)} · {source.id}
        </p>
        {source.worker && (
          <p className="rd-muted">
            Linked agent · {author?.name ?? 'Unavailable'} · {source.worker}
          </p>
        )}
        <p className="rd-copy" dir="auto">
          {source.text}
        </p>
      </div>
      {suggestion && (
        <div>
          <strong>Suggested rule · Pending review</strong>
          <p className="rd-copy" dir="auto">
            {suggestion}
          </p>
        </div>
      )}
      {declining ? (
        <>
          <p>This permanently removes the suggestion. The finding and shared decisions stay unchanged.</p>
          <div className="rd-inline rd-wrap">
            <button className="rd-btn" type="button" disabled={busy} onClick={() => setDeclining(false)}>
              Go back
            </button>
            <button className="rd-danger" type="button" disabled={!canDecline} onClick={decline}>
              Confirm decline
            </button>
          </div>
        </>
      ) : (
        <>
          {!review && (
            <label className="rd-field">
              Decision to change
              <select
                disabled={busy || !!conflict}
                value={target?.id ?? ''}
                onChange={(e) => {
                  const next = unique(decisions, e.target.value)
                  setTarget(next && guidanceRef(next))
                }}
              >
                <option value="">Create a new decision</option>
                {decisions.map((n, i) => (
                  <option key={n.id} value={n.id}>
                    Update {i + 1} · v{n.revision ?? 1} · {n.text.slice(0, 90)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {target ? (
            <div>
              <strong>Current decision · v{target.revision}</strong>
              <p className="rd-muted">{target.id}</p>
              <p className="rd-copy" dir="auto">
                {target.text}
              </p>
            </div>
          ) : (
            <p className="rd-muted">The finding stays in the brief. No existing decision will be edited.</p>
          )}
          {review ? (
            <>
              <div>
                <strong>Proposed decision · v{target ? target.revision + 1 : 1}</strong>
                <p className="rd-copy" dir="auto">
                  {text}
                </p>
              </div>
              <p>
                Agents in <bdi>{p.name}</bdi> can already look up the finding. Approval makes the decision
                available in the same project without sending a message or starting a turn.
              </p>
              <p className="rd-muted" dir="ltr">
                {p.cwd}
              </p>
              <p className={review.included ? 'rd-muted' : 'rd-warn'}>
                {review.included
                  ? 'Future turns include this text while it is among the ten most recent decisions.'
                  : 'This older decision stays outside the ten most recent. Only assignments that require it receive it automatically.'}
              </p>
              {!target && review.recent.length === review.decisions.length && (
                <p className="rd-warn">
                  The current tenth decision stays in the brief but drops out of automatic context.
                </p>
              )}
              <details className="rd-output">
                <summary>Shared decisions after approval ({review.decisions.length})</summary>
                <ol>
                  {review.decisions.map((value: string, i: number) => (
                    <li key={i} className="rd-copy" dir="auto">
                      {value}
                    </li>
                  ))}
                </ol>
              </details>
              {!!references && (
                <p className="rd-warn">
                  {references} open {references === 1 ? 'assignment uses' : 'assignments use'} this decision.
                  Updating it holds future starts and requires review of active results.
                </p>
              )}
            </>
          ) : (
            <label className="rd-field">
              Proposed decision
              <textarea rows={4} value={draft} onChange={(e) => setDraft(e.target.value)} readOnly={busy} />
            </label>
          )}
          {unchanged && <p className="rd-muted">Change the decision text before reviewing.</p>}
        </>
      )}
      {conflict && (
        <p className="rd-warn" role="alert">
          {conflict} Copy your proposal before closing.
        </p>
      )}
      {offline && (
        <p className="rd-warn" role="alert">
          Wait for a fresh project snapshot before approving.
        </p>
      )}
      {!declining && (
        <div className="rd-inline rd-wrap">
          <button type="button" className="rd-btn" disabled={busy} onClick={exit}>
            {review && !suggestion ? 'Decline' : 'Cancel'}
          </button>
          {suggestion && (
            <button
              type="button"
              className="rd-link"
              disabled={!canDecline}
              onClick={() => setDeclining(true)}
            >
              Decline suggestion
            </button>
          )}
          {review && (
            <button type="button" className="rd-btn" disabled={busy} onClick={() => setReview(undefined)}>
              Edit proposal
            </button>
          )}
          {review ? (
            <button type="button" key="approve" className="rd-primary" disabled={blocked} onClick={approve}>
              {target ? 'Approve update' : 'Approve new decision'}
            </button>
          ) : (
            <button
              type="button"
              key="review"
              className="rd-primary"
              disabled={blocked}
              onClick={() => setReview(previewGuidance(p, target, text))}
            >
              Review guidance
            </button>
          )}
        </div>
      )}
    </section>
  )
}
