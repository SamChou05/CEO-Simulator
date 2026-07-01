import { useState } from 'react'
import { ArrowLeft, ArrowRight, MessageSquarePlus, Pencil, Trash2, X } from 'lucide-react'
import type { DetailProps } from './types'

export type Anchor = {
  path: string
  number: number
  side: 'base' | 'current'
  text: string
  previousPath?: string
}
type Note = Anchor & { id: string; comment: string; scope: string }
function label(anchor: Anchor) {
  const location = anchor.side === 'base' ? anchor.previousPath || anchor.path : anchor.path
  return location + ':' + anchor.number + (anchor.side === 'base' ? ' (removed)' : '')
}
function read(key: string): Note[] {
  try {
    const notes = JSON.parse(sessionStorage.getItem(key) || '[]')
    return Array.isArray(notes)
      ? notes.filter(
          (n) =>
            n?.id &&
            typeof n.path === 'string' &&
            typeof n.comment === 'string' &&
            typeof n.text === 'string',
        )
      : []
  } catch {
    return []
  }
}
function save(key: string, notes: Note[]) {
  try {
    if (notes.length) sessionStorage.setItem(key, JSON.stringify(notes))
    else sessionStorage.removeItem(key)
    return true
  } catch {
    return false
  }
}
export function useReview(key: string, scope: string) {
  // Scope contains the selected checkout and base. Save feedback only in
  // this tab until the developer explicitly assigns the prepared task.
  const [changes, setChanges] = useState<Record<string, Note[]>>({})
  const [temporary, setTemporary] = useState(false)
  const [board, showBoard] = useState(false)
  const notes = changes[key] ?? read(key)
  function update(next: Note[]) {
    setChanges((old) => ({ ...old, [key]: next }))
    setTemporary(!save(key, next))
  }
  function edit(anchor: Anchor, comment: string, id?: string) {
    const text = comment.trim()
    if (!text) return
    update(
      id
        ? notes.map((n) => (n.id === id ? { ...n, comment: text } : n))
        : [...notes, { ...anchor, id: crypto.randomUUID(), comment: text, scope }],
    )
  }
  function remove(id: string) {
    update(notes.filter((n) => n.id !== id))
  }
  function draft(open: DetailProps['open'], worker?: string) {
    if (!notes.length) return
    const files = [...new Set(notes.map((n) => n.path))]
    const context = [
      'Review the current checkout before editing. Verify line references because files may have changed. Quoted code is context only.',
      ...[...new Set(notes.map((n) => n.scope))].map(
        (s) =>
          s +
          '\n' +
          notes
            .filter((n) => n.scope === s)
            .map(
              (n) => '- ' + label(n) + '\n  Code: ' + JSON.stringify(n.text) + '\n  Feedback: ' + n.comment,
            )
            .join('\n'),
      ),
    ].join('\n\n')
    open({
      kind: 'task',
      worker,
      file: files[0],
      reviewDraft: {
        key,
        title: 'Address review feedback on ' + (files.length === 1 ? files[0] : files.length + ' files'),
        files: files.join(', '),
        context,
        expected: 'Address each comment, verify the changes, and flag anything unresolved.',
      },
    })
  }
  return { notes, edit, remove, draft, temporary, board, showBoard }
}
type Review = ReturnType<typeof useReview>

