import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import type { Note } from '../types'
import { usePanel } from './context'
import { submit, value } from './Panel'
import { done } from './TaskRows'

export function NoteEditor({
  note,
  text,
  worker,
  source,
  exit,
}: {
  note?: Note
  text: string
  worker?: string
  source?: string
  exit: () => void
}) {
  const { run, busy, p } = usePanel()
  const [confirm, setConfirm] = useState(false)
  const [expectedRevision] = useState(note?.decision ? (note.revision ?? 1) : undefined)
  const stale = note?.decision && expectedRevision !== (note.revision ?? 1)
  const references = note?.decision
    ? p.tasks.filter((t) => !done(t) && t.decisionRefs?.some((ref) => ref.id === note.id)).length
    : 0
  return (
    <form
      className="rd-stack rd-tight rd-box"
      onSubmit={submit((fields) =>
        run(
          'note',
          {
            id: note?.id,
            text: value(fields, 'text'),
            worker,
            source,
            expectedRevision,
            decision: fields.has('decision'),
          },
          exit,
        ),
      )}
    >
      <label className="rd-field">
        {note ? 'Edit ' + (note.decision ? 'decision' : 'finding') : 'Save to project brief'}
        <textarea
          required
          name="text"
          rows={3}
          defaultValue={text}
          autoFocus
          placeholder="Keep a concise, reusable finding…"
        />
      </label>
      {!note && (
        <label className="rd-check">
          <input type="checkbox" name="decision" />
          <span>Record as a decision that tasks can require</span>
        </label>
      )}
      {note?.decision && (
        <div className="rd-muted">
          {references
            ? references +
              (references === 1 ? ' open assignment uses' : ' open assignments use') +
              ' this decision. Changes hold future starts and require review of active results. '
            : ''}
          {confirm
            ? 'Withdrawal keeps previous versions and removes this decision from future prompts.'
            : 'Edits keep earlier versions.'}
        </div>
      )}
      {stale && (
        <span role="alert">This decision changed while you were editing. Reopen it to compare versions.</span>
      )}
      <div className="rd-inline rd-wrap">
        {note &&
          (confirm ? (
            <button
              type="button"
              className="rd-danger rd-mini"
              disabled={busy || stale}
              onClick={() => run('deleteNote', { id: note.id, expectedRevision }, exit)}
            >
              {note.decision ? 'Confirm withdrawal' : 'Confirm removal'}
            </button>
          ) : (
            <button
              type="button"
              className="rd-icon"
              onClick={() => setConfirm(true)}
              title={note.decision ? 'Withdraw decision' : 'Delete note'}
            >
              <Trash2 size={14} />
            </button>
          ))}
        <span className="rd-fill" />
        <button className="rd-btn rd-mini" type="button" onClick={exit}>
          Cancel
        </button>
        <button className="rd-primary rd-mini" disabled={busy || stale}>
          Save
        </button>
      </div>
    </form>
  )
}
