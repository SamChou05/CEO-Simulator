import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight, NotebookPen } from 'lucide-react'
import { formatMoveNote } from '../../server/move-note.mjs'
import { unique } from '../records'
import type { MoveNote, Task } from '../types'
import { usePanel } from './context'
import './continuation-note.css'

const fields = [
  ['completed', 'Completed work', 'What has already been done?'],
  ['remaining', 'Remaining work', 'What should the next agent do?'],
  ['caution', 'Cautions', 'What might have changed or need checking?'],
] as const
const empty = { completed: '', remaining: '', caution: '' }
const limit = 2000
type Note = Omit<MoveNote, 'worker'>

export function PendingContinuationNote({ task, moving }: { task: Task; moving?: boolean }) {
  const { p } = usePanel()
  const note = task.moveNote
  const pending = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (moving) pending.current?.scrollIntoView({ block: 'start' })
  }, [moving])
  if (p.demo || !note) return null
  const owner = unique(p.workers, task.worker)
  return (
    <section
      ref={pending}
      className="rd-box rd-outline rd-continuation-preview"
      aria-label="Pending continuation note"
    >
      <strong>Pending continuation note</strong>
      {moving && <p className="rd-warn">Saving this change will remove this note.</p>}
      <div className="rd-copy" tabIndex={0}>
        {formatMoveNote(note)}
      </div>
      {owner && note.worker === task.worker ? (
        <p className="rd-muted">
          For <bdi>{owner.name}</bdi>’s next attempt only. It won’t follow a new owner. See Run history for
          previously submitted notes.
        </p>
      ) : (
        <p className="rd-warn">The recipient of this note could not be verified.</p>
      )}
    </section>
  )
}

type Props = {
  attempt?: string
  disabled: boolean
  submit: (note?: Note) => void
}

// The parent keys this action to the reviewed assignment, destination and
// attempt. The draft never enters task templates or other assignment forms.
export function ReassignAction({ attempt, disabled, submit }: Props) {
  const [draft, setDraft] = useState(empty)
  const details = useRef<HTMLDetailsElement>(null)
  const note: Note | undefined = attempt ? { attempt } : undefined
  if (note) {
    for (const [key] of fields) {
      const text = draft[key].trim()
      if (text) note[key] = text
    }
  }
  const included = note && (note.completed || note.remaining || note.caution) ? note : undefined
  function remove() {
    setDraft(empty)
    if (!details.current) return
    details.current.open = false
    details.current.querySelector('summary')?.focus()
  }
  return (
    <>
      {attempt && (
        <details
          className="rd-deps rd-continuation"
          ref={details}
          onToggle={(event) => {
            if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: 'nearest' })
          }}
        >
          <summary>
            <NotebookPen size={14} aria-hidden />
            {included ? 'Edit continuation note' : 'Add continuation note'}
            <ChevronRight size={14} aria-hidden />
          </summary>
          <div className="rd-stack">
            <p className="rd-muted">
              Optional. The new agent receives this note on its first attempt. Private chat and permissions
              stay with the original thread.
            </p>
            {fields.map(([key, label, placeholder]) => (
              <label className="rd-field" key={key}>
                <span className="rd-inline rd-space">
                  {label}
                  <span className="rd-muted" aria-hidden>
                    {draft[key].length}/{limit}
                  </span>
                </span>
                <textarea
                  aria-label={label}
                  rows={2}
                  maxLength={limit}
                  placeholder={placeholder}
                  value={draft[key]}
                  disabled={disabled}
                  onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                />
              </label>
            ))}
          </div>
        </details>
      )}
      {included && (
        <section className="rd-box rd-outline rd-continuation-preview" aria-label="Continuation note preview">
          <div className="rd-inline rd-wrap rd-space">
            <strong>Note preview</strong>
            <button type="button" className="rd-link" disabled={disabled} onClick={remove}>
              Remove note
            </button>
          </div>
          <div className="rd-copy" tabIndex={0}>
            {formatMoveNote(included)}
          </div>
        </section>
      )}
      <button type="button" className="rd-primary" disabled={disabled} onClick={() => submit(included)}>
        Reassign task
      </button>
    </>
  )
}