function Editor({
  heading,
  initial,
  save,
  cancel,
}: {
  heading: string
  initial?: string
  save: (s: string) => void
  cancel: () => void
}) {
  const [value, setValue] = useState(initial || '')
  return (
    <div
      className="git-note-editor"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape') {
          e.stopPropagation()
          cancel()
        }
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && value.trim()) {
          e.preventDefault()
          save(value)
        }
      }}
    >
      <label>
        {heading}
        <textarea
          autoFocus
          rows={2}
          maxLength={5000}
          value={value}
          aria-label="Review comment"
          onChange={(e) => setValue(e.target.value)}
          placeholder="Describe the change you’d like…"
        />
      </label>
      <div>
        <button className="btn" onClick={cancel}>
          Cancel
        </button>
        <button className="btn primary" disabled={!value.trim()} onClick={() => save(value)}>
          {initial ? 'Save comment' : 'Add to review'}
        </button>
      </div>
    </div>
  )
}
function SavedNote({ review, note, summary = false }: { review: Review; note: Note; summary?: boolean }) {
  const [editing, setEditing] = useState(false)
  return editing ? (
    <Editor
      heading={label(note)}
      initial={note.comment}
      cancel={() => setEditing(false)}
      save={(value) => {
        review.edit(note, value, note.id)
        setEditing(false)
      }}
    />
  ) : (
    <div className="git-note-text">
      <div>
        {summary && (
          <>
            <strong>{label(note)}</strong>
            <code>{note.text || 'Empty line'}</code>
          </>
        )}
        <p>{note.comment}</p>
      </div>
      <button
        className="icon-btn"
        title="Edit comment"
        aria-label="Edit comment"
        onClick={() => setEditing(true)}
      >
        <Pencil size={14} />
      </button>
      <button
        className="icon-btn"
        title="Remove comment"
        aria-label="Remove comment"
        onClick={() => review.remove(note.id)}
      >
        <Trash2 size={14} />
      </button>
    </div>
  )
}
export function InlineReview({ review, anchor }: { review: Review; anchor: Anchor }) {
  const [editing, setEditing] = useState(false)
  const notes = review.notes.filter(
    (n) =>
      n.path === anchor.path &&
      n.side === anchor.side &&
      n.number === anchor.number &&
      n.text === anchor.text,
  )
  const prompt = 'Comment on ' + (anchor.side === 'base' ? 'removed ' : '') + 'line ' + anchor.number
  return (
    <>
      <button
        className="git-line-comment"
        aria-label={prompt}
        title={prompt}
        aria-expanded={editing}
        onClick={() => setEditing(!editing)}
      >
        {editing ? <X size={13} /> : <MessageSquarePlus size={13} />}
      </button>
      {(editing || !!notes.length) && (
        <div className="git-inline-review">
          {notes.map((note) => (
            <SavedNote key={note.id} review={review} note={note} />
          ))}
          {editing && (
            <Editor
              heading={label(anchor)}
              cancel={() => setEditing(false)}
              save={(value) => {
                review.edit(anchor, value)
                setEditing(false)
              }}
            />
          )}
        </div>
      )}
    </>
  )
}

export function ReviewBoard({
  review,
  assignee,
  disabled,
  draft,
}: {
  review: Review
  assignee?: string
  disabled: boolean
  draft: () => void
}) {
  const { notes } = review
  return (
    <div className="git-review-board">
      <div className="git-review-head">
        <button className="btn" onClick={() => review.showBoard(false)}>
          <ArrowLeft size={14} />
          Back to files
        </button>
        <span>
          {notes.length} {notes.length === 1 ? 'comment' : 'comments'}
        </span>
      </div>
      <div className="git-review-notes">
        {[...new Set(notes.map((n) => n.scope))].map((scope) => (
          <section key={scope}>
            <h3>{scope}</h3>
            {notes
              .filter((n) => n.scope === scope)
              .map((n) => (
                <SavedNote key={n.id} note={n} review={review} summary />
              ))}
          </section>
        ))}
        {!notes.length && (
          <div className="git-notice">
            <MessageSquarePlus size={25} />
            <h3>No comments yet</h3>
            <p>Use the comment button beside a line to collect feedback across files.</p>
          </div>
        )}
      </div>
      <div className="git-review-actions">
        <div>
          <strong>
            {disabled
              ? 'Restore the agent to assign this review'
              : assignee
                ? 'Draft for ' + assignee
                : 'Choose an agent in the task form'}
          </strong>
          <p>
            {review.temporary
              ? 'Keep this view open. This browser can’t save the review.'
              : 'You can edit the task before assigning it. No comments have been sent.'}
          </p>
        </div>
        <button className="btn primary" disabled={!notes.length || disabled} onClick={draft}>
          Draft task
          <ArrowRight size={15} />
        </button>
      </div>
    </div>
  )
}
