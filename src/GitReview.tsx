import { useLayoutEffect, useMemo, useState } from 'react'
import { ArrowLeft, ArrowRight, MessageSquarePlus, Pencil, Trash2, X } from 'lucide-react'
import { gitReviewDraft, groupNotes, safeReviewPath, type Anchor, type Note } from './gitReviewDraft'
import type { DetailProps } from './types'

export type { Anchor } from './gitReviewDraft'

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
            typeof n?.id === 'string' &&
            typeof n.scope === 'string' &&
            Number.isSafeInteger(n.number) &&
            n.number > 0 &&
            (n.side === 'base' || n.side === 'current') &&
            (n.previousPath == null || typeof n.previousPath === 'string') &&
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

// A receipt can arrive while a saved comment is open in an editor. Wait
// until it closes so clearing the note cannot unmount an unsaved edit.
function commentEditors() {
  let active = 0
  const pending = new Set<() => void>()
  return {
    enter() {
      active++
      return () => {
        if (--active) return
        for (const finish of pending) finish()
        pending.clear()
      }
    },
    whenIdle(finish: () => void) {
      if (active) pending.add(finish)
      else finish()
    },
  }
}

// A new line comment and an edit of a collected comment can coexist.
// Keep the exact comparison and anchor, including the original line text.
function draftId({ id, scope, path, previousPath, side, number, text }: Note) {
  return JSON.stringify([id, scope, path, previousPath, side, number, text])
}

export function useReview(key: string, scope: string) {
  // Scope contains the selected checkout and base. Save feedback only in
  // this tab until the developer explicitly assigns the prepared task.
  const [changes, setChanges] = useState<Record<string, Note[]>>({})
  const [temporary, setTemporary] = useState(false)
  const [board, showBoard] = useState(false)
  const editors = useMemo(commentEditors, [key])
  const notes = changes[key] ?? read(key)
  // Keep unfinished text apart from the comments used to prepare a task.
  const storage = 'relay:unfinished:' + key
  const pending = useMemo(() => new Map(read(storage).map((note) => [draftId(note), note])), [storage])
  const [unsaved, setUnsaved] = useState(false)
  const [, refreshDrafts] = useState(0)
  function keep(note: Note, value?: string) {
    const id = draftId(note)
    const size = pending.size
    if (value === undefined || value === note.comment) pending.delete(id)
    else pending.set(id, { ...note, comment: value })
    setUnsaved(!save(storage, [...pending.values()]))
    // The active editor owns keystrokes. Repaint the board only when
    // membership changes, rather than rendering the entire diff on input.
    if (size !== pending.size) refreshDrafts((n) => n + 1)
  }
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
    const panel = gitReviewDraft(key, notes, worker)
    if (!panel?.reviewDraft) return
    // A checkout can acquire new comments under the same storage key while
    // a task is in flight. Clear only the exact review used for this task.
    const sent = JSON.stringify(notes)
    panel.reviewDraft.created = () =>
      editors.whenIdle(() => {
        try {
          if (key.startsWith('relay:review:') && sessionStorage.getItem(key) === sent)
            sessionStorage.removeItem(key)
        } catch {
          // The in-memory review remains usable with storage disabled.
        }
        setChanges((old) => {
          if (old[key] && JSON.stringify(old[key]) !== sent) return old
          const next = { ...old }
          delete next[key]
          return next
        })
      })
    open(panel)
  }
  return {
    notes,
    edit,
    remove,
    draft,
    temporary: temporary || unsaved,
    board,
    showBoard,
    editors,
    scope,
    pending,
    keep,
  }
}
type Review = ReturnType<typeof useReview>

function Editor({ review, note, close }: { review: Review; note: Note; close: () => void }) {
  const restored = review.pending.get(draftId(note))
  const [value, setValue] = useState(restored?.comment ?? note.comment)
  function cancel() {
    review.keep(note)
    close()
  }
  function submit() {
    cancel()
    review.edit(note, value, note.id)
  }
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
          submit()
        }
      }}
    >
      <label>
        {label(note)}
        <textarea
          autoFocus={!restored}
          rows={2}
          maxLength={5000}
          value={value}
          aria-label="Review comment"
          onChange={(e) => {
            setValue(e.target.value)
            review.keep(note, e.target.value)
          }}
          placeholder="Describe the change you’d like…"
        />
      </label>
      <div>
        <button className="btn" onClick={cancel}>
          Cancel
        </button>
        <button className="btn primary" disabled={!value.trim()} onClick={submit}>
          {note.id ? 'Save comment' : 'Add to review'}
        </button>
      </div>
    </div>
  )
}
function SavedNote({ review, note, summary = false }: { review: Review; note: Note; summary?: boolean }) {
  const [editing, setEditing] = useState(() => review.pending.has(draftId(note)))
  useLayoutEffect(() => {
    if (editing) return review.editors.enter()
  }, [editing, review.editors])
  return editing ? (
    <Editor review={review} note={note} close={() => setEditing(false)} />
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
  const note = { ...anchor, id: '', scope: review.scope, comment: '' }
  const [editing, setEditing] = useState(() => review.pending.size > 0 && review.pending.has(draftId(note)))
  const notes = review.notes.filter(
    (n) =>
      n.scope === review.scope &&
      n.previousPath === anchor.previousPath &&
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
        onClick={() => {
          if (editing) review.keep(note)
          setEditing(!editing)
        }}
      >
        {editing ? <X size={13} /> : <MessageSquarePlus size={13} />}
      </button>
      {(editing || !!notes.length) && (
        <div className="git-inline-review">
          {notes.map((note) => (
            <SavedNote key={note.id} review={review} note={note} />
          ))}
          {editing && <Editor review={review} note={note} close={() => setEditing(false)} />}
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
  const editing = notes.some((note) => review.pending.has(draftId(note)))
  // If the line disappeared during a refresh or a late receipt cleared
  // the original review, its unsubmitted text is still available to copy.
  const unfinished = [...review.pending.values()].filter(
    (draft) => !notes.some((note) => note.id === draft.id),
  )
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
        {groupNotes(notes).map(([scope, group]) => (
          <section key={scope}>
            <h3>{scope}</h3>
            {group.map((n) => (
              <SavedNote key={n.id} note={n} review={review} summary />
            ))}
          </section>
        ))}
        {!!unfinished.length && (
          <section>
            <h3>Unfinished comments · Not included in the task</h3>
            {unfinished.map((note) => (
              <div className="git-note-text" key={draftId(note)}>
                <div>
                  <strong>{label(note)}</strong>
                  <code>{note.text || 'Empty line'}</code>
                  <p>{note.comment}</p>
                </div>
                <button className="btn" onClick={() => review.keep(note)}>
                  Discard
                </button>
              </div>
            ))}
          </section>
        )}
        {!notes.length && !unfinished.length && (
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
              : editing
                ? 'Save or cancel your comment edits before drafting a task.'
                : notes.some((note) => !safeReviewPath(note.path))
                  ? 'Some paths can’t be added to file scope. They’re included in Reference.'
                  : 'Comments go in Context. Code and locations go in Reference. You can edit both.'}
          </p>
        </div>
        <button className="btn primary" disabled={!notes.length || disabled || editing} onClick={draft}>
          Draft task
          <ArrowRight size={15} />
        </button>
      </div>
    </div>
  )
}
