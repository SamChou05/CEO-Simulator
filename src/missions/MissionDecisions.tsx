import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { BookOpenCheck } from 'lucide-react'
import { decisionRevision, readableDecision } from '../../server/decision-gates.mjs'
import type { DecisionRef, Note } from '../types'
import { uniqueById } from './missionChoices'
import type { MissionProject, Plan } from './plan'
import './MissionDecisions.css'

type Props = {
  open: boolean
  show: (value: boolean) => void
  changes: number
  p: MissionProject
  plan: Plan
  update: (next: Plan) => boolean
}
type Review = DecisionRef & {
  project: string
  plan: Plan
  text: string
  previous?: { version: number; text: string }
}

function excerpt(text: string) {
  const short = text
    .slice(0, 160)
    .replace(/[\ud800-\udbff]$/, '')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > 160 ? short + '…' : short
}

function pinned(note: Note | undefined, revision: number) {
  if (!note) return
  if (decisionRevision(note) === revision) return note.text
  return note.history?.find((item) => item.revision === revision)?.text
}

export function MissionDecisions({ p, plan, changes, update, open, show }: Props) {
  const [review, inspect] = useState<Review>()
  const [warning, warn] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const back = useRef<HTMLButtonElement>(null)
  const done = useRef<HTMLButtonElement>(null)
  const returnTo = useRef<string | undefined>(undefined)
  const heading = useId()
  const selected = plan.decisionRefs ?? []
  const pins = new Map(selected.map((pin) => [pin.id, pin]))
  const notes = p.notes ?? []
  const decisions = new Map(
    uniqueById(notes)
      .filter(readableDecision)
      .map((note) => [note.id, note]),
  )
  const available = [...decisions.values()].filter((note) => !note.withdrawn && !pins.has(note.id))
  const ids = [...pins.keys(), ...available.map((note) => note.id)]
  const current = review && decisions.get(review.id)

  // Never retarget a focused confirmation after a new snapshot. Even a later
  // reversion must go through the list and a fresh review.
  const drift =
    review &&
    (review.project !== p.id || review.plan !== plan
      ? 'Draft changed. Go back and review the current plan.'
      : !current ||
          current.withdrawn ||
          decisionRevision(current) !== review.revision ||
          current.text !== review.text
        ? 'Decision changed. Go back and review the current version.'
        : '')
  const alert = warning || drift
  useLayoutEffect(() => {
    if (drift) warn(drift)
  }, [drift])

  useLayoutEffect(() => {
    if (!open) return
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [open])
  useLayoutEffect(() => {
    if (!open) return
    if (review) {
      const content = dialog.current?.querySelector('.md-content')
      if (content) content.scrollTop = 0
      back.current?.focus()
      return
    }
    const rows = Array.from(dialog.current!.querySelectorAll<HTMLElement>('article'))
    const row = rows.find((el) => el.dataset.decision === returnTo.current) ?? rows[0]
    ;(row?.querySelector('button') ?? done.current)?.focus()
  }, [open, review, alert])
  useLayoutEffect(() => {
    // If a pin or a draft changed while Remove was focused, its keyed button
    // has gone. Keep focus on a safe control, never on its replacement.
    if (open && !dialog.current?.contains(document.activeElement)) (back.current ?? done.current)?.focus()
  })

  function list() {
    inspect(undefined)
    warn('')
  }
  function close() {
    const fallback = trigger.current?.closest('.ms-goals')?.querySelector<HTMLInputElement>('[name=goal]')
    returnTo.current = undefined
    show(false)
    list()
    queueMicrotask(() => (trigger.current ?? fallback)?.focus())
  }
  function key(e: KeyboardEvent<HTMLDialogElement>) {
    e.stopPropagation()
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
    }
    if (e.key !== 'Tab') return
    const items = e.currentTarget.querySelectorAll<HTMLElement>('button:enabled,[tabindex="0"]')
    const first = items[0],
      last = items[items.length - 1]
    if ((e.shiftKey ? first : last) === document.activeElement) {
      e.preventDefault()
      ;(e.shiftKey ? last : first)?.focus()
    }
  }

  function apply(id: string, revision?: number) {
    if (drift || warning) return
    const refs = selected.filter((pin) => pin.id !== id)
    if (revision !== undefined) refs.push({ id, revision })
    const next = { ...plan }
    if (refs.length) next.decisionRefs = refs
    else delete next.decisionRefs
    returnTo.current = id
    if (update(next)) list()
    else warn('Draft changed. Close this dialog and review the updated plan.')
  }

  if (!open && !ids.length) return null
  return (
    <>
      <button
        className="btn"
        type="button"
        ref={trigger}
        data-mission-decisions
        aria-label="Required decisions"
        aria-haspopup="dialog"
        aria-describedby={heading + '-count'}
        title="Require project decisions for every stage"
        onClick={() => show(true)}
      >
        <BookOpenCheck size={15} aria-hidden="true" />
        Decisions{selected.length ? ' (' + selected.length + ')' : ''}
        {!!changes && <span className="ms-warning">!</span>}
      </button>
      <span className="ms-sr" id={heading + '-count'}>
        {selected.length} required on every stage. {!!changes && 'Review needed.'}
      </span>
      {open && (
        <dialog
          ref={dialog}
          className="ms-decisions"
          aria-labelledby={heading}
          onKeyDown={key}
          onCancel={(e) => {
            e.preventDefault()
            close()
          }}
        >
          <div className="ms-row md-heading">
            <h3 id={heading} className="ms-fill">
              Required decisions
            </h3>
            <button type="button" className="btn" ref={done} onClick={close}>
              Done
            </button>
          </div>
          <div
            className="md-content"
            key={review ? 'review' : 'list'}
            tabIndex={0}
            role="region"
            aria-label={review ? 'Review decision' : 'Project decisions'}
          >
            {alert && (
              <p role="alert" className="ms-danger">
                {alert}
              </p>
            )}
            {review ? (
              <>
                <strong>
                  {alert ? 'Reviewed' : 'Current'} v{review.revision}
                </strong>
                <p className="md-copy">{review.text}</p>
                {review.previous && (
                  <div className="md-prior">
                    <strong>Required v{review.previous.version}</strong>
                    <p className="md-copy">{review.previous.text}</p>
                  </div>
                )}
                <p className="ms-muted">Decision {review.id}</p>
              </>
            ) : (
              <>
                <p>Every stage requires the versions you select. Changes apply to this draft immediately.</p>
                <p className="ms-muted">
                  Only manual plans support required decisions. Review later changes on each task. Layout
                  reuse is unavailable for these runs.
                </p>
                <p role="status" className="ms-muted">
                  {selected.length} required{changes ? ' · Review needed for ' + changes : ''}
                </p>
                {!ids.length && <p>No current decisions.</p>}
                {ids.map((id, index) => {
                  const description = heading + '-decision-' + index
                  const note = decisions.get(id)
                  const pin = pins.get(id)
                  const version = note && decisionRevision(note)
                  const prior = pin && pinned(note, pin.revision)
                  const stale = pin && pin.revision !== version
                  return (
                    <article
                      key={JSON.stringify([p.id, plan.missionId, id, pin?.revision])}
                      data-decision={id}
                    >
                      {pin && <strong>Required v{pin.revision}</strong>}
                      {!note || note.withdrawn ? (
                        <p className="ms-warning" id={description}>
                          {note?.withdrawn ? 'Withdrawn' : 'Missing'} · {prior ? excerpt(prior) : id}
                        </p>
                      ) : (
                        <>
                          {stale && (
                            <p className="ms-warning">
                              Current v{version} ·{' '}
                              {pin.revision > version!
                                ? 'Remove the later requirement.'
                                : 'Review this change'}
                            </p>
                          )}
                          <p id={description}>{excerpt(note.text)}</p>
                        </>
                      )}
                      <div className="ms-row ms-wrap">
                        {note && !note.withdrawn && (
                          <button
                            type="button"
                            className="btn"
                            aria-describedby={description}
                            disabled={!!alert}
                            onClick={() => {
                              returnTo.current = id
                              inspect({
                                project: p.id,
                                plan,
                                id,
                                revision: version!,
                                text: note.text,
                                previous: stale
                                  ? {
                                      version: pin.revision,
                                      text: prior || 'Text unavailable for this version.',
                                    }
                                  : undefined,
                              })
                            }}
                          >
                            {pin && !stale ? 'View' : 'Review'} v{version}
                          </button>
                        )}
                        {pin && (
                          <button
                            type="button"
                            className="btn"
                            aria-describedby={description}
                            disabled={!!alert}
                            onClick={() => apply(id)}
                          >
                            Remove v{pin.revision}
                          </button>
                        )}
                      </div>
                    </article>
                  )
                })}
              </>
            )}
          </div>
          {review && (
            <div className="ms-row md-footer">
              <button type="button" className="btn" ref={back} onClick={list}>
                Back
              </button>
              {!alert && (pins.get(review.id)?.revision ?? 0) < review.revision && (
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => apply(review.id, review.revision)}
                >
                  {pins.has(review.id) ? 'Use' : 'Require'} v{review.revision}
                </button>
              )}
            </div>
          )}
        </dialog>
      )}
    </>
  )
}
